//! Screen sharing with the app's own picker. The system webviews can't
//! be told which source `getDisplayMedia()` should use, so screens and windows are captured
//! natively and streamed into the webview: video as JPEG frames (the newest one; older ones are
//! dropped when the webview falls behind), system audio as 48 kHz stereo float samples. The web app
//! turns them into the tracks it publishes to the call.

use std::{
    sync::{Arc, Condvar, Mutex},
    time::{Duration, Instant},
};

use base64::Engine;
use serde::{Deserialize, Serialize};
use tauri::{
    ipc::{Channel, InvokeResponseBody},
    Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};

use crate::rt::AppHandle;

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
use macos as platform;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
use linux as platform;

#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "windows")]
use windows as platform;
#[cfg(target_os = "windows")]
pub use windows::{browser_process, track_webview};

#[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
mod unsupported;
#[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
use unsupported as platform;

const MIN_HEIGHT: u32 = 360;
/// 4K; what "source" quality asks for
const MAX_HEIGHT: u32 = 2160;

/// What the web app asks a capture to deliver
#[derive(Deserialize)]
pub struct Quality {
    fps: u32,
    /// Frames are scaled down to fit this height, and 16:9 of it in width
    height: u32,
    cursor: bool,
}

impl Quality {
    fn apply(&self, slot: &mut Slot) {
        slot.fps = self.fps.clamp(1, 60);
        slot.height = self.height.clamp(MIN_HEIGHT, MAX_HEIGHT);
        slot.cursor = self.cursor;
    }
}

/// A screen or window for the picker; `id` is `screen:<n>` or `window:<n>`
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    id: String,
    /// The window title; screens have none (the app numbers them)
    name: Option<String>,
    thumbnail: String,
    app_name: Option<String>,
}

pub(crate) trait Session: Send {
    /// `Sink::max_size` changed; captures that read it for every frame need nothing here
    fn resize(&self) {}
    fn stop(self: Box<Self>);
}

/// Where a platform capture delivers its frames and audio
#[derive(Clone)]
pub(crate) struct Sink {
    frame: FrameSlot,
    audio: Channel<InvokeResponseBody>,
}

#[derive(Default)]
struct Slot {
    frame: Option<Frame>,
    stopped: bool,
    /// Frames per second to deliver; captures may run faster
    fps: u32,
    height: u32,
    cursor: bool,
    last: Option<Instant>,
}

struct Frame {
    width: usize,
    height: usize,
    bgra: Vec<u8>,
}

impl Sink {
    /// How often a frame may be delivered at the current frame rate
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    pub(crate) fn interval(&self) -> Duration {
        Duration::from_secs(1) / self.frame.0.lock().unwrap().fps.max(1)
    }

    /// Shared streams are scaled down to fit this
    pub(crate) fn max_size(&self) -> (usize, usize) {
        let height = self.frame.0.lock().unwrap().height as usize;
        (height * 16 / 9, height)
    }

    /// Whether the capture shows the pointer
    pub(crate) fn cursor(&self) -> bool {
        self.frame.0.lock().unwrap().cursor
    }

    /// A BGRA frame; rows may be padded to `stride` bytes
    pub(crate) fn video(&self, width: usize, height: usize, stride: usize, data: &[u8]) {
        let row = width * 4;
        if width == 0 || height == 0 || stride < row || data.len() < stride * (height - 1) + row {
            return;
        }
        let (slot, ready) = &*self.frame;
        let mut slot = slot.lock().unwrap();
        let interval = Duration::from_secs(1) / slot.fps.max(1);
        if slot
            .last
            .is_some_and(|last| last.elapsed() < interval * 4 / 5)
        {
            return;
        }
        slot.last = Some(Instant::now());
        let mut bgra = slot.frame.take().map(|f| f.bgra).unwrap_or_default();
        bgra.clear();
        for y in 0..height {
            bgra.extend_from_slice(&data[y * stride..y * stride + row]);
        }
        slot.frame = Some(Frame {
            width,
            height,
            bgra,
        });
        ready.notify_one();
    }

    /// Interleaved stereo samples at 48 kHz
    pub(crate) fn audio(&self, samples: &[f32]) {
        let bytes = samples.iter().flat_map(|s| s.to_le_bytes()).collect();
        let _ = self.audio.send(InvokeResponseBody::Raw(bytes));
    }
}

