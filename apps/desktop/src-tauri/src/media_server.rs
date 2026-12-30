//! Serves timeline media to the webview over `http://127.0.0.1:<port>/<id>`. HTTP gives the
//! player byte ranges it can seek in.

use std::sync::Arc;
use tauri::Manager;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Semaphore;
use tokio::time::{sleep, timeout, Duration};

use crate::media_stream::Streams;

/// Flush early instead of waiting for 2 MiB before the player sees even its headers.
const CHUNK: u64 = 64 * 1024;
/// How many connections are served at once, so a local client cannot exhaust the process
const MAX_CONNECTIONS: usize = 48;
/// How long a client may take to send its request head
const HEAD_TIMEOUT: Duration = Duration::from_secs(5);
/// How long one write may take before the client is considered gone and the connection closed.
/// A paused player stops reading once it has buffered enough, so not too soon.
const WRITE_TIMEOUT: Duration = Duration::from_secs(5 * 60);
/// Pause after a failed accept (out of descriptors, ...), so the loop does not spin hot
const ACCEPT_BACKOFF: Duration = Duration::from_millis(50);

pub struct Server {
    pub port: u16,
}

/// Starts the loopback server; its port goes into the URL `media_stream_open` hands the app
pub fn start(app: crate::rt::AppHandle) -> std::io::Result<Server> {
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0))?;
    listener.set_nonblocking(true)?;
    let port = listener.local_addr()?.port();
    let permits = Arc::new(Semaphore::new(MAX_CONNECTIONS));
    tauri::async_runtime::spawn(async move {
        let Ok(listener) = TcpListener::from_std(listener) else {
            return;
        };
        loop {
            let (socket, _) = match listener.accept().await {
                Ok(accepted) => accepted,
                Err(_) => {
                    sleep(ACCEPT_BACKOFF).await;
                    continue;
                }
            };
            // Take the slot without waiting: a head that never arrives must not stall the
            // accept loop and keep every other connection out.
            let Ok(permit) = permits.clone().try_acquire_owned() else {
                continue;
            };
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let _permit = permit;
                let _ = serve(app, socket).await;
            });
        }
    });
    Ok(Server { port })
}

/// `bytes=start-` or `bytes=start-end`
fn parse_range(value: &str) -> Option<(u64, Option<u64>)> {
    let (start, end) = value.strip_prefix("bytes=")?.split_once('-')?;
    let start = start.trim().parse().ok()?;
    let end = match end.trim() {
        "" => None,
        end => Some(end.parse().ok()?),
    };
    if end.is_some_and(|end| end < start) {
        return None;
    }
    Some((start, end))
}

/// The parts of a request head that decide the reply
struct Head<'a> {
    method: &'a str,
    path: &'a str,
    range: Option<(u64, Option<u64>)>,
}

fn parse_head(request: &str) -> Head<'_> {
    let mut lines = request.lines();
    let mut request_line = lines.next().unwrap_or_default().split_whitespace();
    let method = request_line.next().unwrap_or_default();
    let path = request_line.next().unwrap_or("/");
    let range = lines.find_map(|line| {
        let (name, value) = line.split_once(':')?;
        name.trim()
            .eq_ignore_ascii_case("range")
            .then(|| parse_range(value.trim()))
            .flatten()
    });
    Head {
        method,
        path,
        range,
    }
}

/// A write that gives up on a client that stopped reading, so it cannot hold a task forever
async fn send(socket: &mut TcpStream, bytes: &[u8]) -> std::io::Result<()> {
    match timeout(WRITE_TIMEOUT, socket.write_all(bytes)).await {
        Ok(result) => result,
        Err(_) => Err(std::io::Error::from(std::io::ErrorKind::TimedOut)),
    }
}

