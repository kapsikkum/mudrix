//! What goes into the app's logs, the same on every platform. Debug and trace stay out: the SDK
//! puts event contents there. The SDK sites turned down log once per room on every sync

pub const LOG_FILTER: &str = "info,matrix_sdk_base::room::display_name=error,matrix_sdk::latest_events=off,matrix_sdk::http_client=off";

#[cfg(not(target_arch = "wasm32"))]
pub use file::{start_log_file, start_log_file_with};

/// A line from the app's own code (Swift, Kotlin) in the app's logs, under `mudrix::app`
pub fn app_line(category: &str, warning: bool, message: &str) {
    if warning {
        tracing::warn!(target: "mudrix::app", "{category}: {message}");
    } else {
        tracing::info!(target: "mudrix::app", "{category}: {message}");
    }
}

#[cfg(not(target_arch = "wasm32"))]
mod file {
    use std::{
        fs::{File, OpenOptions},
        io::{self, Read, Seek, SeekFrom, Write},
        path::{Path, PathBuf},
        sync::Mutex,
    };

    use tracing_subscriber::{layer::Identity, Layer, Registry};

    use super::LOG_FILTER;

    const MAX_BYTES: u64 = 10 * 1024 * 1024;
    const KEEP_BYTES: u64 = MAX_BYTES / 2;

    /// One file that never passes `MAX_BYTES`: when it gets there, the oldest half goes
    pub(super) struct LogFile {
        path: PathBuf,
        open: Mutex<Option<(File, u64)>>,
    }

    impl LogFile {
        pub(super) fn new(path: PathBuf) -> Self {
            LogFile {
                path,
                open: Mutex::new(None),
            }
        }

        fn open(&self) -> io::Result<(File, u64)> {
            let file = OpenOptions::new()
                .create(true)
                .append(true)
                .open(&self.path)?;
            let size = file.metadata()?.len();
            Ok((file, size))
        }

        fn drop_oldest(&self) -> io::Result<()> {
            let mut file = File::open(&self.path)?;
            let size = file.metadata()?.len();
            file.seek(SeekFrom::Start(size.saturating_sub(KEEP_BYTES)))?;
            let mut newest = Vec::new();
            file.read_to_end(&mut newest)?;
            let start = newest.iter().position(|&b| b == b'\n').map_or(0, |i| i + 1);
            let trimmed = self.path.with_extension("log.tmp");
            std::fs::write(&trimmed, &newest[start..])?;
            std::fs::rename(&trimmed, &self.path)
        }
    }

    impl Write for &LogFile {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            let mut open = self.open.lock().unwrap_or_else(|e| e.into_inner());
            if open.is_none() {
                *open = self.open().ok();
            }
            let Some((file, size)) = open.as_mut() else {
                return Ok(bytes.len());
            };
            if file.write_all(bytes).is_ok() {
                *size += bytes.len() as u64;
            }
            if *size >= MAX_BYTES {
                *open = None;
                let _ = self.drop_oldest();
            }
            Ok(bytes.len())
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    /// The filter for the log file: `MUDRIX_LOG` replaces `LOG_FILTER`
    fn filter() -> tracing_subscriber::EnvFilter {
        std::env::var("MUDRIX_LOG")
            .ok()
            .and_then(|custom| tracing_subscriber::EnvFilter::try_new(custom).ok())
            .unwrap_or_else(|| tracing_subscriber::EnvFilter::new(LOG_FILTER))
    }

    /// The log file `{name}.log` in `dir`, at most 10 MB with the newest lines kept, plus stderr
    /// in every profile, so release lines (the web app's `mudrix::web` warnings included) reach a
    /// terminal or CI capture, not only the file. `MUDRIX_LOG` replaces the filter
    pub fn start_log_file(
        dir: &Path,
        name: &str,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        start_log_file_with(dir, name, Identity::new())
    }

    /// Like [`start_log_file`], with one more output that brings its own filter (logcat on
    /// Android)
    pub fn start_log_file_with<L>(
        dir: &Path,
        name: &str,
        extra: L,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>>
    where
        L: Layer<Registry> + Send + Sync + 'static,
    {
        use tracing_subscriber::{fmt, prelude::*};

        std::fs::create_dir_all(dir)?;
        let file: &'static LogFile =
            Box::leak(Box::new(LogFile::new(dir.join(format!("{name}.log")))));
        tracing_subscriber::registry()
            .with(extra)
            .with(
                fmt::layer()
                    .with_ansi(false)
                    .with_writer(move || file)
                    .with_filter(filter()),
            )
            .with(
                fmt::layer()
                    .with_ansi(false)
                    .with_writer(io::stderr)
                    .with_filter(filter()),
            )
            .try_init()?;
        let previous = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            tracing::error!(target: "mudrix", "panic: {info}");
            previous(info);
        }));
        tracing::info!(
            target: "mudrix",
            "started on {} {}, version {}",
            std::env::consts::OS,
            std::env::consts::ARCH,
            env!("MUDRIX_APP_VERSION")
        );
        Ok(())
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn keeps_the_newest_lines_under_the_cap() {
            let dir = std::env::temp_dir().join(format!("mudrix-log-cap-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            let log = LogFile::new(dir.join("test.log"));
            let lines = MAX_BYTES / 64 * 3;
            for i in 0..lines {
                (&log).write_all(format!("{i:0>63}\n").as_bytes()).unwrap();
            }
            let text = std::fs::read_to_string(dir.join("test.log")).unwrap();
            assert!(text.len() as u64 <= MAX_BYTES, "{}", text.len());
            assert!(text.len() as u64 >= KEEP_BYTES - 64, "{}", text.len());
            assert!(text.lines().all(|line| line.len() == 63));
            assert_eq!(
                text.lines().last().unwrap().parse::<u64>().unwrap(),
                lines - 1
            );
            assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
            std::fs::remove_dir_all(&dir).unwrap();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::LOG_FILTER;

    #[test]
    fn filter_parses() {
        assert!(tracing_subscriber::EnvFilter::try_new(LOG_FILTER).is_ok());
        assert!(LOG_FILTER
            .parse::<tracing_subscriber::filter::Targets>()
            .is_ok());
    }
}
