//! Opening a URL in the person's browser: the program `BROWSER` names, else the platform's opener.

use std::collections::BTreeMap;
use std::ffi::{OsStr, OsString};
use std::path::PathBuf;
use std::process::{Command, Stdio};

use crate::settings::find_on_path;

/// The program that opens URLs, and the arguments that come before the URL.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Opener {
    pub program: PathBuf,
    arguments: Vec<OsString>,
}

impl Opener {
    /// `BROWSER` from `environment` when it is set, otherwise `open` on macOS, `xdg-open`
    /// elsewhere on Unix, or the URL protocol handler on Windows, found on the environment's
    /// `PATH`. `None` when there is no such program.
    pub(crate) fn find(environment: &BTreeMap<OsString, OsString>) -> Option<Opener> {
        let path = environment.get(OsStr::new("PATH")).cloned().unwrap_or_default();
        let locate = |name: &OsStr| {
            let candidate = PathBuf::from(name);
            if candidate.is_absolute() {
                crate::settings::is_executable(&candidate).then_some(candidate)
            } else {
                find_on_path(name, &path)
            }
        };
        if let Some(browser) =
            environment.get(OsStr::new("BROWSER")).filter(|value| !value.is_empty())
        {
            return locate(browser).map(|program| Opener { program, arguments: Vec::new() });
        }
        let (name, arguments): (&str, &[&str]) = if cfg!(target_os = "macos") {
            ("open", &[])
        } else if cfg!(windows) {
            ("rundll32.exe", &["url.dll,FileProtocolHandler"])
        } else {
            ("xdg-open", &[])
        };
        locate(OsStr::new(name)).map(|program| Opener {
            program,
            arguments: arguments.iter().map(OsString::from).collect(),
        })
    }

    /// Starts the opener for `url` with the child environment and waits for it, since `open` and
    /// `xdg-open` return once the browser has the URL.
    ///
    /// # Errors
    ///
    /// Why the opener did not start or failed, in a sentence.
    pub(crate) fn open(
        &self,
        url: &str,
        environment: &BTreeMap<OsString, OsString>,
    ) -> Result<(), String> {
        let status = Command::new(&self.program)
            .args(&self.arguments)
            .arg(url)
            .env_clear()
            .envs(environment)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|error| format!("cannot run {}: {error}", self.program.display()))?;
        if status.success() {
            Ok(())
        } else {
            Err(format!("{} exited with {status}", self.program.display()))
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn browser_names_the_program() {
        let directory = tempfile::tempdir().unwrap();
        let script = directory.path().join("fake-browser");
        std::fs::write(&script, "#!/bin/sh\n").unwrap();
        std::fs::set_permissions(
            &script,
            <std::fs::Permissions as std::os::unix::fs::PermissionsExt>::from_mode(0o755),
        )
        .unwrap();
        let environment: BTreeMap<OsString, OsString> = [
            (OsString::from("BROWSER"), OsString::from("fake-browser")),
            (OsString::from("PATH"), directory.path().as_os_str().to_owned()),
        ]
        .into();
        assert_eq!(Opener::find(&environment).map(|opener| opener.program), Some(script));
        let missing: BTreeMap<OsString, OsString> =
            [(OsString::from("BROWSER"), OsString::from("no-such-browser"))].into();
        assert_eq!(Opener::find(&missing), None);
    }
}
