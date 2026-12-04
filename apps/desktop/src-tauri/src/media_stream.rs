//! Timeline media served by byte range while it downloads, so videos start before the end
//! arrives. `media_server.rs` answers the HTTP requests; WebKitGTK will not play a custom scheme.

use std::collections::VecDeque;
use std::hash::{BuildHasher, Hasher};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use mudrix_core::MediaStream;

use crate::rpc;

const MAX_STREAMS: usize = 8;
static NEXT_ID: AtomicU64 = AtomicU64::new(1);

/// A capability token, not a counter: another local process must not be able to guess a stream
fn new_id() -> String {
    let mut id = String::with_capacity(32);
    for _ in 0..2 {
        let mut hasher = std::collections::hash_map::RandomState::new().build_hasher();
        hasher.write_u64(NEXT_ID.fetch_add(1, Ordering::Relaxed));
        id.push_str(&format!("{:016x}", hasher.finish()));
    }
    id
}

struct Entry {
    id: String,
    key: String,
    mime: String,
    stream: Arc<MediaStream>,
}

#[derive(Default)]
pub struct Streams(Mutex<VecDeque<Entry>>);

impl Streams {
    pub fn get(&self, id: &str) -> Option<(Arc<MediaStream>, String)> {
        let mut entries = self.0.lock().unwrap();
        let index = entries.iter().position(|e| e.id == id)?;
        let entry = entries.remove(index)?;
        let found = (entry.stream.clone(), entry.mime.clone());
        entries.push_back(entry);
        Some(found)
    }
}

fn playable_mime(mime: Option<String>) -> String {
    mime.filter(|m| {
        (m.starts_with("video/") || m.starts_with("audio/"))
            && m.bytes().all(|b| b.is_ascii_graphic() || b == b' ')
    })
    .unwrap_or_else(|| "application/octet-stream".into())
}

#[tauri::command]
pub async fn media_stream_open(
    core: tauri::State<'_, rpc::Core>,
    streams: tauri::State<'_, Streams>,
    server: tauri::State<'_, crate::media_server::Server>,
    client: u64,
    source: serde_json::Value,
    mimetype: Option<String>,
) -> Result<String, String> {
    let key = format!("{client}:{source}");
    {
        let mut entries = streams.0.lock().unwrap();
        if let Some(index) = entries.iter().position(|e| e.key == key) {
            let entry = entries.remove(index).unwrap();
            let id = entry.id.clone();
            entries.push_back(entry);
            // The caller expects a URL, not just the id: a bare id resolves against the page
            return Ok(format!("http://127.0.0.1:{}/{id}", server.port));
        }
    }
    let client = core.client(client).ok_or("this client was released")?;
    let stream = client
        .media_stream(source)
        .await
        .map_err(|e| e.to_string())?;
    let id = new_id();
    let mut entries = streams.0.lock().unwrap();
    entries.push_back(Entry {
        id: id.clone(),
        key,
        mime: playable_mime(mimetype),
        stream,
    });
    while entries.len() > MAX_STREAMS {
        entries.pop_front();
    }
    Ok(format!("http://127.0.0.1:{}/{id}", server.port))
}
