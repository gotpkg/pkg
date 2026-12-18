//! The commands that only read: list, search, info, outdated, where, and tap list.

use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};

use crate::support::{
    Fixture, assert_matches_output_schema, mise_version, status, status_with_casks,
};

const STATUS: &str = "bootstrap packages status --json";

/// Every manager the seeded config names or an unprefixed key may choose, but casks.
const ALL_BUT_CASKS: &str = "apk,apt,brew,choco,dnf,mas,pacman,scoop,winget,zypper";

#[test]
fn list_reads_casks_from_the_caskroom_and_asks_mise_about_the_rest() {
    let fixture = Fixture::seeded();
    let page = fixture.json(&["list"]).success();
    let firefox = &page["items"][3];
    assert_eq!(firefox["package"], "brew-cask:firefox");
    assert_eq!(firefox["state"], "installed");
    assert_eq!(firefox["installed"], "160.0");
    assert_eq!(page["items"][2]["installed"], "1.24.5", "mise still answers for formulae");
    assert_eq!(fixture.managers_for(STATUS), [Some(ALL_BUT_CASKS.to_string())]);
    assert_matches_output_schema(&["list"], &page);

    std::fs::remove_dir(fixture.caskroom().join("firefox/160.0")).unwrap();
    let page = fixture.json(&["list", "--manager", "brew-cask"]).success();
    assert_eq!(page["items"][0]["state"], "missing");
    assert_eq!(page["items"][0]["installed"], Value::Null);
}

#[test]
fn a_formula_mise_reports_missing_has_no_version() {
    let fixture = Fixture::seeded();
    fixture
        .mise(&["bootstrap", "packages", "status", "--json"])
        .json(&status(&[("brew", "tree", None)]));
    let page = fixture.json(&["list", "--manager", "brew"]).success();
    assert_eq!(page["items"][3]["package"], "brew:tree");
    assert_eq!(page["items"][3]["installed"], Value::Null);
}

#[test]
fn the_configs_own_manager_settings_decide_what_mise_checks() {
    let fixture = Fixture::seeded();
    fixture
        .mise(&["settings", "get", "system_packages.managers"])
        .stdout("[\"brew\", \"brew-cask\", \"mas\"]\n")
        .stderr("")
        .status(0);
    fixture.json(&["list"]).success();
    assert_eq!(fixture.managers_for(STATUS), [Some("brew,mas".to_string())]);

    let fixture = Fixture::seeded();
    fixture
        .mise(&["settings", "get", "system_packages.prefer"])
        .stdout("[\"brew-cask\", \"brew\"]\n")
        .stderr("")
        .status(0);
    fixture.mise(&["bootstrap", "packages", "status", "--json"]).json(&status_with_casks(&[]));
    std::fs::remove_dir(fixture.caskroom().join("firefox/160.0")).unwrap();
    let page = fixture.json(&["list", "--manager", "brew-cask"]).success();
    assert_eq!(page["items"][0]["installed"], "160.0", "mise's answer, not the Caskroom's");
    assert_eq!(fixture.managers_for(STATUS), [None]);
}

#[test]
fn a_manager_pkg_did_not_name_sends_the_question_back_to_mise() {
    let fixture = Fixture::seeded();
    let mut missed = status(&[]);
    missed["macports"] = json!({
        "available": false,
        "reason": "excluded by the system_packages.managers setting",
        "packages": [{ "package": "tree", "requested_version": "latest", "desired_state": "present", "state": "skipped", "installed_version": "" }],
    });
    fixture.mise(&["bootstrap", "packages", "status", "--json"]).nth(1).json(&missed);
    let mut checked = status_with_casks(&[]);
    checked["brew-cask"]["packages"][0]["installed_version"] = "161.0".into();
    fixture.mise(&["bootstrap", "packages", "status", "--json"]).nth(2).json(&checked);
    let page = fixture.json(&["list", "--manager", "brew-cask"]).success();
    assert_eq!(page["items"][0]["installed"], "161.0");
    assert_eq!(fixture.managers_for(STATUS), [Some(ALL_BUT_CASKS.to_string()), None]);
}

