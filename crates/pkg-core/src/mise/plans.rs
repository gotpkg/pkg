//! Reading the plans mise prints for install, prune, and upgrade, which have no JSON form.
//!
//! The parsers recognize only the lines they need and skip every other line, so a line mise adds
//! in a later release is ignored rather than misread.

use crate::managers::Manager;
use crate::{PlannedAction, PlannedItem};

/// The packages a prune removes, from its `remove brew:pkgconf@3.0.10` lines, as `(key, version)`.
pub(crate) fn removals(output: &str) -> Vec<(String, Option<String>)> {
    output
        .lines()
        .filter_map(|line| line.trim().strip_prefix("remove "))
        .filter_map(|package| package.split_whitespace().next())
        .filter(|package| package.contains(':'))
        .map(|package| {
            let (manager, rest) = package.split_once(':').unwrap_or(("", package));
            // `brew:postgresql@17@17.6`: the last `@` starts the version.
            match rest.rsplit_once('@').filter(|(name, _)| !name.is_empty()) {
                Some((name, version)) => (format!("{manager}:{name}"), Some(version.to_string())),
                None => (package.to_string(), None),
            }
        })
        .collect()
}

/// A prune's removals as the items it uninstalls.
pub(crate) fn uninstalls(removals: &[(String, Option<String>)]) -> Vec<PlannedItem> {
    removals
        .iter()
        .map(|(name, version)| PlannedItem {
            name: name.clone(),
            version: version.clone(),
            action: PlannedAction::Uninstall,
        })
        .collect()
}

/// Every item an install plan installs, dependencies included: formulae from
/// `pour <name>/<version> (requested)` or `(dependency)` and
/// `build <name>/<version> from source (requested, ...)`, casks from
/// `install cask <token>/<version>`.
pub(crate) fn install_plan(output: &str) -> Vec<PlannedItem> {
    let mut items = Vec::new();
    for line in output.lines().map(str::trim) {
        if let Some(rest) = line.strip_prefix("install cask ") {
            if let Some((token, version)) = rest.split_whitespace().next().and_then(item_version) {
                // A cask version can carry a build hash after a comma.
                let version = version.split(',').next().map(str::to_string);
                let name = format!("brew-cask:{token}");
                items.push(PlannedItem { name, version, action: PlannedAction::Install });
            }
        } else if let Some(rest) =
            line.strip_prefix("pour ").or_else(|| line.strip_prefix("build "))
        {
            let action = if line.contains("(requested") {
                PlannedAction::Install
            } else if line.contains("(dependency") {
                PlannedAction::InstallDependency
            } else {
                continue;
            };
            if let Some((name, version)) = rest.split_whitespace().next().and_then(item_version) {
                let name = format!("brew:{name}");
                items.push(PlannedItem { name, version: Some(version), action });
            }
        }
    }
    items
}

/// `name/version`, split at the last `/` so a tap's `owner/tap/name` stays whole.
fn item_version(word: &str) -> Option<(String, String)> {
    word.rsplit_once('/')
        .filter(|(name, version)| !name.is_empty() && !version.is_empty())
        .map(|(name, version)| (name.to_string(), version.to_string()))
}

/// What `mise bootstrap packages upgrade --dry-run` would do: Homebrew's packages with their new
/// versions, and the packages it passes to apt and Flatpak, whose commands name no versions.
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct UpgradePlan {
    pub upgrades: Vec<PlannedUpgrade>,
    /// Casks mise leaves alone, such as apps that update themselves, with mise's reason.
    pub skipped: Vec<(String, String)>,
    /// One entry for each manager mise would upgrade without naming versions, in mise's order.
    pub unversioned: Vec<ManagerUpgrade>,
}

/// The packages mise would pass to a manager's upgrade, as it writes them: `git`,
/// `curl=8.5.0-2ubuntu10` for a pinned apt package, `org.gnome.Builder`.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct ManagerUpgrade {
    pub manager: Manager,
    pub packages: Vec<String>,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct PlannedUpgrade {
    /// `brew` or `brew-cask`.
    pub manager: &'static str,
    /// The formula's short name (`tg` for `alyraffauf/tap/tg`) or the cask's token.
    pub name: String,
    pub version: String,
}

