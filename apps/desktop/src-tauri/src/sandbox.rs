//! Whether Chromium can set up its sandbox here. Without it Chromium ends the process before any
//! window opens and only a terminal shows why, so this asks first and tells the user what to do.
//! It never turns the sandbox off or picks another one.
//!
//! The usual cause is Ubuntu 23.10 and later, where AppArmor lets a program use user namespaces
//! only if a profile allows it. The deb brings one (`linux/postinst`); an AppImage or an unpacked
//! tarball runs from a path no profile knows.

use std::{collections::HashMap, ffi::CStr, path::Path};

use gtk::prelude::{DialogExt, GtkWindowExt, MessageDialogExt};
use serde::Deserialize;

/// `desktopSandbox` from packages/i18n in every language, collected by build.rs. The web app, which
/// translates the rest of the shell, never gets to load here.
const MESSAGES: &str = include_str!(concat!(env!("OUT_DIR"), "/sandbox-messages.json"));
const FALLBACK_LANGUAGE: &str = "en";
const RELEASES: &str = "https://github.com/kapsikkum/mudrix/releases";

/// 1 where AppArmor keeps user namespaces from programs without a profile that allows them
const APPARMOR_RESTRICTION: &str = "/proc/sys/kernel/apparmor_restrict_unprivileged_userns";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Blocked {
    /// Ubuntu's AppArmor restriction: an installed package is allowed, this copy is not
    AppArmor,
    /// The kernel or a container allows no user namespaces at all
    System,
}

#[derive(Deserialize)]
struct Messages {
    title: String,
    ubuntu: String,
    system: String,
}

/// Why Chromium would find no usable sandbox, or `None` when it can start.
pub fn blocked() -> Option<Blocked> {
    // Zypak stands in for the sandbox inside Flatpak. Chromium also accepts a helper the user set
    // up themselves with this variable; it checks that one on its own.
    if Path::new("/.flatpak-info").exists()
        || std::env::var_os("CHROME_DEVEL_SANDBOX").is_some_and(|helper| !helper.is_empty())
        || user_namespaces_work()
    {
        return None;
    }
    let restricted =
        std::fs::read_to_string(APPARMOR_RESTRICTION).is_ok_and(|value| value.trim() == "1");
    Some(if restricted {
        Blocked::AppArmor
    } else {
        Blocked::System
    })
}

/// Tells the user why Mudrix cannot open and what to do, in a dialog and on the terminal.
pub fn explain(blocked: Blocked) {
    let languages = gtk::glib::language_names();
    let (title, body) = text(blocked, languages.iter().map(|name| name.as_str()));
    eprintln!("{title}\n{body}");
    // Without a display there is only the terminal
    if gtk::init().is_err() {
        return;
    }
    let dialog = gtk::MessageDialog::new(
        None::<&gtk::Window>,
        gtk::DialogFlags::empty(),
        gtk::MessageType::Error,
        gtk::ButtonsType::Close,
        &title,
    );
    dialog.set_title("Mudrix");
    dialog.set_secondary_text(Some(&body));
    dialog.run();
}

/// The title and body in the first of `languages` (locale names, best first) that Mudrix speaks
fn text<'a>(blocked: Blocked, languages: impl Iterator<Item = &'a str>) -> (String, String) {
    let mut all: HashMap<String, Messages> =
        serde_json::from_str(MESSAGES).expect("build.rs wrote sandbox-messages.json");
    let language = languages
        .filter_map(translation)
        .find(|language| all.contains_key(*language))
        .unwrap_or(FALLBACK_LANGUAGE);
    let messages = all.remove(language).expect("English is always there");
    let body = match blocked {
        Blocked::AppArmor => messages.ubuntu.replace("{{url}}", RELEASES),
        Blocked::System => messages.system,
    };
    (messages.title, body)
}

/// The translation a locale name asks for. The list also has a plain "zh" after zh_TW, so only the
/// regions that write Simplified Chinese get it.
fn translation(locale: &str) -> Option<&str> {
    match locale.split(['.', '@']).next()? {
        "zh_CN" | "zh_SG" => Some("zh-Hans"),
        name => name.split('_').next(),
    }
}

/// The check Chromium makes before it picks its sandbox (`Credentials::CanCreateProcessInNewUserNS`
/// in sandbox/linux/services/credentials.cc). Creating the namespace is not enough to know: Ubuntu
/// 24.04 allows that and then denies every capability inside it, which the id maps need.
fn user_namespaces_work() -> bool {
    // SAFETY: these only read the process's ids
    let (uid, gid) = unsafe { (libc::geteuid(), libc::getegid()) };
    let uid_map = format!("{uid} {uid} 1\n");
    let gid_map = format!("{gid} {gid} 1\n");
    // SAFETY: the child only makes system calls on memory prepared above, then exits without
    // running destructors, so it is sound even if other threads were running
    let child = unsafe { libc::fork() };
    if child == 0 {
        let entered = enter_user_namespace(uid_map.as_bytes(), gid_map.as_bytes());
        // SAFETY: as above
        unsafe { libc::_exit(i32::from(!entered)) };
    }
    let mut status = 0;
    // SAFETY: waits for the child made above, if there is one
    while unsafe { libc::waitpid(child, &mut status, 0) } != child {
        if child < 0 || std::io::Error::last_os_error().raw_os_error() != Some(libc::EINTR) {
            // No answer: leave the verdict to Chromium
            return true;
        }
    }
    libc::WIFEXITED(status) && libc::WEXITSTATUS(status) == 0
}

/// Runs in the forked child: system calls only, no allocation
fn enter_user_namespace(uid_map: &[u8], gid_map: &[u8]) -> bool {
    // SAFETY: unshare takes no pointers and only changes the calling (child) process
    let unshare = || unsafe { libc::unshare(libc::CLONE_NEWUSER) } == 0;
    unshare()
        && write_file(c"/proc/self/setgroups", b"deny")
        && write_file(c"/proc/self/gid_map", gid_map)
        && write_file(c"/proc/self/uid_map", uid_map)
        && unshare()
}

fn write_file(path: &CStr, content: &[u8]) -> bool {
    // SAFETY: both pointers come from live references, with their own lengths
    unsafe {
        let file = libc::open(path.as_ptr(), libc::O_WRONLY | libc::O_CLOEXEC);
        if file < 0 {
            return false;
        }
        let written = libc::write(file, content.as_ptr().cast(), content.len());
        libc::close(file);
        usize::try_from(written) == Ok(content.len())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn speaks_the_first_known_language() {
        let title = |names: &[&str]| text(Blocked::System, names.iter().copied()).0;
        assert_eq!(title(&["de_AT.UTF-8", "de_AT", "de", "C"]), title(&["de"]));
        assert_eq!(title(&["xx_YY", "fr_CA", "C"]), title(&["fr"]));
        assert_eq!(title(&["C"]), title(&["en"]));
        assert_ne!(title(&["de"]), title(&["en"]));
    }

    #[test]
    fn tells_simplified_from_traditional_chinese() {
        let title = |names: &[&str]| text(Blocked::System, names.iter().copied()).0;
        assert_ne!(title(&["zh_CN.UTF-8", "zh_CN", "zh", "C"]), title(&["en"]));
        assert_eq!(title(&["zh_TW.UTF-8", "zh_TW", "zh", "C"]), title(&["en"]));
    }

    #[test]
    fn says_where_to_get_a_copy_that_opens() {
        let (_, body) = text(Blocked::AppArmor, ["ja"].into_iter());
        assert!(body.contains(RELEASES));
        assert!(!body.contains("{{"));
    }
}
