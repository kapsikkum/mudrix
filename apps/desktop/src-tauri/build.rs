fn main() {
    // Native Wayland frameless/custom styles: only set (by run-tauri.mjs) for a
    // Linux dev/build against the custom CEF distribution whose pin carries
    // the frameless fix. Declared unconditionally so other platforms and
    // direct `cargo build`s can name the cfg without warnings.
    println!("cargo:rustc-check-cfg=cfg(wayland_frameless)");
    println!("cargo:rerun-if-env-changed=MUDRIX_CEF_WAYLAND_FRAMELESS");
    if std::env::var("MUDRIX_CEF_WAYLAND_FRAMELESS").is_ok_and(|v| v == "1") {
        println!("cargo:rustc-cfg=wayland_frameless");
    }
    // The Linux package installs the executable in bin/ and CEF in lib/mudrix/.
    if std::env::var("CARGO_CFG_TARGET_OS").is_ok_and(|os| os == "linux") {
        println!("cargo:rustc-link-arg=-Wl,-rpath,$ORIGIN/../lib/mudrix");
        println!("cargo:rustc-link-arg=-Wl,--exclude-libs,ALL");
    }
    tauri_build::build();
    write_sandbox_messages();

    // games.json is kept readable for hand edits; the binary gets it minified.
    println!("cargo:rerun-if-changed=src/activity/games.json");
    let games = std::fs::read_to_string("src/activity/games.json").expect("games.json");
    let games: serde_json::Value =
        serde_json::from_str(&games).expect("games.json is not valid JSON");
    let out =
        std::path::Path::new(&std::env::var_os("OUT_DIR").expect("OUT_DIR")).join("games.min.json");
    std::fs::write(out, games.to_string()).expect("write games.min.json");
}

/// Collects `desktopSandbox` from every language for src/sandbox.rs, which speaks before the web
/// app and its translations load.
fn write_sandbox_messages() {
    let locales = std::path::Path::new("../../../packages/i18n/locales");
    println!("cargo:rerun-if-changed={}", locales.display());
    let mut messages = serde_json::Map::new();
    for entry in std::fs::read_dir(locales).expect("packages/i18n/locales") {
        let path = entry.expect("packages/i18n/locales").path();
        if path.extension().is_none_or(|extension| extension != "json") {
            continue;
        }
        let text = std::fs::read_to_string(&path).expect("a translation file");
        let mut locale: serde_json::Value =
            serde_json::from_str(&text).expect("a translation file is not valid JSON");
        let language = path.file_stem().expect("a file name").to_string_lossy();
        messages.insert(language.into_owned(), locale["desktopSandbox"].take());
    }
    let out = std::path::Path::new(&std::env::var_os("OUT_DIR").expect("OUT_DIR"))
        .join("sandbox-messages.json");
    std::fs::write(out, serde_json::Value::from(messages).to_string())
        .expect("write sandbox-messages.json");
}