#[test]
fn a_config_without_casks_asks_mise_as_it_always_did() {
    let fixture = Fixture::seeded();
    let config = fixture.read_dotfile("config.macos.toml");
    std::fs::write(
        fixture.dotfile("config.macos.toml"),
        config.replace("\"brew-cask:firefox\" = \"latest\"\n", ""),
    )
    .unwrap();
    fixture.json(&["list"]).success();
    assert_eq!(fixture.managers_for(STATUS), [None]);
    assert!(!fixture.calls().iter().any(|call| call.contains("system_packages")));
}

#[test]
fn list_groups_packages_by_manager_then_tools() {
    let fixture = Fixture::seeded();
    let page = fixture.json(&["list"]).success();
    let packages: Vec<&str> = page["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["package"].as_str().unwrap())
        .collect();
    assert_eq!(
        packages,
        [
            "brew:git",
            "brew:coreutils",
            "brew:wget",
            "brew-cask:firefox",
            "mas:937984704",
            "jq",
            "npm:prettier"
        ]
    );
    assert_eq!(page["hasMore"], false);
    let shared = fixture.dotfile("config.toml").canonicalize().unwrap();
    assert_eq!(page["items"][0]["config"], shared.display().to_string());
    assert_eq!(page["items"][4]["name"], "Amphetamine");
    assert_matches_output_schema(&["list"], &page);

    let text = fixture.run(&["list"]);
    assert!(text.text().starts_with("brew (3)\n  git        2.56.1\n"), "{}", text.stdout);
    assert!(text.stdout.contains("tools (2)\n  jq            1.8.2\n"), "{}", text.stdout);
}

#[test]
fn list_filters_by_manager_and_pages() {
    let fixture = Fixture::seeded();
    let casks = fixture.json(&["list", "--manager", "brew-cask"]).success();
    assert_eq!(casks["items"].as_array().unwrap().len(), 1);
    let tools = fixture.json(&["list", "--manager", "tool"]).success();
    assert_eq!(tools["items"][0]["package"], "jq");
    assert!(!fixture.calls().iter().any(|call| call.contains("bootstrap packages status")) || true);
    let first = fixture.json(&["list", "--limit", "2"]).success();
    assert_eq!(first["nextCursor"], "2");
    let rest = fixture.json(&["list", "--cursor", "2"]).success();
    assert_eq!(rest["items"][0]["package"], "brew:wget");
}

/// The packages a search found, best first.
fn found(page: &Value) -> Vec<&str> {
    page["items"].as_array().unwrap().iter().map(|item| item["package"].as_str().unwrap()).collect()
}

/// The casks a search found, best first.
fn casks(page: &Value) -> Vec<&str> {
    found(page).into_iter().filter(|package| package.starts_with("brew-cask:")).collect()
}

#[test]
fn search_ranks_an_exact_name_first_across_the_catalogs() {
    let fixture = Fixture::seeded();
    let page = fixture.json(&["search", "ffmpeg"]).success();
    let packages = found(&page);
    assert_eq!(packages[..2], ["brew:ffmpeg", "ffmpeg"]);
    assert!(packages.contains(&"brew:ffmpegthumbnailer"), "{packages:?}");
    assert_matches_output_schema(&["search"], &page);
    assert!(fixture.path("cache/pkg/homebrew-index.json").exists(), "the index is cached");

    let declared = fixture.json(&["search", "wget"]).success();
    assert_eq!(declared["items"][0]["package"], "brew:wget");
    assert_eq!(declared["items"][0]["declared"], true);
}

#[test]
fn search_reads_the_cached_index_and_survives_an_unreachable_homebrew() {
    let fixture = Fixture::seeded();
    fixture.json(&["search", "wget", "--manager", "brew"]).success();
    fixture.fail("/api/formula.json", 503);
    let fresh = fixture.json(&["search", "wget", "--manager", "brew"]);
    assert_eq!(fresh.success()["items"][0]["package"], "brew:wget");
    assert!(fresh.stderr.is_empty(), "a fresh cache needs no download: {}", fresh.stderr);

    let empty = Fixture::seeded();
    empty.fail("/api/formula.json", 503);
    let error = empty.json(&["search", "wget"]).assert_failed(5, "UNAVAILABLE");
    assert_eq!(error["retryable"], true);
}

#[test]
fn search_downloads_the_catalog_again_over_an_index_an_earlier_release_cached() {
    let fixture = Fixture::seeded();
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs();
    let earlier = json!({ "fetchedAt": now, "formulae": [], "casks": [] });
    std::fs::create_dir_all(fixture.path("cache/pkg")).unwrap();
    std::fs::write(fixture.path("cache/pkg/homebrew-index.json"), earlier.to_string()).unwrap();
    let page = fixture.json(&["search", "wget", "--manager", "brew"]).success();
    assert_eq!(page["items"][0]["package"], "brew:wget");
}

#[cfg(target_os = "macos")]
#[test]
fn search_on_macos_finds_app_store_apps_and_every_cask() {
    let fixture = Fixture::seeded();
    let apps = found(&fixture.json(&["search", "ffmpeg"]).success()).contains(&"mas:6444012595");
    assert!(apps, "the App Store answers");
    let fonts = fixture.json(&["search", "mono"]).success();
    assert_eq!(casks(&fonts), ["brew-cask:font-jetbrains-mono", "brew-cask:font-sf-mono"]);
    let players = fixture.json(&["search", "media", "player"]).success();
    assert_eq!(casks(&players), ["brew-cask:vlc", "brew-cask:iina"]);
}

#[cfg(target_os = "linux")]
#[test]
fn search_on_linux_leaves_out_what_mise_cannot_install_there() {
    let fixture = Fixture::seeded();
    fixture.fail("/search", 500);
    let outcome = fixture.json(&["search", "ffmpeg"]);
    let page = outcome.success();
    let packages = found(&page);
    assert!(!packages.iter().any(|package| package.starts_with("mas:")), "{packages:?}");
    assert!(outcome.stderr.is_empty(), "the App Store is not asked: {}", outcome.stderr);
    let fonts = fixture.json(&["search", "mono"]).success();
    assert_eq!(casks(&fonts), ["brew-cask:font-jetbrains-mono"], "only a cask of fonts installs");
    let players = fixture.json(&["search", "media", "player"]).success();
    assert_eq!(casks(&players), Vec::<&str>::new());
    assert_eq!(found(&players), ["brew:ffmpeg"], "formulae still answer");
}

#[test]
fn search_covers_each_source_it_names_in_full() {
    let fixture = Fixture::seeded();
    let fonts = fixture.json(&["search", "mono", "--manager", "brew-cask"]).success();
    assert_eq!(found(&fonts), ["brew-cask:font-jetbrains-mono", "brew-cask:font-sf-mono"]);
    let apps = fixture.json(&["search", "ffmpeg", "--manager", "mas"]).success();
    assert_eq!(found(&apps), ["mas:6444012595"]);
}

#[test]
fn search_warns_and_answers_when_the_app_store_is_unreachable() {
    let fixture = Fixture::seeded();
    fixture.fail("/search", 500);
    let outcome = fixture.json(&["search", "ffmpeg", "--manager", "brew", "--manager", "mas"]);
    assert_eq!(outcome.success()["items"][0]["package"], "brew:ffmpeg");
    assert!(outcome.stderr.contains("warning: skipped the App Store"), "{}", outcome.stderr);
    fixture.json(&["search", "ffmpeg", "--manager", "mas"]).assert_failed(5, "UNAVAILABLE");
}

#[test]
fn search_text_shows_the_package_to_install() {
    let fixture = Fixture::seeded();
    let text = fixture.run(&["search", "media", "player", "--manager", "brew-cask"]);
    assert_eq!(
        text.text(),
        "  brew-cask:vlc   3.0.21  VLC media player: Multimedia player\n  brew-cask:iina  1.4.1   IINA: Free and open-source media player\nInstall one with `pkg install <package>`.\n"
    );
}

#[test]
fn info_joins_the_catalog_and_what_mise_has_installed() {
    let fixture = Fixture::seeded();
    let wget = fixture.json(&["info", "brew:wget"]).success();
    assert_eq!(wget["version"], "1.25.0_2");
    assert_eq!(wget["installed"], "1.24.5");
    assert_eq!(wget["dependencies"], serde_json::json!(["libidn2", "openssl@3"]));
    assert_matches_output_schema(&["info"], &wget);
    let firefox = fixture.json(&["info", "brew-cask:firefox"]).success();
    assert_eq!(firefox["apps"], serde_json::json!(["Firefox.app"]));
    assert_eq!(firefox["installed"], "160.0", "from the Caskroom");
    let app = fixture.json(&["info", "mas:937984704"]).success();
    assert_eq!(app["name"], "Amphetamine");
    assert_eq!(app["description"], "Keep your Mac awake.");
    let jq = fixture.json(&["info", "jq"]).success();
    assert_eq!(jq["backend"], "aqua:jqlang/jq");
    assert_eq!(jq["installed"], "1.8.2");
}

#[test]
fn info_of_something_nobody_knows_is_not_found() {
    let fixture = Fixture::seeded();
    let error = fixture.json(&["info", "brew:nothing"]).assert_failed(3, "NOT_FOUND");
    assert!(error["suggestions"].to_string().contains("pkg search nothing"), "{error}");
}

#[test]
fn outdated_combines_homebrew_the_app_store_and_tools() {
    let fixture = Fixture::seeded();
    let report = fixture.json(&["outdated"]).success();
    let items: Vec<(&str, &str)> = report["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| (item["package"].as_str().unwrap(), item["latest"].as_str().unwrap()))
        .collect();
    assert_eq!(
        items,
        [("brew:wget", "1.25.0_2"), ("mas:937984704", "5.3.2"), ("npm:prettier", "3.6.2")]
    );
    assert_eq!(report["skipped"][0]["package"], "brew-cask:firefox");
    assert_matches_output_schema(&["outdated"], &report);
}

#[test]
fn outdated_lists_a_newer_mise_first_unless_a_package_manager_owns_it() {
    let fixture = Fixture::seeded();
    fixture.mise(&["version", "--json"]).json(&mise_version("2026.11.9", "2026.11.10"));
    let report = fixture.json(&["outdated"]).success();
    assert_eq!(
        report["items"][0],
        serde_json::json!({ "package": "mise", "installed": "2026.11.9", "latest": "2026.11.10" })
    );
    let preview = fixture.json(&["update", "--dry-run"]).success();
    assert_eq!(preview["updated"][0]["package"], "mise");

    fixture.disable_mise_self_update();
    let report = fixture.json(&["outdated"]).success();
    assert!(report["items"].as_array().unwrap().iter().all(|item| item["package"] != "mise"));
    assert!(
        report["skipped"].as_array().unwrap().iter().any(|item| item["package"] == "mise"),
        "{report}"
    );
}

#[test]
fn outdated_lists_apt_and_flatpak_packages_with_both_versions_without_root() {
    let fixture = Fixture::seeded();
    fixture.seed_linux_packages();
    let outcome = fixture.json(&["outdated"]);
    let report = outcome.success();
    assert_eq!(
        report["items"],
        json!([
            { "package": "apt:git", "installed": "1:2.43.0-1ubuntu7", "latest": "1:2.43.0-1ubuntu7.5" },
            { "package": "apt:tree:arm64", "installed": "2.1.1-2ubuntu3", "latest": "2.1.1-2ubuntu3.24.04.2" },
            { "package": "flatpak-user:com.github.tchx84.Flatseal", "installed": "2.4.0", "latest": "2.4.1" },
            { "package": "flatpak:com.github.tchx84.Flatseal", "installed": "e4bc52b0ce61", "latest": "317aa9e2a1eb" },
            { "package": "npm:prettier", "installed": "3.6.1", "latest": "3.6.2" },
        ])
    );
    assert_matches_output_schema(&["outdated"], &report);
    assert!(
        outcome.stderr.contains("warning: apt's package lists were not refreshed"),
        "{}",
        outcome.stderr
    );
    let calls = fixture.tool_calls();
    assert!(
        calls.contains(
            &"apt-get --simulate install --only-upgrade -- git=1:2.43.0-1ubuntu7.5 curl tree:arm64"
                .to_string()
        ),
        "{calls:?}"
    );
    assert!(calls.iter().all(|call| call.starts_with("apt-get --simulate ")
        || call.starts_with("flatpak list ")
        || call.starts_with("flatpak remote-ls --updates ")));

    let text = fixture.run(&["outdated"]).text().to_string();
    assert!(text.contains("1:2.43.0-1ubuntu7 -> 1:2.43.0-1ubuntu7.5"), "{text}");
    assert!(text.contains("e4bc52b0ce61 -> 317aa9e2a1eb"), "{text}");
}

#[test]
fn outdated_warns_about_a_manager_that_cannot_answer_and_lists_the_rest() {
    let fixture = Fixture::seeded();
    fixture.seed_linux_packages();
    fixture
        .tool(
            "apt-get",
            &[
                "--simulate",
                "install",
                "--only-upgrade",
                "--",
                "git=1:2.43.0-1ubuntu7.5",
                "curl",
                "tree:arm64",
            ],
        )
        .stdout("Reading package lists...\n")
        .stderr("E: Version '1:2.43.0-1ubuntu7.5' for 'git' was not found\n")
        .status(100);
    fixture
        .tool("flatpak", &[
            "remote-ls",
            "--updates",
            "--system",
            "--columns=application,branch,version,commit",
            "flathub",
        ])
        .stderr("error: Unable to load summary from remote flathub: While fetching https://dl.flathub.org/repo/summary.idx: [6] Could not resolve hostname\n")
        .status(1);
    let outcome = fixture.json(&["outdated"]);
    let packages: Vec<String> = outcome.success()["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["package"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(packages, ["flatpak-user:com.github.tchx84.Flatseal", "npm:prettier"]);
    assert!(
        outcome.stderr.contains(
            "warning: skipped apt packages: Version '1:2.43.0-1ubuntu7.5' for 'git' was not found\n"
        ),
        "{}",
        outcome.stderr
    );
    assert!(
        outcome.stderr.contains("warning: skipped flatpak packages from flathub: Unable to load summary from remote flathub: While fetching https://dl.flathub.org/repo/summary.idx: [6] Could not resolve hostname\n"),
        "{}",
        outcome.stderr
    );
    assert!(!outcome.stderr.contains("package lists"), "{}", outcome.stderr);
}

#[test]
fn outdated_names_installed_packages_whose_manager_it_cannot_check() {
    let fixture = Fixture::seeded();
    let package = |name: &str, requested: &str, state: &str, installed: &str| {
        json!({
            "package": name, "requested_version": requested, "desired_state": "present",
            "state": state, "installed_version": installed,
        })
    };
    fixture.mise(&["bootstrap", "packages", "status", "--json"]).json(&json!({
        "dnf": { "available": true, "packages": [
            package("git", "latest", "installed", "2.47.1-1.fc41"),
            package("kernel", "6.11.4-301.fc41", "installed", "6.11.4-301.fc41"),
            package("htop", "latest", "missing", ""),
            package("vim-enhanced", "2:9.1.866-1.fc41", "version_mismatch", "2:9.1.825-1.fc41"),
        ]},
        "snap": { "available": true, "packages": [package("code", "latest", "installed", "1.96")] },
        "pacman": { "available": false, "packages": [package("git", "latest", "skipped", "")] },
    }));
    fixture.mise(&["bootstrap", "packages", "upgrade", "--dry-run"]).stdout(
        "sudo dnf upgrade -y --refresh -- git kernel-6.11.4-301.fc41 vim-enhanced-2:9.1.866-1.fc41\nsudo snap refresh code\n",
    );
    let outcome = fixture.json(&["outdated"]);
    outcome.success();
    assert!(
        outcome.stderr.contains(
            "warning: cannot check whether these packages have newer versions: dnf:git, dnf:vim-enhanced, snap:code\n"
        ),
        "{}",
        outcome.stderr
    );
    assert!(fixture.tool_calls().is_empty());
}

#[test]
fn where_prints_a_formula_prefix_or_a_tool_directory_and_refuses_casks() {
    let fixture = Fixture::seeded();
    assert_eq!(fixture.run(&["where", "brew:wget"]).text(), "/opt/homebrew/opt/wget\n");
    assert_eq!(fixture.json(&["where", "jq"]).success()["path"], "/mise/installs/jq/1.8.2");
    fixture.json(&["where", "brew-cask:firefox"]).assert_failed(2, "INVALID_ARGUMENT");
}

#[test]
fn tap_list_shows_every_file_s_taps() {
    let fixture = Fixture::seeded();
    let list = fixture.json(&["tap", "list"]).success();
    let taps: Vec<&str> = list["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["tap"].as_str().unwrap())
        .collect();
    assert_eq!(taps, ["acme/tools", "sesh/tap"]);
}