/// Reads the upgrade plan. Formulae appear as `pour <name>/<version> (requested)` or
/// `build <name>/<version> from source (requested, ...)`; dependencies say `(dependency)` and are
/// not upgrades of a declared package. Casks appear as `install cask <token>/<version>` and
/// `mise brew-cask:<token>: skipped: <reason>`. apt's packages follow the `--` of
/// `[sudo env DEBIAN_FRONTEND=noninteractive] apt-get install -y --only-upgrade -- <packages>`,
/// and Flatpak's are the IDs of `flatpak update --user|--system --noninteractive <ids>`.
pub(crate) fn upgrade_plan(output: &str) -> UpgradePlan {
    let mut plan = UpgradePlan::default();
    for line in output.lines().map(str::trim) {
        if let Some(rest) = line.strip_prefix("install cask ") {
            if let Some((name, version)) = rest.split_whitespace().next().and_then(name_version) {
                // A cask version can carry a build hash after a comma.
                let version = version.split(',').next().unwrap_or(&version).to_string();
                plan.upgrades.push(PlannedUpgrade { manager: "brew-cask", name, version });
            }
        } else if let Some(rest) =
            line.strip_prefix("pour ").or_else(|| line.strip_prefix("build "))
        {
            if !line.contains("(requested") {
                continue;
            }
            if let Some((name, version)) = rest.split_whitespace().next().and_then(name_version) {
                plan.upgrades.push(PlannedUpgrade { manager: "brew", name, version });
            }
        } else if let Some(rest) = line.strip_prefix("mise brew-cask:")
            && let Some((token, reason)) = rest.split_once(": skipped: ")
        {
            plan.skipped.push((format!("brew-cask:{token}"), reason.to_string()));
        } else if let Some((manager, packages)) = unversioned_upgrade(line) {
            match plan.unversioned.iter_mut().find(|upgrade| upgrade.manager == manager) {
                Some(upgrade) => upgrade.packages.extend(packages),
                None => plan.unversioned.push(ManagerUpgrade { manager, packages }),
            }
        }
    }
    plan
}

/// The manager and packages of an `apt-get install ... --only-upgrade -- <packages>` or a
/// `flatpak update --user|--system ... <ids>` command, after whatever mise elevates it with.
fn unversioned_upgrade(line: &str) -> Option<(Manager, Vec<String>)> {
    if line.starts_with("mise ") {
        return None;
    }
    let words: Vec<&str> = line.split_whitespace().collect();
    let command = |program: &str, subcommand: &str| {
        words.windows(2).position(|pair| pair == [program, subcommand]).map(|at| &words[at + 2..])
    };
    if let Some(options) = command("apt-get", "install") {
        let (options, packages) = options.split_at(options.iter().position(|word| *word == "--")?);
        return (options.contains(&"--only-upgrade") && packages.len() > 1).then(|| {
            (Manager::Apt, packages[1..].iter().map(|word| (*word).to_string()).collect())
        });
    }
    let arguments = command("flatpak", "update")?;
    let manager = if arguments.contains(&"--user") {
        Manager::FlatpakUser
    } else if arguments.contains(&"--system") {
        Manager::Flatpak
    } else {
        return None;
    };
    let ids: Vec<String> = arguments
        .iter()
        .filter(|word| !word.starts_with('-'))
        .map(|word| (*word).to_string())
        .collect();
    (!ids.is_empty()).then_some((manager, ids))
}

