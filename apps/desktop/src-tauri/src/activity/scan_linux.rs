//! Linux: the programs that run right now, with where they live and since when.
//!
//! The way Discord does it: every process of this user is read from `/proc` (`exe`, `cmdline`,
//! `stat`). A Windows game under Wine or Proton shows as Wine's own loader there, but its command
//! line starts with the game's Windows path, so that is the program it counts as. The X server,
//! which such games and most native ones use under Wayland too, adds window titles and which
//! window is in front.
//!
//! A Flatpak has its own `/proc` with only itself in it. There the X windows are all that can be
//! seen: Wine names a window after its exe, Proton after the Steam app.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;
use std::sync::OnceLock;

use x11rb::{
    connection::Connection,
    protocol::xproto::{Atom, AtomEnum, ConnectionExt, Window as WindowId},
    rust_connection::RustConnection,
};

#[derive(Debug, Clone, Default)]
pub struct Program {
    pub exe_file: String,
    pub path: String,
    /// The command line, its parts separated by spaces.
    pub args: String,
    /// A Windows program, in Wine or Proton.
    pub wine: bool,
    /// Titles of its X windows.
    pub titles: Vec<String>,
    /// Proton names a game's window `steam_app_<id>`: it is a Steam game, wherever it lives.
    pub steam_window: bool,
    /// Epoch milliseconds, 0 when unknown.
    pub started_ms: u64,
    /// One of its windows is the one in front.
    pub foreground: bool,
    /// The desktop entry it was started from, on desktops that give each app a systemd scope.
    pub app_id: Option<String>,
    pid: u32,
}

#[derive(Default)]
pub struct Scanner {
    x11: Option<X11>,
}

impl Scanner {
    pub fn scan(&mut self) -> Vec<Program> {
        let windows = self.windows();
        if in_flatpak() {
            return windows.into_iter().filter_map(from_window).collect();
        }
        let mut by_pid: HashMap<u32, Vec<Window>> = HashMap::new();
        for window in windows {
            by_pid.entry(window.pid).or_default().push(window);
        }
        let own = std::process::id();
        let mut programs: Vec<Program> = process_ids()
            .filter(|pid| *pid != own)
            .filter_map(read_process)
            .collect();
        for program in &mut programs {
            for window in by_pid.remove(&program.pid).unwrap_or_default() {
                program.foreground |= window.foreground;
                program.steam_window |= window.is_steam_game();
                if !window.title.is_empty() && !program.titles.contains(&window.title) {
                    program.titles.push(window.title);
                }
            }
        }
        programs
    }

    /// The programs a person would say are open: those with a window, or started as an app.
    pub fn open_programs(&mut self) -> Vec<Program> {
        let mut programs = self.scan();
        programs.sort_by_key(|p| (p.started_ms, p.pid));
        let mut seen_apps = HashSet::new();
        programs.retain(|p| {
            if RUNTIMES.contains(&p.exe_file.to_lowercase().as_str()) {
                return false;
            }
            // The first real program of an app's scope is the app; the rest are its helpers
            let is_app = p
                .app_id
                .as_ref()
                .is_some_and(|id| seen_apps.insert(id.clone()));
            is_app || p.wine || !p.titles.is_empty()
        });
        programs
    }

    fn windows(&mut self) -> Vec<Window> {
        if self.x11.is_none() {
            self.x11 = X11::connect();
        }
        let windows = self.x11.as_ref().and_then(|x11| x11.windows().ok());
        if windows.is_none() {
            // The X server went away, or was never there (tried again on the next scan)
            self.x11 = None;
        }
        windows.unwrap_or_default()
    }
}

/// Whether running games can be seen at all: not in a Flatpak without access to the X server.
pub fn can_see_games() -> bool {
    !in_flatpak() || X11::connect().is_some()
}

fn in_flatpak() -> bool {
    static IN_FLATPAK: OnceLock<bool> = OnceLock::new();
    *IN_FLATPAK.get_or_init(|| Path::new("/.flatpak-info").exists())
}