async fn serve(app: crate::rt::AppHandle, mut socket: TcpStream) -> std::io::Result<()> {
    let mut buf = vec![0u8; 8192];
    let mut read = 0;
    let head = timeout(HEAD_TIMEOUT, async {
        while read < buf.len() {
            let n = socket.read(&mut buf[read..]).await?;
            if n == 0 {
                break;
            }
            read += n;
            if buf[..read].windows(4).any(|window| window == b"\r\n\r\n") {
                break;
            }
        }
        Ok::<_, std::io::Error>(())
    })
    .await;
    if !matches!(head, Ok(Ok(()))) {
        return Ok(());
    }

    let request = String::from_utf8_lossy(&buf[..read]).to_string();
    let request_head = parse_head(&request);
    let id = request_head
        .path
        .trim_start_matches('/')
        .split('?')
        .next()
        .unwrap_or("");
    let range = request_head.range;
    // A HEAD reply carries the headers of the GET it asks about, but no body
    let head_only = request_head.method.eq_ignore_ascii_case("HEAD");

    if id.len() != 32 || !id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return respond(&mut socket, 404, "Not Found", &[], b"").await;
    }
    let Some((stream, mime)) = app.state::<Streams>().get(id) else {
        return respond(&mut socket, 404, "Not Found", &[], b"").await;
    };
    let (mut start, mut end) = range.unwrap_or((0, None));
    // A HEAD asks only for the headers of the GET it names, so answer it before reading any media:
    // reading first (and, with an unknown total, to the end of the file) would pull the whole
    // download just to throw the body away.
    if head_only {
        return send_head_only(&mut socket, &mime).await;
    }

    // One response carries the rest of the file, streamed: ending the body after a small chunk
    // makes WebKit treat it as the end of the video, which shows as a paused or "finished" player.
    let first_size = end.map_or(CHUNK, |end| {
        CHUNK.min(end.saturating_sub(start).saturating_add(1))
    });
    let (mut first, total) = match stream.read(start, first_size).await {
        Ok((bytes, total)) if !bytes.is_empty() => (bytes, total),
        Ok((_, total)) => {
            let total = total.map_or_else(|| "*".to_string(), |total| total.to_string());
            let headers = [("Content-Range".to_string(), format!("bytes */{total}"))];
            return respond(&mut socket, 416, "Range Not Satisfiable", &headers, b"").await;
        }
        Err(_) => {
            return respond(&mut socket, 502, "Bad Gateway", &[], b"").await;
        }
    };
    // HTTP allows ignoring Range. With no known length, stream a normal response from zero
    // rather than downloading the entire file before replying. Later requests can seek once
    // the final length is known.
    if total.is_none() {
        if start != 0 || end.is_some() {
            first = match stream.read(0, CHUNK).await {
                Ok((bytes, _)) => bytes,
                Err(_) => return respond(&mut socket, 502, "Bad Gateway", &[], b"").await,
            };
        }
        start = 0;
        end = None;
    }
    let end = end.map(|end| total.map_or(end, |total| end.min(total.saturating_sub(1))));
    let head = playback_head(&mime, total, range.filter(|_| total.is_some()));
    send(&mut socket, head.as_bytes()).await?;

    let mut position = start;
    let mut chunk = first;
    if let Some(end) = end {
        let room = end.saturating_sub(start).saturating_add(1) as usize;
        chunk.truncate(room.max(1));
    }
    loop {
        if total.is_none() {
            send(&mut socket, format!("{:x}\r\n", chunk.len()).as_bytes()).await?;
        }
        if send(&mut socket, &chunk).await.is_err() {
            return Ok(());
        }
        if total.is_none() {
            send(&mut socket, b"\r\n").await?;
        }
        position += chunk.len() as u64;
        let done =
            total.is_some_and(|total| position >= total) || end.is_some_and(|end| position > end);
        if done {
            break;
        }
        match stream.read(position, CHUNK).await {
            // A failed read must not look like the end of the file: close without the terminator
            // The size the head gave was wrong: the player has to notice, not end early
            Ok((_, now)) if total.is_some() && now != total => return Ok(()),
            Ok((bytes, _)) if !bytes.is_empty() => chunk = bytes,
            Ok(_) => {
                if total.is_some_and(|total| position < total) {
                    return Ok(());
                }
                break;
            }
            Err(_) => return Ok(()),
        }
        if let Some(end) = end {
            let room = end.saturating_sub(position).saturating_add(1) as usize;
            chunk.truncate(room.max(1));
        }
    }
    if total.is_none() {
        let _ = send(&mut socket, b"0\r\n\r\n").await;
    }
    let _ = socket.shutdown().await;
    Ok(())
}

fn playback_head(mime: &str, total: Option<u64>, range: Option<(u64, Option<u64>)>) -> String {
    let partial = total.is_some() && range.is_some();
    let mut head = format!(
        "HTTP/1.1 {}\r\nContent-Type: {mime}\r\nAccept-Ranges: bytes\r\nConnection: close\r\n",
        if partial {
            "206 Partial Content"
        } else {
            "200 OK"
        },
    );
    if let Some(total) = total {
        let (start, end) = range.unwrap_or((0, None));
        let end = end
            .unwrap_or(total.saturating_sub(1))
            .min(total.saturating_sub(1));
        if partial {
            head.push_str(&format!("Content-Range: bytes {start}-{end}/{total}\r\n"));
        }
        head.push_str(&format!("Content-Length: {}\r\n", end + 1 - start));
    } else {
        head.push_str("Transfer-Encoding: chunked\r\n");
    }
    head.push_str("\r\n");
    head
}

