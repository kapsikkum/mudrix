//! Serves timeline media to the webview over `http://127.0.0.1:<port>/<id>`. WebKitGTK refuses to
//! play a `<video>` from a custom URI scheme, and HTTP gives the player byte ranges it can seek in.

use std::sync::Arc;
use tauri::Manager;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Semaphore;
use tokio::time::{timeout, Duration};

use crate::media_stream::Streams;

/// How much of a file one response carries; the player asks again for the rest
const CHUNK: u64 = 2 * 1024 * 1024;
/// How many connections are served at once, so a local client cannot exhaust the process
const MAX_CONNECTIONS: usize = 48;
/// How long a client may take to send its request head
const HEAD_TIMEOUT: Duration = Duration::from_secs(5);

pub struct Server {
    pub port: u16,
}

/// Starts the loopback server; its port goes into the URL `media_stream_open` hands the app
pub fn start(app: tauri::AppHandle) -> std::io::Result<Server> {
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0))?;
    listener.set_nonblocking(true)?;
    let port = listener.local_addr()?.port();
    let permits = Arc::new(Semaphore::new(MAX_CONNECTIONS));
    tauri::async_runtime::spawn(async move {
        let Ok(listener) = TcpListener::from_std(listener) else {
            return;
        };
        loop {
            let Ok((socket, _)) = listener.accept().await else {
                continue;
            };
            let Ok(permit) = permits.clone().acquire_owned().await else {
                continue;
            };
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let _ = serve(app, socket).await;
                drop(permit);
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

async fn serve(app: tauri::AppHandle, mut socket: TcpStream) -> std::io::Result<()> {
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
    let mut lines = request.lines();
    let path = lines
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .unwrap_or("/");
    let id = path.trim_start_matches('/').split('?').next().unwrap_or("");
    let range = lines.find_map(|line| {
        let (name, value) = line.split_once(':')?;
        name.trim()
            .eq_ignore_ascii_case("range")
            .then(|| parse_range(value.trim()))
            .flatten()
    });

    if id.len() != 32 || !id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return respond(&mut socket, 404, "Not Found", &[], b"").await;
    }
    let Some((stream, mime)) = app.state::<Streams>().get(id) else {
        return respond(&mut socket, 404, "Not Found", &[], b"").await;
    };
    let (start, end) = range.unwrap_or((0, None));

    // One response carries the rest of the file, streamed: ending the body after a small chunk
    // makes WebKit treat it as the end of the video, which shows as a paused or "finished" player.
    let (mut first, mut total) = match stream.read(start, CHUNK).await {
        Ok((bytes, total)) if !bytes.is_empty() => (bytes, total),
        Ok((_, total)) => {
            let total = total.map_or_else(|| "*".to_string(), |total| total.to_string());
            let headers = [("Content-Range".to_string(), format!("bytes */{total}"))];
            return respond(&mut socket, 416, "Range Not Satisfiable", &headers, b"").await;
        }
        Err(_) => return respond(&mut socket, 502, "Bad Gateway", &[], b"").await,
    };
    // Without a Content-Length from the homeserver, wait for the download to finish: an unknown
    // or declared size makes the player call the video a live stream with no seek bar
    if total.is_none() {
        if let Ok((bytes, done_total)) = stream.read(start, u64::MAX).await {
            first = bytes;
            total = done_total;
        }
    }
    let end = end.map(|end| total.map_or(end, |total| end.min(total.saturating_sub(1))));

    let last_claim = match (total, end) {
        (Some(total), Some(end)) => end.min(total.saturating_sub(1)),
        (Some(total), None) => total.saturating_sub(1),
        (None, Some(end)) => end,
        (None, None) => start + first.len() as u64 - 1,
    };
    let partial = total.is_some() || end.is_some();
    let mut head = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: {mime}\r\nAccept-Ranges: bytes\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n",
        if partial { 206 } else { 200 },
        if partial { "Partial Content" } else { "OK" },
    );
    if partial {
        let total = total.map_or_else(|| "*".to_string(), |total| total.to_string());
        head.push_str(&format!(
            "Content-Range: bytes {start}-{last_claim}/{total}\r\n"
        ));
    }
    head.push_str("\r\n");
    socket.write_all(head.as_bytes()).await?;

    let mut position = start;
    let mut chunk = first;
    if let Some(end) = end {
        let room = end.saturating_sub(start).saturating_add(1) as usize;
        chunk.truncate(room.max(1));
    }
    loop {
        let chunk_head = format!("{:x}\r\n", chunk.len());
        if socket.write_all(chunk_head.as_bytes()).await.is_err()
            || socket.write_all(&chunk).await.is_err()
            || socket.write_all(b"\r\n").await.is_err()
        {
            return Ok(());
        }
        position += chunk.len() as u64;
        let done =
            total.is_some_and(|total| position >= total) || end.is_some_and(|end| position > end);
        if done {
            break;
        }
        match stream.read(position, CHUNK).await {
            // A failed read must not look like the end of the file: close without the terminator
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
    let _ = socket.write_all(b"0\r\n\r\n").await;
    let _ = socket.shutdown().await;
    Ok(())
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
    socket.write_all(head.as_bytes()).await?;
    socket.write_all(body).await?;
    socket.shutdown().await
}

#[cfg(test)]
mod tests {
    use super::parse_range;

    #[test]
    fn a_range_ending_before_it_starts_is_ignored() {
        assert_eq!(parse_range("bytes=100-50"), None);
    }

    #[test]
    fn open_ended_and_bounded_ranges_still_parse() {
        assert_eq!(parse_range("bytes=5-"), Some((5, None)));
        assert_eq!(parse_range("bytes=5-9"), Some((5, Some(9))));
    }
}