/// Encodes the newest frame and sends it to the webview until the capture stops
fn encode_frames(frame: FrameSlot, capture: CaptureSlot, out: Channel<InvokeResponseBody>) {
    let (slot, ready) = &*frame;
    loop {
        let next = {
            let mut slot = slot.lock().unwrap();
            while slot.frame.is_none() && !slot.stopped {
                slot = ready.wait(slot).unwrap();
            }
            if slot.stopped {
                return;
            }
            slot.frame.take()
        };
        let Some(next) = next else { continue };
        if let Ok(jpeg) = jpeg(&next.bgra, next.width, next.height, 80) {
            if out.send(InvokeResponseBody::Raw(jpeg)).is_err() {
                // The webview is gone; a capture nobody watches would run forever
                Capture::stop_slot(&capture);
                return;
            }
        }
    }
}

fn jpeg(bgra: &[u8], width: usize, height: usize, quality: u8) -> Result<Vec<u8>, String> {
    let (Ok(w), Ok(h)) = (u16::try_from(width), u16::try_from(height)) else {
        return Err("frame too large".into());
    };
    let mut out = Vec::with_capacity(width * height / 4);
    jpeg_encoder::Encoder::new(&mut out, quality)
        .encode(bgra, w, h, jpeg_encoder::ColorType::Bgra)
        .map_err(|e| e.to_string())?;
    Ok(out)
}

/// A thumbnail for the picker, as a data URL
pub(crate) fn thumbnail(bgra: &[u8], width: usize, height: usize) -> Option<String> {
    let jpeg = jpeg(bgra, width, height, 70).ok()?;
    Some(format!(
        "data:image/jpeg;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(jpeg)
    ))
}

type FrameSlot = Arc<(Mutex<Slot>, Condvar)>;

type CaptureSlot = Arc<Mutex<Option<(Box<dyn Session>, FrameSlot)>>>;

#[derive(Default)]
pub struct Capture(CaptureSlot);

impl Capture {
    /// Stops the capture on a background thread, for callers that cannot block (window teardown)
    pub(crate) fn stop_background(&self) {
        let slot = self.0.clone();
        // Fire and forget: the join handle is deliberately dropped.
        drop(tauri::async_runtime::spawn_blocking(move || {
            Self::stop_slot(&slot)
        }));
    }

    fn stop_slot(slot: &CaptureSlot) {
        let Some(taken) = slot.lock().unwrap().take() else {
            return;
        };
        Self::end(taken);
    }

    fn end((session, frame): (Box<dyn Session>, FrameSlot)) {
        session.stop();
        let (state, ready) = &*frame;
        state.lock().unwrap().stopped = true;
        ready.notify_all();
    }
}

#[derive(Serialize)]
pub struct Support {
    /// Native capture with the app's picker (otherwise the webview's own picker)
    video: bool,
    /// System audio can be shared too
    audio: bool,
}

#[tauri::command]
pub fn screen_capture_supported() -> Support {
    let video = platform::supported();
    Support {
        video,
        audio: video && platform::AUDIO,
    }
}

#[tauri::command]
pub async fn desktop_sources(width: u32, height: u32) -> Result<Vec<Source>, String> {
    tauri::async_runtime::spawn_blocking(move || platform::sources(width as usize, height as usize))
        .await
        .map_err(|e| e.to_string())?
}