async fn respond(
    socket: &mut TcpStream,
    status: u16,
    reason: &str,
    headers: &[(String, String)],
    body: &[u8],
) -> std::io::Result<()> {
    let mut head = format!("HTTP/1.1 {status} {reason}\r\n");
    for (name, value) in headers {
        head.push_str(&format!("{name}: {value}\r\n"));
    }
    head.push_str(&format!(
        "Content-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    ));
    send(socket, head.as_bytes()).await?;
    send(socket, body).await?;
    socket.shutdown().await
}

/// The reply to a HEAD: the headers a GET would start with, and no body. There is no
/// `Content-Length`, since the length isn't known before the media is read.
fn head_reply(mime: &str) -> String {
    format!(
        "HTTP/1.1 200 OK\r\nContent-Type: {mime}\r\nAccept-Ranges: bytes\r\nConnection: close\r\n\r\n"
    )
}

async fn send_head_only(socket: &mut TcpStream, mime: &str) -> std::io::Result<()> {
    send(socket, head_reply(mime).as_bytes()).await?;
    socket.shutdown().await
}

#[cfg(test)]
mod tests {
    use super::{head_reply, parse_head, parse_range, playback_head};

    #[test]
    fn playback_replies_advertise_an_exact_length_for_seeking() {
        let full = playback_head("video/mp4", Some(1000), None);
        assert!(full.starts_with("HTTP/1.1 200 OK\r\n"));
        assert!(full.contains("Content-Length: 1000\r\n"));
        assert!(!full.contains("Content-Range"));
        assert!(!full.contains("Transfer-Encoding"));
        let range = playback_head("video/mp4", Some(1000), Some((10, Some(19))));
        assert!(range.starts_with("HTTP/1.1 206 Partial Content\r\n"));
        assert!(range.contains("Content-Range: bytes 10-19/1000\r\n"));
        assert!(range.contains("Content-Length: 10\r\n"));
        let tail = playback_head("video/mp4", Some(1000), Some((10, Some(5000))));
        assert!(tail.contains("Content-Range: bytes 10-999/1000\r\n"));
        assert!(tail.contains("Content-Length: 990\r\n"));
    }

    #[test]
    fn unknown_lengths_stream_without_waiting_for_the_entire_download() {
        let head = playback_head("video/mp4", None, None);
        assert!(head.starts_with("HTTP/1.1 200 OK\r\n"));
        assert!(head.contains("Transfer-Encoding: chunked\r\n"));
        assert!(!head.contains("Content-Range"));
        assert!(!head.contains("Content-Length"));
    }

    #[test]
    fn a_range_ending_before_it_starts_is_ignored() {
        assert_eq!(parse_range("bytes=100-50"), None);
    }

    #[test]
    fn open_ended_and_bounded_ranges_still_parse() {
        assert_eq!(parse_range("bytes=5-"), Some((5, None)));
        assert_eq!(parse_range("bytes=5-9"), Some((5, Some(9))));
    }

    #[test]
    fn a_get_carries_its_path_and_range() {
        let head = parse_head("GET /abc?x=1 HTTP/1.1\r\nRange: bytes=5-9\r\n\r\n");
        assert_eq!(head.method, "GET");
        assert_eq!(head.path, "/abc?x=1");
        assert_eq!(head.range, Some((5, Some(9))));
    }

    #[test]
    fn a_head_is_recognised_and_has_no_body_use() {
        let head = parse_head("HEAD /abc HTTP/1.1\r\nRange: bytes=0-\r\n\r\n");
        assert_eq!(head.method, "HEAD");
        assert_eq!(head.range, Some((0, None)));
    }

    #[test]
    fn a_malformed_request_line_still_has_a_path() {
        let head = parse_head("");
        assert_eq!(head.method, "");
        assert_eq!(head.path, "/");
        assert_eq!(head.range, None);
    }

    #[test]
    fn a_head_reply_carries_type_and_ranges_but_no_length_or_body() {
        let reply = head_reply("video/mp4");
        assert!(reply.starts_with("HTTP/1.1 200 OK\r\n"));
        assert!(reply.contains("Content-Type: video/mp4\r\n"));
        assert!(reply.contains("Accept-Ranges: bytes\r\n"));
        assert!(reply.contains("Connection: close\r\n"));
        // No length: HEAD answers without reading the media, and no body follows the blank line
        assert!(!reply.to_ascii_lowercase().contains("content-length"));
        assert!(reply.ends_with("\r\n\r\n"));
    }
}
