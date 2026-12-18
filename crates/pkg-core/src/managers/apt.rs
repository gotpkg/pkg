//! What `apt-get install --only-upgrade` would change, from apt's own simulation of it. A
//! simulation needs no root, so it reads apt's package lists as they were last refreshed.

use super::{Manager, Query};
use crate::outdated::OutdatedPackage;

/// Why apt's answer can be behind `pkg update`, which refreshes the package lists first.
const OLD_LISTS: &str = "apt's package lists were not refreshed, which needs root, so `pkg update` \
                         may find newer apt packages";

/// The packages, as mise passes them to apt (`git`, `curl=8.5.0-2ubuntu10`, `gcc:arm64`), that
/// the upgrade would change, and a warning that the package lists may be old, or why apt could
/// not answer.
pub(super) fn upgrades(
    query: &Query<'_>,
    packages: &[&str],
) -> (Vec<OutdatedPackage>, Vec<String>) {
    let mut args = vec!["--simulate", "install", "--only-upgrade", "--"];
    args.extend_from_slice(packages);
    match query.output("apt-get", &args) {
        Ok(output) => (simulated_upgrades(&output, packages), vec![OLD_LISTS.into()]),
        Err(reason) => (Vec::new(), vec![format!("skipped apt packages: {reason}")]),
    }
}

/// Each of `packages` that the simulation upgrades. Packages the upgrade would install or upgrade
/// along with them, such as new dependencies, are not declared and are left out.
fn simulated_upgrades(output: &str, packages: &[&str]) -> Vec<OutdatedPackage> {
    let installs: Vec<Install<'_>> = output.lines().filter_map(Install::read).collect();
    packages
        .iter()
        .filter_map(|package| {
            let name = package.split_once('=').map_or(*package, |(name, _)| name);
            let install = installs.iter().find(|install| install.is(name))?;
            Some(OutdatedPackage {
                package: Manager::Apt.key(package),
                installed: install.installed.map(str::to_string),
                latest: install.version.to_string(),
            })
        })
        .collect()
}

/// One `Inst <name> [<installed>] (<version> <releases> [<architecture>])` line of a simulation.
struct Install<'a> {
    name: &'a str,
    installed: Option<&'a str>,
    version: &'a str,
    architecture: Option<&'a str>,
}

impl<'a> Install<'a> {
    fn read(line: &'a str) -> Option<Self> {
        let (name, rest) = line.strip_prefix("Inst ")?.split_once(' ')?;
        let (installed, rest) = match rest.strip_prefix('[') {
            Some(rest) => {
                let (installed, rest) = rest.split_once(']')?;
                (Some(installed), rest.trim_start())
            }
            None => (None, rest),
        };
        let (candidate, _) = rest.strip_prefix('(')?.rsplit_once(')')?;
        let version = candidate.split_whitespace().next()?;
        let architecture =
            candidate.rsplit_once('[').and_then(|(_, architecture)| architecture.strip_suffix(']'));
        Some(Self { name, installed, version, architecture })
    }

    /// Whether this is `name` as apt takes it. apt writes a package of the machine's own
    /// architecture without its `:<architecture>`, which `name` may have.
    fn is(&self, name: &str) -> bool {
        if self.name == name {
            return true;
        }
        match (name.split_once(':'), self.architecture) {
            (Some((base, architecture)), Some(own)) => self.name == base && architecture == own,
            _ => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `apt-get --simulate install --only-upgrade -- git=1:2.43.0-1ubuntu7.5 curl tree:arm64` on
    /// Ubuntu 24.04 (arm64), apt 2.7.14, run without root.
    const SIMULATION: &str = "\
NOTE: This is only a simulation!
      apt-get needs root privileges for real execution.
      Keep also in mind that locking is deactivated,
      so don't depend on the relevance to the real current situation!
Reading package lists...
Building dependency tree...
Reading state information...
curl is already the newest version (8.5.0-2ubuntu10.17).
Suggested packages:
  gettext-base git-daemon-run | git-daemon-sysvinit git-doc git-email git-gui
  gitk gitweb git-cvs git-mediawiki git-svn
The following packages will be upgraded:
  git git-man tree
3 upgraded, 0 newly installed, 0 to remove and 3 not upgraded.
Inst git-man [1:2.43.0-1ubuntu7] (1:2.43.0-1ubuntu7.5 Ubuntu:24.04/noble-updates, Ubuntu:24.04/noble-security [all])
Inst git [1:2.43.0-1ubuntu7] (1:2.43.0-1ubuntu7.5 Ubuntu:24.04/noble-updates, Ubuntu:24.04/noble-security [arm64])
Inst tree [2.1.1-2ubuntu3] (2.1.1-2ubuntu3.24.04.2 Ubuntu:24.04/noble-updates [arm64])
Conf git-man (1:2.43.0-1ubuntu7.5 Ubuntu:24.04/noble-updates, Ubuntu:24.04/noble-security [all])
Conf git (1:2.43.0-1ubuntu7.5 Ubuntu:24.04/noble-updates, Ubuntu:24.04/noble-security [arm64])
Conf tree (2.1.1-2ubuntu3.24.04.2 Ubuntu:24.04/noble-updates [arm64])
";

    fn upgrade(package: &str, installed: &str, latest: &str) -> OutdatedPackage {
        OutdatedPackage {
            package: package.into(),
            installed: Some(installed.into()),
            latest: latest.into(),
        }
    }

    #[test]
    fn the_simulation_upgrades_declared_packages_but_not_their_dependencies() {
        let packages = ["git=1:2.43.0-1ubuntu7.5", "curl", "tree:arm64"];
        assert_eq!(
            simulated_upgrades(SIMULATION, &packages),
            [
                upgrade("apt:git", "1:2.43.0-1ubuntu7", "1:2.43.0-1ubuntu7.5"),
                upgrade("apt:tree:arm64", "2.1.1-2ubuntu3", "2.1.1-2ubuntu3.24.04.2"),
            ]
        );
    }

    #[test]
    fn a_package_of_another_architecture_is_matched_by_its_qualified_name() {
        // apt names a package of this machine's architecture without `:<arch>`.
        let output = "\
Inst gcc [4:13.2.0-7ubuntu1] (4:13.2.0-7ubuntu2 Ubuntu:24.04/noble-updates [arm64])
Inst libc6:amd64 [2.39-0ubuntu8.3] (2.39-0ubuntu8.4 Ubuntu:24.04/noble-updates [amd64])
";
        assert_eq!(
            simulated_upgrades(output, &["gcc:amd64", "libc6:amd64", "gcc:arm64"]),
            [
                upgrade("apt:libc6:amd64", "2.39-0ubuntu8.3", "2.39-0ubuntu8.4"),
                upgrade("apt:gcc:arm64", "4:13.2.0-7ubuntu1", "4:13.2.0-7ubuntu2"),
            ]
        );
    }

    #[test]
    fn nothing_to_upgrade_lists_nothing() {
        let output = "Reading package lists...\ncurl is already the newest version (8.5.0-2ubuntu10.17).\n0 upgraded, 0 newly installed, 0 to remove and 6 not upgraded.\n";
        assert!(simulated_upgrades(output, &["curl"]).is_empty());
    }
}