fn name_version(word: &str) -> Option<(String, String)> {
    word.split_once('/')
        .filter(|(name, version)| !name.is_empty() && !version.is_empty())
        .map(|(name, version)| (name.to_string(), version.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_install_plan_lists_every_formula_and_cask_it_installs() {
        // `mise bootstrap packages use --dry-run -g brew:wget`, mise 2026.11.9.
        let output = "\
~/.config/mise/config.toml: \"brew:wget\" = \"latest\"
mkdir -p /opt/homebrew/Cellar
pour ca-certificates/2026-11-05 (dependency)
pour openssl@4/4.1.0 (dependency)
pour wget/1.25.0_2 (requested)
build tg/0.10.0 from source (requested, source-only formula, no bottles)
install cask claude/6.6395.0,d71a20056be3b25708751e98bef60759ea1f441b
link app /Applications/Claude.app
";
        let items: Vec<(String, Option<String>, PlannedAction)> = install_plan(output)
            .into_iter()
            .map(|item| (item.name, item.version, item.action))
            .collect();
        let item = |name: &str, version: &str, action| (name.into(), Some(version.into()), action);
        assert_eq!(
            items,
            [
                item("brew:ca-certificates", "2026-11-05", PlannedAction::InstallDependency),
                item("brew:openssl@4", "4.1.0", PlannedAction::InstallDependency),
                item("brew:wget", "1.25.0_2", PlannedAction::Install),
                item("brew:tg", "0.10.0", PlannedAction::Install),
                item("brew-cask:claude", "6.6395.0", PlannedAction::Install),
            ]
        );
        assert!(install_plan("mise brew: all formulae already poured\n").is_empty());
    }

    #[test]
    fn removals_read_the_remove_lines() {
        let output = "mise WARN something\nremove brew:brightness@1.2\nremove brew:postgresql@17@17.6\nmise brew-cask: nothing to prune\n";
        assert_eq!(
            removals(output),
            [
                ("brew:brightness".to_string(), Some("1.2".to_string())),
                ("brew:postgresql@17".to_string(), Some("17.6".to_string())),
            ]
        );
        assert!(removals("mise brew-cask: nothing to prune").is_empty());
    }

    #[test]
    fn the_upgrade_plan_keeps_requested_packages_and_skips() {
        let output = "\
pour dolt/2.7.4 (dependency)
pour imagemagick/7.1.2-36 (requested)
build tg/0.10.0 from source (requested, source-only formula, no bottles)
mise brew-cask:1password: skipped: installed app is running and updates itself
mise brew-cask:figma: already up to date
install cask claude/6.6395.0,d71a20056be3b25708751e98bef60759ea1f441b
link app /Applications/Claude.app
mas upgrade 1365531024 1569813296
";
        let plan = upgrade_plan(output);
        let upgrades: Vec<(&str, &str, &str)> = plan
            .upgrades
            .iter()
            .map(|upgrade| (upgrade.manager, upgrade.name.as_str(), upgrade.version.as_str()))
            .collect();
        assert_eq!(
            upgrades,
            [
                ("brew", "imagemagick", "7.1.2-36"),
                ("brew", "tg", "0.10.0"),
                ("brew-cask", "claude", "6.6395.0"),
            ]
        );
        assert_eq!(
            plan.skipped,
            [("brew-cask:1password".into(), "installed app is running and updates itself".into())]
        );
        assert!(plan.unversioned.is_empty());
    }

    #[test]
    fn the_upgrade_plan_reads_the_packages_mise_passes_to_apt_and_flatpak() {
        // mise 2026.12.10 on Ubuntu 24.04, run as a user, with one declared apt package missing.
        let output = "\
sudo env DEBIAN_FRONTEND=noninteractive apt-get update
sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y --only-upgrade -- git=1:2.43.0-1ubuntu7.5 tree:arm64=2.1.1~rc1+x curl
mise WARN  apt: 1 package(s) not installed — run `mise bootstrap packages apply` first
flatpak update --user --noninteractive com.github.tchx84.Flatseal org.gnome.Builder
flatpak update --system --noninteractive com.github.tchx84.Flatseal
";
        let upgrade = |manager, packages: &[&str]| ManagerUpgrade {
            manager,
            packages: packages.iter().map(|package| (*package).to_string()).collect(),
        };
        assert_eq!(
            upgrade_plan(output).unversioned,
            [
                upgrade(
                    Manager::Apt,
                    &["git=1:2.43.0-1ubuntu7.5", "tree:arm64=2.1.1~rc1+x", "curl"]
                ),
                upgrade(Manager::FlatpakUser, &["com.github.tchx84.Flatseal", "org.gnome.Builder"]),
                upgrade(Manager::Flatpak, &["com.github.tchx84.Flatseal"]),
            ]
        );
        // Run as root, mise runs apt-get itself.
        let root = "apt-get update\napt-get install -y --only-upgrade -- curl\n";
        assert_eq!(upgrade_plan(root).unversioned, [upgrade(Manager::Apt, &["curl"])]);
    }
}
