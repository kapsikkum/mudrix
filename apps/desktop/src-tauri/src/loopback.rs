//! Receives the browser's redirect at the end of an OAuth or SSO sign-in on a local port.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};

use serde::Deserialize;
use tauri::Url;

use crate::rt::AppHandle;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::mpsc,
    time::timeout,
};

/// How long a connection may take to send its request
pub(crate) const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_REQUEST: usize = 16 * 1024;

/// What the browser tab shows afterwards, in the app's language and theme
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    signed_in_title: String,
    signed_in_body: String,
    failed_title: String,
    failed_body: String,
    background: String,
    foreground: String,
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// `color` if it is a plain CSS colour, else `fallback`
fn css_color<'a>(color: &'a str, fallback: &'a str) -> &'a str {
    if !color.is_empty()
        && color
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "#(),. %".contains(c))
    {
        color
    } else {
        fallback
    }
}

impl Page {
    fn render(&self, target: &str) -> String {
        let url = Url::parse(&format!("http://127.0.0.1{target}")).ok();
        let param = |name: &str| {
            url.as_ref().and_then(|url| {
                url.query_pairs()
                    .find(|(key, _)| key == name)
                    .map(|(_, value)| value.into_owned())
            })
        };
        let succeeded =
            param("error").is_none() && (param("code").is_some() || param("loginToken").is_some());
        let (title, body, detail) = if succeeded {
            (&self.signed_in_title, &self.signed_in_body, None)
        } else {
            let detail = param("error_description").or_else(|| param("error"));
            (&self.failed_title, &self.failed_body, detail)
        };
        let detail = detail
            .map(|detail| format!("<p class=d>{}</p>", escape(&detail)))
            .unwrap_or_default();
        format!(
            "<!doctype html><meta charset=utf-8><meta name=viewport content=\"width=device-width\">\
<title>Mudrix</title><style>body{{margin:0;min-height:100vh;display:flex;flex-direction:column;\
align-items:center;justify-content:center;text-align:center;padding:0 24px;box-sizing:border-box;\
background:{};color:{};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif}}\
h1{{font-size:22px;margin:0 0 8px}}p{{margin:0;opacity:.8}}.d{{margin-top:12px;font-size:13px;opacity:.6}}</style>\
<h1>{}</h1><p>{}</p>{detail}",
            css_color(&self.background, "#1c1c30"),
            css_color(&self.foreground, "#e8e8f0"),
            escape(title),
            escape(body),
        )
    }
}

static LISTENERS: Mutex<Option<HashMap<u16, (TcpListener, Page)>>> = Mutex::new(None);

/// Starts listening; the redirect URI is `http://127.0.0.1:<port>/callback`
#[tauri::command]
pub async fn loopback_listen(page: Page) -> Result<u16, String> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    LISTENERS
        .lock()
        .unwrap()
        .get_or_insert_with(HashMap::new)
        .insert(port, (listener, page));
    Ok(port)
}

/// A request's line and headers, or `None` when they never arrive in full or run past
/// `MAX_REQUEST`. Shared with the browser call server (src/browser_call.rs).
pub(crate) async fn read_head(stream: &mut TcpStream) -> Option<String> {
    let mut request = Vec::new();
    let mut chunk = [0; 2048];
    while !request.windows(4).any(|end| end == b"\r\n\r\n") {
        let n = stream.read(&mut chunk).await.ok()?;
        if n == 0 || request.len() + n > MAX_REQUEST {
            return None;
        }
        request.extend_from_slice(&chunk[..n]);
    }
    Some(String::from_utf8_lossy(&request).into_owned())
}

/// The path and query of a request, or `None` when it never arrives in full
async fn read_target(stream: &mut TcpStream) -> Option<String> {
    let request = read_head(stream).await?;
    let target = request.lines().next()?.split_whitespace().nth(1)?;
    Some(target.to_owned())
}

fn is_callback(target: &str) -> bool {
    target.split('?').next() == Some("/callback")
}

/// Answers one connection; returns the request's target when it is the redirect
async fn answer(mut stream: TcpStream, page: &Page) -> Option<String> {
    let target = timeout(REQUEST_TIMEOUT, read_target(&mut stream))
        .await
        .ok()??;
    if !is_callback(&target) {
        let _ = stream
            .write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            .await;
        return None;
    }
    let html = page.render(&target);
    let response = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\n\
Cache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n{html}",
        html.len()
    );
    let _ = stream.write_all(response.as_bytes()).await;
    let _ = stream.shutdown().await;
    Some(target)
}

/// The first redirect to arrive. Connections are answered side by side: browsers open spare ones
/// they may never send anything on, and one of those must not keep the redirect waiting.
async fn wait_for_redirect(listener: TcpListener, page: Page) -> Result<String, String> {
    let page = Arc::new(page);
    let (found, mut redirects) = mpsc::channel(1);
    loop {
        tokio::select! {
            accepted = listener.accept() => {
                let (stream, _) = accepted.map_err(|e| e.to_string())?;
                let (page, found) = (page.clone(), found.clone());
                tokio::spawn(async move {
                    if let Some(target) = answer(stream, &page).await {
                        let _ = found.send(target).await;
                    }
                });
            }
            Some(target) = redirects.recv() => return Ok(target),
        }
    }
}

/// Waits for the redirect, brings the app back to the front and returns the redirect's full URL
#[tauri::command]
pub async fn loopback_wait(app: AppHandle, port: u16) -> Result<String, String> {
    let (listener, page) = LISTENERS
        .lock()
        .unwrap()
        .as_mut()
        .and_then(|l| l.remove(&port))
        .ok_or("not listening")?;
    let target = timeout(
        Duration::from_secs(15 * 60),
        wait_for_redirect(listener, page),
    )
    .await
    .map_err(|_| "timed out".to_string())??;
    crate::focus_main(&app);
    Ok(format!("http://127.0.0.1:{port}{target}"))
}

/// Stops listening without a redirect (sign-in cancelled)
#[tauri::command]
pub fn loopback_cancel(port: u16) {
    if let Some(listeners) = LISTENERS.lock().unwrap().as_mut() {
        listeners.remove(&port);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page() -> Page {
        Page {
            signed_in_title: "in".into(),
            signed_in_body: String::new(),
            failed_title: "failed".into(),
            failed_body: String::new(),
            background: String::new(),
            foreground: String::new(),
        }
    }

    #[test]
    fn only_the_callback_path_is_the_redirect() {
        assert!(is_callback("/callback?code=1&state=2"));
        assert!(is_callback("/callback"));
        assert!(!is_callback("/callbacks?code=1"));
        assert!(!is_callback("/favicon.ico"));
    }

    #[test]
    fn a_server_error_is_shown_as_text() {
        let html = page().render("/callback?error=x&error_description=%3Cscript%3E");
        assert!(html.contains("&lt;script&gt;"));
        assert!(!html.contains("<script>"));
    }

    #[tokio::test]
    async fn an_idle_connection_does_not_hold_up_the_redirect() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let waiting = tokio::spawn(wait_for_redirect(listener, page()));
        let _idle = TcpStream::connect(address).await.unwrap();
        let mut browser = TcpStream::connect(address).await.unwrap();
        browser
            .write_all(b"GET /callback?code=1 HTTP/1.1\r\nHost: x\r\n\r\n")
            .await
            .unwrap();
        let target = timeout(Duration::from_secs(2), waiting).await;
        assert_eq!(target.unwrap().unwrap().unwrap(), "/callback?code=1");
    }
}
