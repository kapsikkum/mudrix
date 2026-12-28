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

    // games.json is kept readable for hand edits; the binary gets it minified.
    println!("cargo:rerun-if-changed=src/activity/games.json");
    let games = std::fs::read_to_string("src/activity/games.json").expect("games.json");
    let games: serde_json::Value =
        serde_json::from_str(&games).expect("games.json is not valid JSON");
    let out =
        std::path::Path::new(&std::env::var_os("OUT_DIR").expect("OUT_DIR")).join("games.min.json");
    std::fs::write(out, games.to_string()).expect("write games.min.json");
}
