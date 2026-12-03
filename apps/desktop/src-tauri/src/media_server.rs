//! Serves timeline media to the webview over `http://127.0.0.1:<port>/<id>`. WebKitGTK refuses to
//! play a `<video>` from a custom URI scheme, and HTTP gives the player byte ranges it can seek in.

use tauri::Manager;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use crate::media_stream::Streams;

/// How much of a file one response carries; the player asks again for the rest
const CHUNK: u64 = 2 * 1024 * 1024;

pub struct Server {
    pub port: u16,
}

/// Starts the loopback server; its port goes into the URL `media_stream_open` hands the app
pub fn start(app: tauri::AppHandle) -> std::io::Result<Server> {
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0))?;
    listener.set_nonblocking(true)?;
    let port = listener.local_addr()?.port();
    tauri::async_runtime::spawn(async move {
        let Ok(listener) = TcpListener::from_std(listener) else {
            return;
        };
        loop {
            let Ok((socket, _)) = listener.accept().await else {
                continue;
            };
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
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
    Some((start, end))
}

async fn serve(app: tauri::AppHandle, mut socket: TcpStream) -> std::io::Result<()> {
    let mut buf = vec![0u8; 8192];
    let mut read = 0;
    while read < buf.len() {
        let n = socket.read(&mut buf[read..]).await?;
        if n == 0 {
            return Ok(());
        }
        read += n;
        if buf[..read].windows(4).any(|window| window == b"\r\n\r\n") {
            break;
        }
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

    let Some((stream, mime, declared)) = app.state::<Streams>().get(id) else {
        return respond(&mut socket, 404, "Not Found", &[], b"").await;
    };
    let (start, _) = range.unwrap_or((0, None));

    // One response carries the rest of the file, streamed: ending the body after a small chunk
    // makes WebKit treat it as the end of the video, which shows as a paused or "finished" player.
    let (first, total) = match stream.read(start, CHUNK).await {
        // A server that sends no Content-Length leaves the length unknown, and a player that
        // doesn't know the length calls the video a live stream with no seek bar
        Ok((bytes, total)) if !bytes.is_empty() => (bytes, total.or(declared)),
        Ok((_, total)) => {
            let total = total
                .or(declared)
                .map_or_else(|| "*".to_string(), |total| total.to_string());
            let headers = [("Content-Range".to_string(), format!("bytes */{total}"))];
            return respond(&mut socket, 416, "Range Not Satisfiable", &headers, b"").await;
        }
        Err(_) => return respond(&mut socket, 502, "Bad Gateway", &[], b"").await,
    };

    let mut head = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: {mime}\r\nAccept-Ranges: bytes\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n",
        if total.is_some() { 206 } else { 200 },
        if total.is_some() { "Partial Content" } else { "OK" },
    );
    if let Some(total) = total {
        head.push_str(&format!(
            "Content-Range: bytes {start}-{}/{total}\r\n",
            total - 1
        ));
    }
    head.push_str("\r\n");
    socket.write_all(head.as_bytes()).await?;

    let mut position = start;
    let mut chunk = first;
    loop {
        let chunk_head = format!("{:x}\r\n", chunk.len());
        if socket.write_all(chunk_head.as_bytes()).await.is_err()
            || socket.write_all(&chunk).await.is_err()
            || socket.write_all(b"\r\n").await.is_err()
        {
            return Ok(());
        }
        position += chunk.len() as u64;
        if total.is_some_and(|total| position >= total) {
            break;
        }
        match stream.read(position, CHUNK).await {
            Ok((bytes, _)) if !bytes.is_empty() => chunk = bytes,
            _ => break,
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
