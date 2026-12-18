//! What `flatpak update` would change for the declared apps and runtimes of one installation, from
//! `flatpak list` and each of their remotes' `flatpak remote-ls --updates`, which need no root.
//! Flatpak tells versions apart by commit; the version a remote's update brings comes from its
//! AppStream data, which Flatpak downloads separately and may not have.

use super::{Manager, Query};
use crate::outdated::{OutdatedPackage, is_newer};

const INSTALLED_COLUMNS: &str = "--columns=application,branch,origin,version,active";
const UPDATE_COLUMNS: &str = "--columns=application,branch,version,commit";

/// An installed app or runtime, from `flatpak list`.
#[derive(Debug, PartialEq, Eq)]
struct Installed<'a> {
    application: &'a str,
    branch: &'a str,
    origin: &'a str,
    version: Option<&'a str>,
    commit: &'a str,
}

/// An update a remote has for an installed app or runtime, from `flatpak remote-ls --updates`.
#[derive(Debug, PartialEq, Eq)]
struct Update<'a> {
    application: &'a str,
    branch: &'a str,
    version: Option<&'a str>,
    commit: &'a str,
}

/// The apps and runtimes among `ids` that their remote has an update for, and a warning for
/// each remote, or the whole installation, that could not answer. `installation` is `--user` or
/// `--system`, the one `manager` installs to.
pub(super) fn upgrades(
    query: &Query<'_>,
    manager: Manager,
    installation: &str,
    ids: &[&str],
) -> (Vec<OutdatedPackage>, Vec<String>) {
    let listed = match query.output("flatpak", &["list", installation, INSTALLED_COLUMNS]) {
        Ok(listed) => listed,
        Err(reason) => {
            return (Vec::new(), vec![format!("skipped {} packages: {reason}", manager.prefix())]);
        }
    };
    let installed: Vec<Installed<'_>> = installed_refs(&listed)
        .into_iter()
        .filter(|installed| ids.contains(&installed.application))
        .collect();
    let mut origins: Vec<&str> = Vec::new();
    for installed in &installed {
        if !origins.contains(&installed.origin) {
            origins.push(installed.origin);
        }
    }
    let (mut items, mut warnings) = (Vec::new(), Vec::new());
    for origin in origins {
        let args = ["remote-ls", "--updates", installation, UPDATE_COLUMNS, origin];
        match query.output("flatpak", &args) {
            Ok(output) => {
                let from_origin = installed.iter().filter(|installed| installed.origin == origin);
                items.extend(pending(manager, from_origin, &updates(&output)));
            }
            Err(reason) => warnings
                .push(format!("skipped {} packages from {origin}: {reason}", manager.prefix())),
        }
    }
    (items, warnings)
}

/// Each installed ref with an update, as its version and the update's, or as the two commits
/// when the update's version is unknown or not newer, such as a rebuild of the same version.
fn pending<'a>(
    manager: Manager,
    installed: impl Iterator<Item = &'a Installed<'a>>,
    updates: &[Update<'_>],
) -> Vec<OutdatedPackage> {
    installed
        .filter_map(|local| {
            let remote = updates.iter().find(|update| {
                update.application == local.application && update.branch == local.branch
            })?;
            let newer = remote
                .version
                .filter(|latest| local.version.is_none_or(|installed| is_newer(latest, installed)));
            let package = manager.key(local.application);
            Some(match newer {
                Some(latest) => OutdatedPackage {
                    package,
                    installed: local.version.map(str::to_string),
                    latest: latest.to_string(),
                },
                None => OutdatedPackage {
                    package,
                    installed: Some(local.commit.to_string()),
                    latest: remote.commit.to_string(),
                },
            })
        })
        .collect()
}

/// `flatpak list` rows, tab-separated in [`INSTALLED_COLUMNS`] order.
fn installed_refs(output: &str) -> Vec<Installed<'_>> {
    output
        .lines()
        .filter_map(|line| match line.split('\t').collect::<Vec<_>>()[..] {
            [application, branch, origin, version, commit] => {
                Some(Installed { application, branch, origin, version: known(version), commit })
            }
            _ => None,
        })
        .collect()
}

