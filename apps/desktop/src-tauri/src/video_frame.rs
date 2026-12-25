//! A still picture of a video, as a JPEG. WebKitGTK shows nothing of a video before it plays, and
//! draws its frames to a canvas as nothing at all, so on Linux the page cannot make a preview
//! itself. This decodes one frame with the GStreamer that WebKitGTK plays videos with.

use gst::prelude::*;
use gtk::{gio, glib};
use tauri::ipc::{InvokeBody, Request, Response};
use tokio::sync::Semaphore;

use crate::rpc;

/// The largest box a video is shown in, at 2x
const MAX_WIDTH: u32 = 640;
const MAX_HEIGHT: u32 = 840;
const QUALITY: u8 = 80;
/// Openings are often black: the frame is taken this far in, or a tenth of a short video in
const FRAME_AT: gst::ClockTime = gst::ClockTime::SECOND;
const TIMEOUT: gst::ClockTime = gst::ClockTime::from_seconds(10);
/// Decoding is heavy, and a room full of videos asks for all of them at once
static DECODING: Semaphore = Semaphore::const_new(2);

/// The preview of a message's video
#[tauri::command]
pub async fn video_frame_of(
    core: tauri::State<'_, rpc::Core>,
    client: u64,
    source: serde_json::Value,
) -> Result<Response, String> {
    let client = core.client(client).ok_or("this client was released")?;
    let video = client
        .media(source, None)
        .await
        .map_err(|e| e.to_string())?;
    decode(video).await
}

/// The preview of a video about to be sent; the body is the file
#[tauri::command]
pub async fn video_frame(request: Request<'_>) -> Result<Response, String> {
    let InvokeBody::Raw(video) = request.body() else {
        return Err("expected a binary body".into());
    };
    decode(video.clone()).await
}

async fn decode(video: Vec<u8>) -> Result<Response, String> {
    let _permit = DECODING.acquire().await.map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || frame(video))
        .await
        .map_err(|e| e.to_string())?
        .map(Response::new)
}

/// Ends the pipeline's threads however the decoding went
struct Running(gst::Pipeline);

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.0.set_state(gst::State::Null);
    }
}

fn frame(video: Vec<u8>) -> Result<Vec<u8>, String> {
    gst::init().map_err(|e| e.to_string())?;
    let pipeline = Running(pipeline()?);
    let element = |name| pipeline.0.by_name(name).ok_or("missing element");
    let stream = gio::MemoryInputStream::from_bytes(&glib::Bytes::from_owned(video));
    element("file")?.set_property("stream", &stream);
    let sink = element("frame")?
        .downcast::<gst_app::AppSink>()
        .map_err(|_| "missing element")?;

    ready(&pipeline.0)?;
    let at = pipeline
        .0
        .query_duration::<gst::ClockTime>()
        .map_or(gst::ClockTime::ZERO, |length| FRAME_AT.min(length / 10));
    // A file that cannot be sought in still has its first frame
    if at > gst::ClockTime::ZERO
        && pipeline
            .0
            .seek_simple(gst::SeekFlags::FLUSH | gst::SeekFlags::KEY_UNIT, at)
            .is_ok()
    {
        ready(&pipeline.0)?;
    }
    let sample = sink
        .try_pull_preroll(TIMEOUT)
        .ok_or("the video has no frame")?;
    jpeg(&sample)
}

fn pipeline() -> Result<gst::Pipeline, String> {
    let build = |turn: &str| {
        gst::parse_launch(&format!(
            "giostreamsrc name=file ! decodebin force-sw-decoders=true ! videoconvert ! {turn} \
             videoscale ! video/x-raw,format=RGB,width=[1,{MAX_WIDTH}],height=[1,{MAX_HEIGHT}],\
             pixel-aspect-ratio=1/1 ! appsink name=frame sync=false max-buffers=1"
        ))
    };
    // Phones store portrait videos lying down, with a note to turn them
    build("videoflip video-direction=auto !")
        .or_else(|_| build(""))
        .map_err(|e| e.to_string())?
        .downcast()
        .map_err(|_| "not a pipeline".to_string())
}

/// Waits until the frame at the current position is decoded
fn ready(pipeline: &gst::Pipeline) -> Result<(), String> {
    let failed = |e: String| {
        let reason = pipeline
            .bus()
            .and_then(|bus| bus.pop_filtered(&[gst::MessageType::Error]));
        match reason.as_ref().map(|message| message.view()) {
            Some(gst::MessageView::Error(error)) => error.error().to_string(),
            _ => e,
        }
    };
    pipeline
        .set_state(gst::State::Paused)
        .map_err(|e| failed(e.to_string()))?;
    match pipeline.state(TIMEOUT) {
        (Ok(gst::StateChangeSuccess::Async), ..) => Err("the video took too long".into()),
        (Ok(_), ..) => Ok(()),
        (Err(e), ..) => Err(failed(e.to_string())),
    }
}

fn jpeg(sample: &gst::Sample) -> Result<Vec<u8>, String> {
    let caps = sample.caps().and_then(|caps| caps.structure(0));
    let size = |name| caps.and_then(|caps| caps.get::<i32>(name).ok());
    let (Some(width), Some(height)) = (size("width"), size("height")) else {
        return Err("the frame has no size".into());
    };
    let (width, height) = (width as usize, height as usize);
    let buffer = sample.buffer().ok_or("the frame is empty")?;
    let pixels = buffer.map_readable().map_err(|e| e.to_string())?;
    // GStreamer pads the rows of an RGB frame to four bytes
    let stride = (width * 3).next_multiple_of(4);
    let rows: Vec<u8> = pixels
        .chunks(stride)
        .take(height)
        .filter_map(|row| row.get(..width * 3))
        .flatten()
        .copied()
        .collect();
    if rows.is_empty() || rows.len() != width * height * 3 {
        return Err("the frame is incomplete".into());
    }
    let mut out = Vec::new();
    jpeg_encoder::Encoder::new(&mut out, QUALITY)
        .encode(
            &rows,
            width as u16,
            height as u16,
            jpeg_encoder::ColorType::Rgb,
        )
        .map_err(|e| e.to_string())?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_that_is_no_video_is_an_error() {
        assert!(frame(b"not a video".to_vec()).is_err());
        assert!(frame(Vec::new()).is_err());
    }
}
