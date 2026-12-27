//! GTK drops must negotiate the file-transfer portal before reading sandboxed paths.

use std::{cell::Cell, collections::HashMap, path::PathBuf, rc::Rc};

use gtk::{gdk, gio, glib, prelude::*};
use tauri::{Emitter, Manager};

use crate::clipboard::DroppedPaths;

const PORTAL: &str = "application/vnd.portal.filetransfer";
const LEGACY_PORTAL: &str = "application/vnd.portal.files";

fn transfer_key(data: &[u8]) -> Option<&str> {
    let key = std::str::from_utf8(data).ok()?.trim_end_matches('\0');
    (!key.is_empty() && !key.contains('\0')).then_some(key)
}

async fn portal_paths(key: &str) -> Result<Vec<PathBuf>, String> {
    let bus = gio::bus_get_future(gio::BusType::Session)
        .await
        .map_err(|e| e.to_string())?;
    let params = (key, HashMap::<String, glib::Variant>::new()).to_variant();
    let reply = bus
        .call_future(
            Some("org.freedesktop.portal.Documents"),
            "/org/freedesktop/portal/documents",
            "org.freedesktop.portal.FileTransfer",
            "RetrieveFiles",
            Some(&params),
            None,
            gio::DBusCallFlags::NONE,
            10_000,
        )
        .await
        .map_err(|e| e.to_string())?;
    let (paths,) = reply
        .get::<(Vec<String>,)>()
        .ok_or("invalid file-transfer portal reply")?;
    Ok(paths.into_iter().map(PathBuf::from).collect())
}

pub fn install(window: &crate::rt::WebviewWindow) -> tauri::Result<()> {
    let target = window.clone();
    window.with_webview(move |webview| {
        let view = webview.inner();
        // Prefer portal keys to host URIs. Do not retrieve on hover: transfers are single-use.
        view.drag_dest_set(
            gtk::DestDefaults::empty(),
            &[
                gtk::TargetEntry::new(PORTAL, gtk::TargetFlags::empty(), 0),
                gtk::TargetEntry::new(LEGACY_PORTAL, gtk::TargetFlags::empty(), 1),
                gtk::TargetEntry::new("text/uri-list", gtk::TargetFlags::empty(), 2),
            ],
            gdk::DragAction::COPY,
        );
        let entered = Rc::new(Cell::new(false));
        let pending = Rc::new(Cell::new(false));
        let motion_window = target.clone();
        let motion_entered = entered.clone();
        view.connect_drag_motion(move |view, context, x, y, time| {
            if view.drag_dest_find_target(context, None).is_none() {
                return false;
            }
            context.drag_status(gdk::DragAction::COPY, time);
            if !motion_entered.replace(true) {
                let scale = view.scale_factor();
                let _ = motion_window.emit(
                    "tauri://drag-enter",
                    serde_json::json!({
                        "paths": [], "position": { "x": x * scale, "y": y * scale }
                    }),
                );
            }
            true
        });
        let leave_window = target.clone();
        view.connect_drag_leave(move |_, _, _| {
            if entered.replace(false) {
                let _ = leave_window.emit("tauri://drag-leave", ());
            }
        });
        let drop_pending = pending.clone();
        view.connect_drag_drop(move |view, context, _, _, time| {
            let Some(format) = view.drag_dest_find_target(context, None) else {
                return false;
            };
            drop_pending.set(true);
            view.drag_get_data(context, &format, time);
            true
        });
        view.connect_drag_data_received(move |view, context, x, y, data, info, time| {
            if !pending.replace(false) {
                return;
            }
            view.stop_signal_emission_by_name("drag-data-received");
            let uri_paths: Vec<_> = if info == 2 {
                data.uris()
                    .iter()
                    .filter_map(|uri| gio::File::for_uri(uri).path())
                    .collect()
            } else {
                Vec::new()
            };
            let bytes = data.data();
            let context = context.clone();
            let target = target.clone();
            let scale = view.scale_factor();
            glib::MainContext::default().spawn_local(async move {
                let paths = if info == 2 {
                    Ok(uri_paths)
                } else if let Some(key) = transfer_key(&bytes) {
                    portal_paths(key).await
                } else {
                    Err("invalid file-transfer key".into())
                };
                let success = match paths {
                    Ok(paths) if !paths.is_empty() => {
                        target.state::<DroppedPaths>().set(&paths);
                        target
                            .emit(
                                "tauri://drag-drop",
                                serde_json::json!({
                                    "paths": paths,
                                    "position": { "x": x * scale, "y": y * scale }
                                }),
                            )
                            .is_ok()
                    }
                    Ok(_) => false,
                    Err(error) => {
                        eprintln!("file drop: {error}");
                        false
                    }
                };
                context.drag_finish(success, false, time);
            });
        });
    })
}

#[cfg(test)]
mod tests {
    use super::transfer_key;

    #[test]
    fn accepts_keys_from_gtk_with_or_without_a_nul_terminator() {
        assert_eq!(transfer_key(b"key"), Some("key"));
        assert_eq!(transfer_key(b"key\0"), Some("key"));
        assert_eq!(transfer_key(b""), None);
        assert_eq!(transfer_key(b"\0"), None);
        assert_eq!(transfer_key(b"a\0b"), None);
        assert_eq!(transfer_key(&[0xff]), None);
    }
}