/// Programs that only run others, so their name says nothing about what is open.
const RUNTIMES: &[&str] = &[
    "bash",
    "bwrap",
    "dash",
    "dotnet",
    "electron",
    "env",
    "fish",
    "java",
    "love",
    "mono",
    "mono-sgen",
    "node",
    "perl",
    "python",
    "ruby",
    "sh",
    "xdg-dbus-proxy",
    "zsh",
];

fn process_ids() -> impl Iterator<Item = u32> {
    fs::read_dir("/proc")
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| entry.file_name().to_str()?.parse().ok())
}

/// `None` for other users' processes and the kernel's own, whose `exe` can't be read.
fn read_process(pid: u32) -> Option<Program> {
    let dir = format!("/proc/{pid}");
    let exe = fs::read_link(format!("{dir}/exe")).ok()?;
    let exe = exe.to_string_lossy();
    let exe = exe.strip_suffix(" (deleted)").unwrap_or(&exe);
    let raw = fs::read(format!("{dir}/cmdline")).unwrap_or_default();
    let args: Vec<String> = raw
        .split(|byte| *byte == 0)
        .map(|arg| String::from_utf8_lossy(arg).into_owned())
        .collect();
    let working_dir = || {
        let dir = fs::read_link(format!("{dir}/cwd")).ok()?;
        Some(dir.to_string_lossy().into_owned())
    };

    let (path, wine) = if let Some(windows_path) = args.first().and_then(|arg| exe_in(arg)) {
        let path = unix_path(windows_path, working_dir, |drive| drive_root(pid, drive));
        if is_wine_part(windows_path, &path) {
            return None;
        }
        (path, true)
    } else {
        let script = interpreted(exe, &args).map(|script| match working_dir() {
            Some(dir) if !script.starts_with('/') => format!("{dir}/{script}"),
            _ => script.to_owned(),
        });
        (script.unwrap_or_else(|| exe.to_owned()), false)
    };

    Some(Program {
        exe_file: program_name(&path).to_owned(),
        path,
        args: args.join(" "),
        wine,
        started_ms: fs::read_to_string(format!("{dir}/stat"))
            .ok()
            .and_then(|stat| start_ticks(&stat))
            .map_or(0, ticks_to_epoch_ms),
        app_id: fs::read_to_string(format!("{dir}/cgroup"))
            .ok()
            .and_then(|cgroup| app_of_scope(&cgroup)),
        pid,
        ..Default::default()
    })
}

/// The Windows path a Wine process's command line starts with.
fn exe_in(arg: &str) -> Option<&str> {
    let end = arg.to_ascii_lowercase().find(".exe")? + ".exe".len();
    let (path, rest) = arg.split_at(end);
    (rest.is_empty() || rest.starts_with([' ', '"'])).then(|| path.trim_start_matches('"'))
}

/// Wine's own services and tools, which live in the Windows folder.
fn is_wine_part(windows_path: &str, path: &str) -> bool {
    let is_windows_dir = |path: &str| {
        let path = path.replace('\\', "/").to_lowercase();
        path.starts_with("c:/windows/") || path.contains("/drive_c/windows/")
    };
    is_windows_dir(windows_path) || is_windows_dir(path)
}

/// A Wine program's place in the real file system. `working_dir` is asked for a relative path and
/// `drive_root` for what a drive letter stands for (Proton gives the game's library one).
fn unix_path(
    windows_path: &str,
    working_dir: impl Fn() -> Option<String>,
    drive_root: impl Fn(char) -> Option<String>,
) -> String {
    let slashed = windows_path.replace('\\', "/");
    let mut chars = slashed.chars();
    match (chars.next(), chars.next()) {
        (Some(drive), Some(':')) if drive.is_ascii_alphabetic() => {
            let rest = slashed[2..].trim_start_matches('/');
            match drive_root(drive.to_ascii_lowercase()) {
                Some(root) => format!("{}/{rest}", root.trim_end_matches('/')),
                None => slashed,
            }
        }
        (Some('/'), _) => slashed,
        _ => match working_dir() {
            Some(dir) => format!("{}/{slashed}", dir.trim_end_matches('/')),
            None => slashed,
        },
    }
}