/// `flatpak remote-ls --updates` rows, tab-separated in [`UPDATE_COLUMNS`] order.
fn updates(output: &str) -> Vec<Update<'_>> {
    output
        .lines()
        .filter_map(|line| match line.split('\t').collect::<Vec<_>>()[..] {
            [application, branch, version, commit] => {
                Some(Update { application, branch, version: known(version), commit })
            }
            _ => None,
        })
        .collect()
}

/// A version column, which Flatpak leaves empty when it does not know the version.
fn known(version: &str) -> Option<&str> {
    Some(version.trim()).filter(|version| !version.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    const FLATSEAL: &str = "com.github.tchx84.Flatseal";

    fn update(package: &str, installed: &str, latest: &str) -> OutdatedPackage {
        OutdatedPackage {
            package: package.into(),
            installed: Some(installed.into()),
            latest: latest.into(),
        }
    }

    #[test]
    fn rows_read_every_column_and_an_empty_version_as_unknown() {
        // `flatpak list --system` and `flatpak remote-ls --updates --system`, Flatpak 1.14.6,
        // whose system installation had no AppStream data.
        assert_eq!(
            installed_refs(
                "com.github.tchx84.Flatseal\tstable\tflathub\t2.3.1\te4bc52b0ce61\norg.gnome.Platform\t50\tflathub\t\t0a1b2c3d4e5f\n"
            ),
            [
                Installed {
                    application: FLATSEAL,
                    branch: "stable",
                    origin: "flathub",
                    version: Some("2.3.1"),
                    commit: "e4bc52b0ce61",
                },
                Installed {
                    application: "org.gnome.Platform",
                    branch: "50",
                    origin: "flathub",
                    version: None,
                    commit: "0a1b2c3d4e5f",
                },
            ]
        );
        assert_eq!(
            updates("com.github.tchx84.Flatseal\tstable\t\t317aa9e2a1eb\n"),
            [Update {
                application: FLATSEAL,
                branch: "stable",
                version: None,
                commit: "317aa9e2a1eb"
            }]
        );
    }

    #[test]
    fn a_newer_version_is_shown_when_the_remote_names_one() {
        let installed = [Installed {
            application: FLATSEAL,
            branch: "stable",
            origin: "flathub",
            version: Some("2.4.0"),
            commit: "a71ae63f10c2",
        }];
        let newer = [Update {
            application: FLATSEAL,
            branch: "stable",
            version: Some("2.4.1"),
            commit: "317aa9e2a1eb",
        }];
        assert_eq!(
            pending(Manager::FlatpakUser, installed.iter(), &newer),
            [update("flatpak-user:com.github.tchx84.Flatseal", "2.4.0", "2.4.1")]
        );
    }

    #[test]
    fn the_commits_are_shown_when_the_remote_names_no_newer_version() {
        let installed = Installed {
            application: FLATSEAL,
            branch: "stable",
            origin: "flathub",
            version: Some("2.4.1"),
            commit: "ef54cca6b14d",
        };
        let commits = update("flatpak:com.github.tchx84.Flatseal", "ef54cca6b14d", "317aa9e2a1eb");
        for version in [None, Some("2.4.1"), Some("2.4.0")] {
            let rebuild = [Update {
                application: FLATSEAL,
                branch: "stable",
                version,
                commit: "317aa9e2a1eb",
            }];
            assert_eq!(
                pending(Manager::Flatpak, std::iter::once(&installed), &rebuild),
                std::slice::from_ref(&commits),
                "{version:?}"
            );
        }
    }

    #[test]
    fn only_the_same_branch_s_update_counts() {
        let installed = [Installed {
            application: "org.gnome.Platform",
            branch: "49",
            origin: "flathub",
            version: None,
            commit: "0a1b2c3d4e5f",
        }];
        let other_branch = [Update {
            application: "org.gnome.Platform",
            branch: "50",
            version: None,
            commit: "9f8e7d6c5b4a",
        }];
        assert!(pending(Manager::Flatpak, installed.iter(), &other_branch).is_empty());
    }
}
