//! Carries the web app's core calls and events over Tauri IPC

use std::sync::{Arc, Mutex};

use mudrix_core::rpc::{Rpc, RpcError};
use serde::Deserialize;
use tauri::ipc::{Channel, InvokeBody, Request, Response};

use crate::keyfile;

pub struct Core {
    rpc: Rpc,
    events: Arc<Mutex<Option<Channel<String>>>>,
}

impl Core {
    pub fn new() -> Self {
        let events: Arc<Mutex<Option<Channel<String>>>> = Arc::default();
        let sink = events.clone();
        let rpc = Rpc::new(move |listener, json| {
            if let Some(channel) = sink.lock().unwrap().as_ref() {
                let _ = channel.send(format!("{listener}:{json}"));
            }
        });
        Core { rpc, events }
    }

    pub fn client(&self, handle: u64) -> Option<Arc<mudrix_core::MudrixClient>> {
        self.rpc.client(handle)
    }
}

/// The web app (re)loaded: it gets events from now on, and nothing from before survives
// Async so it runs on the Tokio runtime: `reset` stops the old clients' sync in the background
#[tauri::command]
pub async fn rpc_connect(
    app: crate::rt::AppHandle,
    core: tauri::State<'_, Core>,
    streams: tauri::State<'_, crate::media_stream::Streams>,
    events: Channel<String>,
) -> Result<(), String> {
    // A call the old page opened in the browser belonged to its handles
    crate::browser_call::end(&app);
    core.rpc.reset();
    // A new page holds new handles: the old page's streams would download forever otherwise
    streams.retain_clients(|handle| core.client(handle).is_some());
    *core.events.lock().unwrap() = Some(events);
    Ok(())
}

#[derive(Deserialize)]
struct Header {
    method: String,
    #[serde(rename = "self")]
    this: Option<u64>,
    args: String,
    blobs: Vec<usize>,
}

fn read_u32(bytes: &[u8], at: usize) -> Option<usize> {
    Some(u32::from_le_bytes(bytes.get(at..at + 4)?.try_into().ok()?) as usize)
}

pub(crate) struct Framed {
    method: String,
    this: Option<u64>,
    args: Vec<serde_json::Value>,
    blobs: Vec<Vec<u8>>,
}

impl Framed {
    pub(crate) fn method(&self) -> &str {
        &self.method
    }
}

/// Body: header length, header JSON, blobs
pub(crate) fn unframe(body: &[u8]) -> Result<Framed, String> {
    let malformed = || r#"{"code":"sdk","message":"malformed call"}"#.to_string();
    let length = read_u32(body, 0).ok_or_else(malformed)?;
    let header_end = length.checked_add(4).ok_or_else(malformed)?;
    let header: Header = serde_json::from_slice(body.get(4..header_end).ok_or_else(malformed)?)
        .map_err(|_| malformed())?;
    let args: Vec<serde_json::Value> =
        serde_json::from_str(&header.args).map_err(|_| malformed())?;
    let mut offset = header_end;
    let mut blobs = Vec::with_capacity(header.blobs.len());
    for size in header.blobs {
        // The sizes come from the page, so a huge one must not overflow
        let end = offset.checked_add(size).ok_or_else(malformed)?;
        blobs.push(body.get(offset..end).ok_or_else(malformed)?.to_vec());
        offset = end;
    }
    Ok(Framed {
        method: header.method,
        this: header.this,
        args,
        blobs,
    })
}

/// Reply: JSON length, JSON, blob count, blobs with lengths
pub(crate) async fn call(rpc: &Rpc, framed: Framed) -> Result<Vec<u8>, String> {
    let reply = rpc
        .call(&framed.method, framed.this, framed.args, framed.blobs)
        .await
        .map_err(|e| e.to_json())?;
    let mut out = Vec::with_capacity(
        8 + reply.json.len() + reply.blobs.iter().map(|b| b.len() + 4).sum::<usize>(),
    );
    out.extend((reply.json.len() as u32).to_le_bytes());
    out.extend(reply.json.as_bytes());
    out.extend((reply.blobs.len() as u32).to_le_bytes());
    for blob in reply.blobs {
        out.extend((blob.len() as u32).to_le_bytes());
        out.extend(blob);
    }
    Ok(out)
}

#[tauri::command]
pub async fn rpc_call(
    core: tauri::State<'_, Core>,
    keyfiles: tauri::State<'_, keyfile::KeyFiles>,
    request: Request<'_>,
) -> Result<Response, String> {
    let InvokeBody::Raw(body) = request.body() else {
        return Err(r#"{"code":"sdk","message":"expected a binary body"}"#.into());
    };
    let framed = unframe(body)?;
    // The core writes and reads key files itself, so its two file methods only run for a path a
    // native dialog returned, and only once.
    if let Some(kind) = keyfile::Kind::for_method(&framed.method) {
        let path = framed
            .args
            .first()
            .and_then(|arg| arg.as_str())
            .unwrap_or_default();
        if !keyfiles.take(path, kind) {
            return Err(RpcError::invalid(
                "key file paths must be chosen with the file dialog first",
            )
            .to_json());
        }
    }
    let rpc = core.rpc.clone();
    Ok(Response::new(call(&rpc, framed).await?))
}

#[tauri::command]
pub fn rpc_release(core: tauri::State<'_, Core>, handle: u64) {
    core.rpc.release(handle);
}

#[tauri::command]
pub fn rpc_cancel(core: tauri::State<'_, Core>, listener: u64) {
    core.rpc.cancel(listener);
}

#[cfg(test)]
mod tests {
    use super::unframe;

    fn body(header: &str, blobs: &[u8]) -> Vec<u8> {
        let mut body = (header.len() as u32).to_le_bytes().to_vec();
        body.extend(header.as_bytes());
        body.extend(blobs);
        body
    }

    #[test]
    fn a_call_and_its_blobs_unframe() {
        let framed = unframe(&body(
            r#"{"method":"A.b","self":3,"args":"[1]","blobs":[2,1]}"#,
            b"xyz",
        ))
        .unwrap();
        assert_eq!(framed.method(), "A.b");
        assert_eq!(framed.this, Some(3));
        assert_eq!(framed.blobs, vec![b"xy".to_vec(), b"z".to_vec()]);
    }

    #[test]
    fn sizes_past_the_body_are_malformed() {
        assert!(unframe(&[0xff, 0xff, 0xff, 0xff]).is_err());
        let huge = format!(
            r#"{{"method":"A.b","self":null,"args":"[]","blobs":[1,{}]}}"#,
            usize::MAX
        );
        assert!(unframe(&body(&huge, b"x")).is_err());
    }
}