/// What a drive letter of a Wine process stands for: a link in its prefix.
fn drive_root(pid: u32, drive: char) -> Option<String> {
    // Set up that way in every prefix unless someone changed it
    if drive == 'z' {
        return Some("/".into());
    }
    let environ = fs::read(format!("/proc/{pid}/environ")).ok()?;
    let var = |name: &str| {
        environ
            .split(|byte| *byte == 0)
            .find_map(|pair| pair.strip_prefix(name.as_bytes())?.strip_prefix(b"="))
            .map(|value| String::from_utf8_lossy(value).into_owned())
    };
    let prefix = var("WINEPREFIX").or_else(|| Some(format!("{}/.wine", var("HOME")?)))?;
    let devices = Path::new(&prefix).join("dosdevices");
    let root = fs::canonicalize(devices.join(format!("{drive}:"))).ok()?;
    Some(root.to_string_lossy().into_owned())
}

/// The game a runtime such as Mono was started for: some Linux games are nothing but that.
fn interpreted<'a>(exe: &str, args: &'a [String]) -> Option<&'a str> {
    const GAME_RUNTIMES: &[&str] = &["dotnet", "love", "mono", "mono-sgen"];
    if !GAME_RUNTIMES.contains(&program_name(exe)) {
        return None;
    }
    let script = args.iter().skip(1).find(|arg| !arg.starts_with('-'))?;
    (!script.is_empty()).then_some(script)
}

/// A path's file name, without what Nix's wrappers put around it.
fn program_name(path: &str) -> &str {
    let file = path.rsplit('/').next().unwrap_or(path);
    file.strip_prefix('.')
        .and_then(|name| name.trim_end_matches('_').strip_suffix("-wrapped"))
        .unwrap_or(file)
}

/// `/proc/<pid>/stat`: when the process started, in clock ticks since boot.
fn start_ticks(stat: &str) -> Option<u64> {
    // The second field is the name in brackets, which may hold spaces and brackets itself
    let after_name = &stat[stat.rfind(')')? + 1..];
    after_name.split_whitespace().nth(19)?.parse().ok()
}

fn ticks_to_epoch_ms(ticks: u64) -> u64 {
    static BOOT_SECONDS: OnceLock<u64> = OnceLock::new();
    let boot = *BOOT_SECONDS.get_or_init(|| {
        fs::read_to_string("/proc/stat")
            .ok()
            .and_then(|stat| {
                stat.lines()
                    .find_map(|l| l.strip_prefix("btime "))?
                    .trim()
                    .parse()
                    .ok()
            })
            .unwrap_or(0)
    });
    if boot == 0 {
        return 0;
    }
    boot * 1000 + ticks * 1000 / rustix::param::clock_ticks_per_second().max(1)
}

/// The desktop entry in the name of a process's systemd scope or service, as KDE and GNOME make
/// one for each app they start (`app-org.kde.konsole-1234.scope`).
fn app_of_scope(cgroup: &str) -> Option<String> {
    let unit = cgroup
        .lines()
        .next()?
        .rsplit('/')
        .find(|part| part.starts_with("app-"))?;
    let name = unit
        .strip_prefix("app-")?
        .trim_end_matches(".scope")
        .trim_end_matches(".service");
    // Started with the session or by another program, not by the person
    if name.ends_with("@autostart") || name.ends_with(".slice") {
        return None;
    }
    let name = name.split('@').next()?;
    let name = match name.rsplit_once('-') {
        Some((app, id)) if id.chars().all(|c| c.is_ascii_hexdigit()) => app,
        _ => name,
    };
    // systemd writes a dash inside a name as \x2d
    let name = name.replace("\\x2d", "-");
    let name = ["gnome-", "flatpak-"]
        .iter()
        .find_map(|start| name.strip_prefix(start))
        .unwrap_or(&name);
    (!name.is_empty()).then(|| name.to_owned())
}

