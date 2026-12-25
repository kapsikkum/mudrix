//! Settings sync between two devices of a fresh account: saving, form factor events, and turning
//! the sync off and on again, across a restart.
//!
//!     WZ_SERVER=http://localhost:8008 cargo run -p mudrix-core --example synced_settings

#![recursion_limit = "256"]

mod common;

use std::{
    sync::{Arc, Mutex},
    time::Duration,
};

use mudrix_core::{MudrixClient, SyncedSettings};
use serde_json::{json, Value};

type BoxError = Box<dyn std::error::Error>;
type Latest = Arc<Mutex<Option<SyncedSettings>>>;

const ACCOUNT_EVENT: &str = "io.github.kapsikkum.mudrix.settings";
const PREVIOUS_EVENT: &str = "chat.mudrix.settings";
const FORM_FACTOR_EVENT: &str = "io.github.kapsikkum.mudrix.settings.desktop";

fn watch(client: &Arc<MudrixClient>) -> (Latest, tokio::task::JoinHandle<()>) {
    let latest = Latest::default();
    let (watcher, seen) = (client.clone(), latest.clone());
    let task = tokio::spawn(async move {
        let _ = watcher
            .watch_synced_settings(|settings| *seen.lock().unwrap() = Some(settings))
            .await;
    });
    (latest, task)
}

fn at(latest: &Latest, path: &str) -> Value {
    let latest = latest.lock().unwrap();
    latest
        .as_ref()
        .and_then(|s| s.settings.pointer(path).cloned())
        .unwrap_or_default()
}

async fn expect(what: &str, latest: &Latest, path: &str, value: Value) {
    for _ in 0..100 {
        if at(latest, path) == value {
            println!("  ok: {what}");
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("{what}: {path} is {}, not {value}", at(latest, path));
}

async fn stored(client: &MudrixClient) -> Result<Vec<Option<Value>>, BoxError> {
    let mut events = Vec::new();
    for event in [ACCOUNT_EVENT, PREVIOUS_EVENT, FORM_FACTOR_EVENT] {
        events.push(client.account_data(event).await?);
    }
    Ok(events)
}

#[tokio::main]
async fn main() -> Result<(), BoxError> {
    let (a, session, account) = common::register("syncedsettings", "a").await?;
    let a = Arc::new(a);
    a.start_sync().await?;
    let (seen_a, task_a) = watch(&a);
    expect("a new account has no settings", &seen_a, "", json!({})).await;
    assert!(!seen_a.lock().unwrap().as_ref().unwrap().saved);

    a.update_synced_settings(json!({ "theme": "Nord", "preferences": {
        "markdown": true, "chatDensity": "compact" } }))
        .await?;
    let account_wide = json!({ "theme": "Nord", "preferences": { "markdown": true } });
    assert_eq!(
        stored(&a).await?,
        [
            Some(account_wide.clone()),
            Some(account_wide),
            Some(json!({ "preferences": { "chatDensity": "compact" } })),
        ]
    );
    println!("  ok: the first save fills all three events");

    let (b, _) = common::sign_in("syncedsettings", "b", &account).await?;
    let b = Arc::new(b);
    b.start_sync().await?;
    let (seen_b, _) = watch(&b);
    expect("b gets them", &seen_b, "/theme", json!("Nord")).await;
    expect(
        "with the density",
        &seen_b,
        "/preferences/chatDensity",
        json!("compact"),
    )
    .await;
    b.update_synced_settings(json!({ "preferences": { "markdown": false } }))
        .await?;
    expect("b -> a", &seen_a, "/preferences/markdown", json!(false)).await;

    for theme in ["Ocean", "Rose", "Carbon"] {
        a.update_synced_settings(json!({ "theme": theme })).await?;
    }
    expect(
        "quick changes end on the last one",
        &seen_b,
        "/theme",
        json!("Carbon"),
    )
    .await;

    a.set_settings_sync_enabled(false).await?;
    let before = stored(&a).await?;
    a.update_synced_settings(json!({ "theme": "Rose" })).await?;
    assert_eq!(stored(&a).await?, before);
    println!("  ok: off leaves the account alone");
    b.update_synced_settings(json!({ "language": "ja" }))
        .await?;
    expect("off: b still syncs", &seen_b, "/language", json!("ja")).await;
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(at(&seen_a, "/language"), Value::Null);
    assert_eq!(at(&seen_b, "/theme"), json!("Carbon"));
    println!("  ok: off keeps the two apart");

    task_a.abort();
    a.stop_sync().await;
    drop(a);
    let store = common::store("syncedsettings", "a");
    let a = Arc::new(MudrixClient::restore(session, store).await?);
    assert!(!a.settings_sync_enabled().await?);
    assert_eq!(a.synced_settings().await?.settings["theme"], json!("Rose"));
    println!("  ok: a restart keeps it off, with this device's own settings");
    a.start_sync().await?;
    let (seen_a, _) = watch(&a);
    expect("they are shown", &seen_a, "/theme", json!("Rose")).await;

    a.set_settings_sync_enabled(true).await?;
    expect(
        "on again: the account wins",
        &seen_a,
        "/theme",
        json!("Carbon"),
    )
    .await;
    expect("with b's change", &seen_a, "/language", json!("ja")).await;
    a.update_synced_settings(json!({ "theme": "Nord" })).await?;
    expect("on again: a -> b", &seen_b, "/theme", json!("Nord")).await;
    println!("settings sync works");
    Ok(())
}