/// Starts capturing `id`; JPEG frames arrive on `frames`, system audio (if `audio`) on `audio_out`.
/// Starting (and the `stop()` it begins with, which joins capture threads on Linux) runs off the
/// main thread, like `desktop_sources`: a platform that waits to confirm the capture started
/// would otherwise freeze the window for seconds.
#[tauri::command]
pub async fn start_screen_capture(
    app: AppHandle,
    capture: State<'_, Capture>,
    id: String,
    audio: bool,
    quality: Quality,
    frames: Channel<InvokeResponseBody>,
    audio_out: Channel<InvokeResponseBody>,
) -> Result<(), String> {
    let slot = capture.0.clone();
    let window: Option<usize> = id.strip_prefix("window:").and_then(|n| n.parse().ok());
    tauri::async_runtime::spawn_blocking(move || {
        Capture::stop_slot(&slot);
        let mut settings = Slot::default();
        quality.apply(&mut settings);
        let frame = Arc::new((Mutex::new(settings), Condvar::new()));
        let sink = Sink {
            frame: frame.clone(),
            audio: audio_out,
        };
        let session = platform::start(&id, audio, sink)?;
        let encoder_frame = frame.clone();
        let encoder_capture = slot.clone();
        std::thread::spawn(move || encode_frames(encoder_frame, encoder_capture, frames));
        *slot.lock().unwrap() = Some((session, frame.clone()));
        if let Some(window) = window {
            std::thread::spawn(move || watch_window(app, slot, window, frame));
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

pub const CAPTURE_ENDED_EVENT: &str = "screen-capture-ended";
const WINDOW_CHECK_INTERVAL: Duration = Duration::from_secs(1);

/// Ends the capture once the shared window is closed; a minimized window still exists
fn watch_window(app: AppHandle, slot: CaptureSlot, window: usize, frame: FrameSlot) {
    loop {
        std::thread::sleep(WINDOW_CHECK_INTERVAL);
        if frame.0.lock().unwrap().stopped {
            return;
        }
        if !platform::window_exists(window) {
            break;
        }
    }
    // Only end this capture, not one started since
    let taken = {
        let mut current = slot.lock().unwrap();
        match &*current {
            Some((_, f)) if Arc::ptr_eq(f, &frame) => current.take(),
            _ => None,
        }
    };
    if let Some(taken) = taken {
        Capture::end(taken);
        let _ = app.emit(CAPTURE_ENDED_EVENT, ());
    }
}

/// Changes the size and frame rate of the running capture
#[tauri::command]
pub fn set_screen_capture_quality(capture: State<'_, Capture>, quality: Quality) {
    if let Some((session, frame)) = &*capture.0.lock().unwrap() {
        quality.apply(&mut frame.0.lock().unwrap());
        session.resize();
    }
}

/// Where macOS lets people allow screen recording
#[tauri::command]
pub fn open_screen_capture_settings() {
    #[cfg(target_os = "macos")]
    let _ = std::process::Command::new("open")
        .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
        .spawn();
}

#[tauri::command]
pub async fn stop_screen_capture(capture: State<'_, Capture>) -> Result<(), String> {
    let slot = capture.0.clone();
    let _ = tauri::async_runtime::spawn_blocking(move || Capture::stop_slot(&slot)).await;
    Ok(())
}

/// Label of the share picker window. Also on the window-state denylist (see `lib.rs`).
pub const PICKER_WINDOW: &str = "share-picker";
const PICKER_SIZE: (f64, f64) = (760.0, 520.0);

/// Opens the picker in a small window of its own, over the app in front (the shortcut can start
/// a share while Mudrix is in the background). Closing it without a choice sends `null`.
#[tauri::command]
pub async fn open_share_picker(app: AppHandle, title: String) -> Result<(), String> {
    // Native Wayland's runtime has one top-level window (#478), so no
    // picker window can open there; failing here makes the web app fall
    // back to its in-page picker (see pickSource in screenCapture.ts). That
    // picker lives in the main window, and this command is only called when
    // another window has focus (usually the global share shortcut), so bring
    // the main window forward or the fallback opens behind the app in front
    // or while Mudrix is hidden in the tray.
    #[cfg(target_os = "linux")]
    if crate::wayland_window() {
        crate::focus_main(&app);
        return Err("share picker window unavailable on native Wayland".into());
    }
    if let Some(window) = app.get_webview_window(PICKER_WINDOW) {
        let _ = window.set_focus();
        return Ok(());
    }
    let url = WebviewUrl::App("index.html?window=share-picker".into());
    let (width, height) = PICKER_SIZE;
    let builder = WebviewWindowBuilder::new(&app, PICKER_WINDOW, url)
        .title(title)
        .inner_size(width, height)
        .min_inner_size(480.0, 360.0)
        .always_on_top(true)
        .focused(true);
    let monitor = app
        .cursor_position()
        .ok()
        .and_then(|p| app.monitor_from_point(p.x, p.y).ok().flatten());
    let builder = match monitor {
        Some(monitor) => {
            let scale = monitor.scale_factor();
            let origin = monitor.position().to_logical::<f64>(scale);
            let size = monitor.size().to_logical::<f64>(scale);
            builder.position(
                origin.x + (size.width - width) / 2.0,
                origin.y + (size.height - height) / 2.0,
            )
        }
        None => builder.center(),
    };
    let window = builder.build().map_err(|e| e.to_string())?;
    let handle = app.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::Destroyed = event {
            let _ = handle.emit("share-picker-choice", None::<()>);
        }
    });
    let _ = window.set_focus();
    Ok(())
}