struct Window {
    pid: u32,
    title: String,
    /// The program's own name for the window (the first part of `WM_CLASS`)
    class: String,
    foreground: bool,
}

impl Window {
    fn is_steam_game(&self) -> bool {
        self.class
            .strip_prefix("steam_app_")
            .is_some_and(|id| id.parse::<u32>().is_ok_and(|id| id > 0))
    }
}

/// What a window alone says about its program.
fn from_window(window: Window) -> Option<Program> {
    if window.class.is_empty() {
        return None;
    }
    Some(Program {
        wine: window.class.to_ascii_lowercase().ends_with(".exe"),
        steam_window: window.is_steam_game(),
        foreground: window.foreground,
        exe_file: window.class,
        titles: vec![window.title],
        ..Default::default()
    })
}

struct X11 {
    connection: RustConnection,
    root: WindowId,
    client_list: Atom,
    active_window: Atom,
    pid: Atom,
    name: Atom,
}

impl X11 {
    fn connect() -> Option<Self> {
        let (connection, screen) = x11rb::connect(None).ok()?;
        let root = connection.setup().roots.get(screen)?.root;
        let atom = |name: &str| {
            let cookie = connection.intern_atom(false, name.as_bytes()).ok()?;
            Some(cookie.reply().ok()?.atom)
        };
        let (client_list, active_window) = (atom("_NET_CLIENT_LIST")?, atom("_NET_ACTIVE_WINDOW")?);
        let (pid, name) = (atom("_NET_WM_PID")?, atom("_NET_WM_NAME")?);
        Some(Self {
            connection,
            root,
            client_list,
            active_window,
            pid,
            name,
        })
    }

    fn windows(&self) -> Result<Vec<Window>, x11rb::errors::ReplyError> {
        let clients = self.numbers(self.root, self.client_list)?;
        let active = self.numbers(self.root, self.active_window)?;
        let mut windows = Vec::with_capacity(clients.len());
        for id in clients {
            // One that closed meanwhile is simply left out
            let Ok(class) = self.bytes(id, AtomEnum::WM_CLASS.into()) else {
                continue;
            };
            let class = class.split(|byte| *byte == 0).next().unwrap_or_default();
            windows.push(Window {
                pid: self
                    .numbers(id, self.pid)
                    .ok()
                    .and_then(|pids| pids.first().copied())
                    .unwrap_or(0),
                title: String::from_utf8_lossy(&self.bytes(id, self.name).unwrap_or_default())
                    .into_owned(),
                class: String::from_utf8_lossy(class).into_owned(),
                foreground: active.first() == Some(&id),
            });
        }
        Ok(windows)
    }

    fn numbers(
        &self,
        window: WindowId,
        property: Atom,
    ) -> Result<Vec<u32>, x11rb::errors::ReplyError> {
        let reply = self
            .connection
            .get_property(false, window, property, AtomEnum::ANY, 0, 1024)?
            .reply()?;
        Ok(reply.value32().map(Iterator::collect).unwrap_or_default())
    }

