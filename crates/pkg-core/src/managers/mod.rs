//! The package managers pkg asks itself what an upgrade would change, because mise's upgrade plan
//! names their packages but no versions: apt and Flatpak. Every query reads only and needs no
//! root; it runs as mise does, in the caller's environment from the home directory, with stdin
//! closed.

mod apt;
mod flatpak;

use std::ffi::OsStr;
use std::process::{Command, Stdio};

use crate::environment::Environment;
use crate::outdated::OutdatedPackage;
use crate::settings::find_on_path;

/// A manager whose upgrades mise plans without versions.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Manager {
    Apt,
    /// The system-wide Flatpak installation.
    Flatpak,
    /// The current user's Flatpak installation.
    FlatpakUser,
}

impl Manager {
    pub(crate) const ALL: [Manager; 3] = [Manager::Apt, Manager::Flatpak, Manager::FlatpakUser];

    /// The prefix of the manager's `[bootstrap.packages]` keys.
    pub(crate) fn prefix(self) -> &'static str {
        match self {
            Manager::Apt => "apt",
            Manager::Flatpak => "flatpak",
            Manager::FlatpakUser => "flatpak-user",
        }
    }

    /// The key of a package as mise passes it to the manager: `apt:curl` for `curl=8.5.0-2`.
    pub(crate) fn key(self, package: &str) -> String {
        let name = match self {
            Manager::Apt => package.split_once('=').map_or(package, |(name, _)| name),
            Manager::Flatpak | Manager::FlatpakUser => package,
        };
        format!("{}:{name}", self.prefix())
    }

    /// What upgrading `packages`, named as mise passes them to the manager, would change, and a
    /// warning for each part the manager could not answer or answered from old data.
    pub(crate) fn upgrades(
        self,
        query: &Query<'_>,
        packages: &[&str],
    ) -> (Vec<OutdatedPackage>, Vec<String>) {
        match self {
            Manager::Apt => apt::upgrades(query, packages),
            Manager::Flatpak => flatpak::upgrades(query, self, "--system", packages),
            Manager::FlatpakUser => flatpak::upgrades(query, self, "--user", packages),
        }
    }
}

/// Runs a manager's own read-only commands.
pub(crate) struct Query<'a> {
    environment: &'a Environment<'a>,
}

impl<'a> Query<'a> {
    pub(crate) fn new(environment: &'a Environment<'a>) -> Self {
        Self { environment }
    }

    /// What `program` printed on stdout, or why it could not answer: it is not on `PATH`, it
    /// cannot start, or it failed, preferably with the error it printed.
    fn output(&self, program: &str, args: &[&str]) -> Result<String, String> {
        let environment = self.environment;
        let path = environment
            .child_env
            .get(OsStr::new("PATH"))
            .and_then(|path| find_on_path(OsStr::new(program), path))
            .ok_or_else(|| format!("{program} is not on PATH"))?;
        let output = Command::new(path)
            .args(args)
            .current_dir(environment.home)
            .env_clear()
            .envs(environment.child_env)
            .env("HOME", environment.home)
            .stdin(Stdio::null())
            .output()
            .map_err(|error| format!("cannot run {program}: {error}"))?;
        if output.status.success() {
            return Ok(String::from_utf8_lossy(&output.stdout).into_owned());
        }
        Err(error_line(&String::from_utf8_lossy(&output.stderr)).unwrap_or_else(|| {
            let status = output.status.code().map_or("a signal".into(), |code| code.to_string());
            format!("`{program} {}` exited with {status}", args.join(" "))
        }))
    }
}

/// The first error a manager printed, without apt's `E: ` or Flatpak's `error: ` before it.
fn error_line(stderr: &str) -> Option<String> {
    stderr
        .lines()
        .find_map(|line| line.strip_prefix("E: ").or_else(|| line.strip_prefix("error: ")))
        .map(|message| message.trim().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failure_names_the_error_the_manager_printed() {
        let apt = "W: Unable to read /etc/apt/apt.conf.d/ - DirectoryExists (2: No such file or directory)\nE: Version '2.1.1~rc1' for 'tree' was not found\n";
        assert_eq!(
            error_line(apt).as_deref(),
            Some("Version '2.1.1~rc1' for 'tree' was not found")
        );
        let flatpak = "error: Remote \"nosuch\" not found in the user installation\n";
        assert_eq!(
            error_line(flatpak).as_deref(),
            Some("Remote \"nosuch\" not found in the user installation")
        );
        assert_eq!(error_line("Segmentation fault\n"), None);
    }

    #[test]
    fn an_apt_package_s_key_leaves_out_its_pin() {
        assert_eq!(Manager::Apt.key("curl=8.5.0-2ubuntu10"), "apt:curl");
        assert_eq!(Manager::Apt.key("tree:arm64"), "apt:tree:arm64");
        assert_eq!(Manager::FlatpakUser.key("org.gnome.Builder"), "flatpak-user:org.gnome.Builder");
    }
}