    fn bytes(
        &self,
        window: WindowId,
        property: Atom,
    ) -> Result<Vec<u8>, x11rb::errors::ReplyError> {
        let reply = self
            .connection
            .get_property(false, window, property, AtomEnum::ANY, 0, 256)?
            .reply()?;
        Ok(reply.value)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unix(path: &str) -> String {
        unix_path(
            path,
            || Some("/home/a/Games/Foo".into()),
            |drive| match drive {
                'z' => Some("/".into()),
                's' => Some("/mnt/ssd/SteamLibrary/steamapps".into()),
                _ => None,
            },
        )
    }

    #[test]
    fn wine_programs_are_found_by_their_windows_path() {
        let elden = r"Z:\home\a\.steam\steam\steamapps\common\ELDEN RING\Game\eldenring.exe";
        assert_eq!(exe_in(elden), Some(elden));
        assert_eq!(
            exe_in(r#""C:\Games\a b.exe" -windowed"#),
            Some(r"C:\Games\a b.exe")
        );
        assert_eq!(exe_in("/usr/bin/foo.exec"), None);
        assert_eq!(exe_in("/usr/bin/firefox"), None);
        assert_eq!(
            unix(elden),
            "/home/a/.steam/steam/steamapps/common/ELDEN RING/Game/eldenring.exe"
        );
        assert_eq!(
            unix(r"S:\common\Hades II\Ship\Hades2.exe"),
            "/mnt/ssd/SteamLibrary/steamapps/common/Hades II/Ship/Hades2.exe"
        );
        assert_eq!(unix(r"bin\Foo.exe"), "/home/a/Games/Foo/bin/Foo.exe");
        assert_eq!(unix(r"Q:\Foo.exe"), "Q:/Foo.exe");
    }

    #[test]
    fn wines_own_services_are_left_out() {
        assert!(is_wine_part(r"C:\windows\system32\services.exe", ""));
        assert!(is_wine_part(
            r"explorer.exe",
            "/home/a/.wine/drive_c/windows/explorer.exe"
        ));
        assert!(!is_wine_part(
            r"C:\Games\Foo.exe",
            "/home/a/.wine/drive_c/Games/Foo.exe"
        ));
    }

    #[test]
    fn runtimes_stand_for_the_game_they_run() {
        let args = |list: &[&str]| list.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let mono = args(&["mono", "--debug", "/games/Celeste/Celeste.exe"]);
        assert_eq!(
            interpreted("/usr/bin/mono-sgen", &mono),
            Some("/games/Celeste/Celeste.exe")
        );
        assert_eq!(interpreted("/usr/bin/mono", &args(&["mono"])), None);
        assert_eq!(
            interpreted("/usr/bin/python3", &args(&["python3", "a.py"])),
            None
        );
    }

    #[test]
    fn names_lose_the_nix_wrapper() {
        assert_eq!(
            program_name("/nix/store/x-spotify/share/.spotify-wrapped"),
            "spotify"
        );
        assert_eq!(program_name("/opt/Foo/.Foo-wrapped_"), "Foo");
        assert_eq!(program_name("/usr/bin/konsole"), "konsole");
    }

    #[test]
    fn start_time_is_read_past_an_odd_name() {
        let stat = "12 (a) (b c) S 1 12 12 0 -1 4194304 1 0 0 0 5 6 0 0 20 0 1 0 98765 1000 10";
        assert_eq!(start_ticks(stat), Some(98765));
        assert_eq!(start_ticks("garbage"), None);
    }

    #[test]
    fn apps_are_read_from_their_scope() {
        let app = |unit: &str| {
            app_of_scope(&format!(
                "0::/user.slice/user@1000.service/app.slice/{unit}"
            ))
        };
        assert_eq!(
            app("app-org.kde.konsole-4711.scope").as_deref(),
            Some("org.kde.konsole")
        );
        assert_eq!(
            app("app-gnome-firefox-4711.scope").as_deref(),
            Some("firefox")
        );
        assert_eq!(
            app(r"app-foo\x2dbar@1a2b3c.service").as_deref(),
            Some("foo-bar")
        );
        assert_eq!(app("app-org.kde.kdeconnect@autostart.service"), None);
        assert_eq!(app("pipewire.service"), None);
        let helper =
            r"app-dbus\x2d:1.3\x2dorg.kde.kwalletd6.slice/dbus-:1.3-org.kde.kwalletd6@0.service";
        assert_eq!(app(helper), None);
    }

    #[test]
    fn a_window_alone_names_wine_and_steam_games() {
        let window = |class: &str| Window {
            pid: 0,
            title: "Hades II".into(),
            class: class.into(),
            foreground: true,
        };
        let steam = from_window(window("steam_app_1145350")).unwrap();
        assert!(steam.steam_window && !steam.wine && steam.foreground);
        assert!(!from_window(window("steam_app_0")).unwrap().steam_window);
        assert!(from_window(window("eldenring.exe")).unwrap().wine);
        assert!(from_window(window("")).is_none());
    }
}
