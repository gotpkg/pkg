//! `pkg server publish` building from Xcode: `pkg-server.toml` and its overrides, the build number,
//! the tools it runs and with what, and the dry run's side effects, against the fake server and
//! the fake Apple tools.

use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use crate::server_fixture::{BOXIE, CURRENT_BUILD, TEAM, build_settings, now};
use crate::support::{Fixture, Outcome, assert_matches_output_schema};

/// The calls the fake tools logged that start with `prefix`.
fn calls(fixture: &Fixture, prefix: &str) -> Vec<String> {
    fixture.tool_calls().into_iter().filter(|call| call.starts_with(prefix)).collect()
}

/// The build number pkg passed to `xcodebuild archive`.
fn archived_build(fixture: &Fixture) -> u64 {
    let archive = calls(fixture, "xcodebuild archive").pop().expect("an archive");
    let build = archive.split(' ').find_map(|word| word.strip_prefix("CURRENT_PROJECT_VERSION="));
    build.expect("a build number").parse().expect("a number")
}

/// Every file under the fixture's root but the fake tools' logs, to prove a run wrote nothing.
fn files(fixture: &Fixture) -> BTreeMap<PathBuf, Vec<u8>> {
    fn walk(directory: &Path, skip: &Path, files: &mut BTreeMap<PathBuf, Vec<u8>>) {
        for entry in std::fs::read_dir(directory).expect("a directory") {
            let path = entry.expect("an entry").path();
            if path == skip {
                continue;
            }
            let metadata = std::fs::symlink_metadata(&path).expect("metadata");
            if metadata.is_dir() {
                files.insert(path.clone(), Vec::new());
                walk(&path, skip, files);
            } else if metadata.is_file() {
                files.insert(path.clone(), std::fs::read(&path).expect("a file"));
            }
        }
    }
    let mut found = BTreeMap::new();
    walk(&fixture.path(""), &fixture.path("tools"), &mut found);
    found
}

fn sha256(path: &Path) -> String {
    let digest = Sha256::digest(std::fs::read(path).expect("the IPA"));
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn run_in(fixture: &Fixture, directory: &Path, args: &[&str]) -> Outcome {
    fixture.finish(fixture.command(args, &[]).current_dir(directory))
}

#[test]
fn publish_builds_with_xcode_and_publishes_the_build_as_current() {
    let fixture = Fixture::seeded();
    let before = now();
    let outcome = fixture.json(&["server", "publish", "--notes", "Boxes can be shared."]);
    let receipt = outcome.success();
    assert_matches_output_schema(&["server", "publish"], &receipt);
    fixture.assert_keeps_secrets(&outcome);
    let build = archived_build(&fixture);
    assert!((before..=now()).contains(&build), "the build number is the time: {build}");
    assert_eq!(receipt["status"], "completed");
    assert_eq!(receipt["source"], "xcode");
    assert_eq!(receipt["buildNumber"], "automatic");
    assert_eq!(receipt["release"]["build"], build.to_string());
    assert_eq!(receipt["release"]["version"], "1.2");
    assert_eq!(receipt["newestPublished"]["build"], CURRENT_BUILD);
    assert_eq!(receipt["outcome"], "published");
    assert_eq!(receipt["current"]["selected"], true);
    assert_eq!(receipt["notifications"], serde_json::json!({ "state": "queued", "recipients": 2 }));
    assert_eq!(receipt["appleVerification"]["ran"], true);
    assert_eq!(receipt["provisioningUpdates"], false);
    let ipa = PathBuf::from(receipt["ipa"].as_str().unwrap());
    let builds = fixture.path(&format!("cache/pkg/server/builds/Boxie-{build}"));
    assert_eq!(ipa, builds.join("export/Boxie.ipa"));
    assert_eq!(receipt["artifact"]["sha256"], sha256(&ipa));

    let root = fixture.path("").canonicalize().unwrap();
    let workspace = root.join("Boxie.xcworkspace").display().to_string();
    let selection = format!(
        "-workspace {workspace} -scheme Boxie -configuration Release -destination generic/platform=iOS"
    );
    let archive = builds.join("Boxie.xcarchive").display().to_string();
    assert_eq!(
        calls(&fixture, "xcodebuild"),
        [
            format!("xcodebuild -showBuildSettings -json {selection}"),
            format!(
                "xcodebuild archive -quiet {selection} -archivePath {archive} DEVELOPMENT_TEAM={TEAM} CURRENT_PROJECT_VERSION={build}"
            ),
            format!(
                "xcodebuild -exportArchive -quiet -archivePath {archive} -exportPath {} -exportOptionsPlist {}",
                builds.join("export").display(),
                builds.join("ExportOptions.plist").display()
            ),
        ]
    );
    assert_eq!(calls(&fixture, "codesign").len(), 1);
    assert!(calls(&fixture, "codesign")[0].starts_with("codesign --verify --deep --strict "));
    assert!(calls(&fixture, "security")[0].starts_with("security cms -D -i "));
    let options = plist::Value::from_file(fixture.path("tools/ExportOptions.plist")).unwrap();
    let options = options.as_dictionary().unwrap();
    assert_eq!(options.get("method").and_then(plist::Value::as_string), Some("debugging"));
    assert_eq!(options.get("teamID").and_then(plist::Value::as_string), Some(TEAM));
    assert!(options.get("iCloudContainerEnvironment").is_none());

    let state = fixture.server().state();
    let boxie = state.apps.iter().find(|app| app.bundle_id == BOXIE).unwrap();
    let published = boxie.artifacts.last().unwrap();
    assert_eq!(boxie.current.as_ref(), Some(&published.id));
    assert_eq!(published.build, build.to_string());
    assert_eq!(published.notes, "Boxes can be shared.");
    assert_eq!(state.notifications, [(published.id.clone(), 2)]);
    let artwork = state.uploads[0].artwork.clone().expect("the app icon as the artwork");
    assert!(artwork.starts_with(b"\x89PNG\r\n\x1a\n"));
    assert!(!artwork.windows(4).any(|chunk| chunk == b"CgBI"), "Xcode's PNG was not converted");
    let sent = serde_json::json!({ "width": 2, "height": 2, "size": artwork.len() });
    assert_eq!(receipt["artwork"], sent);
}

#[test]
fn the_receipt_reads_as_text() {
    let fixture = Fixture::seeded();
    fixture.server().state().subscribers = 0;
    let outcome = fixture.run(&["server", "publish"]);
    let build = archived_build(&fixture);
    let text = outcome.text();
    let origin = fixture.server().origin();
    assert!(
        text.starts_with(&format!(
            "Published Boxie 1.2 ({build}) to {origin} as the current build.\n"
        )),
        "{text}"
    );
    for row in [
        format!("build number   {build}, automatic; newest published 1.2 ({CURRENT_BUILD})"),
        "notifications  none queued".to_string(),
        "verification   codesign and security accepted the signature and profile".to_string(),
    ] {
        assert!(text.contains(&row), "{row}\n{text}");
    }
    assert!(outcome.stderr.contains(&format!("Archiving Boxie as build {build} with xcodebuild")));
    assert!(outcome.stderr.contains("Uploading part 1 of"), "{}", outcome.stderr);
    fixture.assert_keeps_secrets(&outcome);
}

#[test]
fn the_automatic_build_number_stays_ahead_of_a_newest_build_later_than_the_clock() {
    let fixture = Fixture::seeded();
    {
        let mut state = fixture.server().state();
        let boxie = state.apps.iter().find(|app| app.bundle_id == BOXIE).unwrap().id.clone();
        state.add_release(&boxie, "1.2", "4000000000");
    }
    let dry = fixture.json(&["server", "publish", "--dry-run"]).success();
    assert_eq!(dry["release"]["build"], "4000000001");
    let receipt = fixture.json(&["server", "publish"]).success();
    assert_eq!(archived_build(&fixture), 4_000_000_001);
    assert_eq!(receipt["release"]["build"], "4000000001");
}

/// A project whose workspace a preparation step generates.
const PREPARED_PROJECT: &str = r#"workspace = "Boxie.xcworkspace"
scheme = "Boxie"
team = "ABCDE12345"
prepare = ["tuist", "generate", "--no-open"]
"#;

#[test]
fn publish_dry_run_runs_no_preparation_builds_nothing_and_writes_nothing() {
    let fixture = Fixture::seeded();
    std::fs::write(fixture.path("pkg-server.toml"), PREPARED_PROJECT).unwrap();
    std::fs::create_dir(fixture.path("Boxie.xcworkspace")).unwrap();
    let before = files(&fixture);
    let start = now();
    let outcome = fixture.json(&["server", "publish", "--dry-run", "--allow-provisioning-updates"]);
    let receipt = outcome.success();
    assert_matches_output_schema(&["server", "publish"], &receipt);
    assert_eq!(receipt["status"], "dry-run");
    let build: u64 = receipt["release"]["build"].as_str().unwrap().parse().unwrap();
    assert!((start..=now()).contains(&build), "{receipt}");
    assert!(receipt["artifact"].is_null() && receipt["ipa"].is_null());
    assert_eq!(receipt["unknown"], serde_json::json!(["sha256", "size", "artwork"]));
    assert!(receipt["artwork"].is_null());
    assert_eq!(receipt["provisioningUpdates"], true);
    assert_eq!(
        receipt["current"]["expected"],
        fixture.server().state().apps[0].current.clone().unwrap()
    );

    let text = fixture.run(&["server", "publish", "--dry-run", "--allow-provisioning-updates"]);
    let text = text.text();
    assert!(text.contains("not built yet, so its digest, size and artwork are unknown"), "{text}");
    assert!(text.contains("Xcode may create or update provisioning profiles"), "{text}");
    assert!(text.ends_with("Dry run: nothing was built, uploaded, or published.\n"), "{text}");

    assert_eq!(files(&fixture), before, "the dry run wrote a file");
    let tools = fixture.tool_calls();
    assert!(
        tools.iter().all(|call| call.starts_with("xcodebuild -showBuildSettings")),
        "{tools:?}"
    );
    let requests = fixture.server().requests();
    assert!(
        requests.iter().all(|request| request.is("POST", "/api/publishing/preflight")),
        "{requests:?}"
    );
    assert!(fixture.server().state().notifications.is_empty());
}

#[test]
fn a_dry_run_before_prepare_has_generated_the_workspace_says_what_it_cannot_know() {
    let fixture = Fixture::seeded();
    std::fs::write(fixture.path("pkg-server.toml"), PREPARED_PROJECT).unwrap();
    let receipt = fixture.json(&["server", "publish", "--dry-run"]).success();
    assert_eq!(
        receipt["unknown"],
        serde_json::json!(["app", "version", "sha256", "size", "artwork", "build"])
    );
    assert_eq!(receipt["app"]["teamId"], TEAM);
    assert!(fixture.tool_calls().is_empty(), "{:?}", fixture.tool_calls());
    assert!(fixture.server().requests().is_empty());
}

#[test]
fn a_build_number_that_is_not_newer_is_refused_before_building() {
    let fixture = Fixture::seeded();
    let outcome = fixture.json(&["server", "publish", "--build-number", "5"]);
    let error = outcome.assert_failed(3, "PRECONDITION_FAILED");
    assert!(error["details"]["reason"].as_str().unwrap().ends_with("not-newer"), "{error}");
    assert!(error["suggestions"].to_string().contains("--build-number"), "{error}");
    assert!(calls(&fixture, "xcodebuild archive").is_empty());
    assert!(fixture.server().requests_to("POST", "/api/uploads").is_empty());

    let receipt = fixture.json(&["server", "publish", "--build-number", "1700000001"]).success();
    assert_eq!(receipt["buildNumber"], "explicit");
    assert_eq!(archived_build(&fixture), 1_700_000_001);
}

#[test]
fn an_archive_that_ignores_the_build_number_stops_before_uploading() {
    let fixture = Fixture::seeded();
    std::fs::write(fixture.path("tools/archived-build"), "1").unwrap();
    let error = fixture.json(&["server", "publish"]).assert_failed(3, "PRECONDITION_FAILED");
    assert_eq!(error["details"]["reason"], "build-number-ignored", "{error}");
    assert!(error["message"].as_str().unwrap().contains("CFBundleVersion is 1"), "{error}");
    assert!(error["suggestions"].to_string().contains("CURRENT_PROJECT_VERSION"), "{error}");
    assert!(calls(&fixture, "xcodebuild -exportArchive").is_empty());
    assert!(fixture.server().requests_to("POST", "/api/uploads").is_empty());
}

#[test]
fn only_allow_provisioning_updates_lets_xcode_change_profiles() {
    let fixture = Fixture::seeded();
    fixture.json(&["server", "publish"]).success();
    assert!(fixture.tool_calls().iter().all(|call| !call.contains("-allowProvisioningUpdates")));

    let fixture = Fixture::seeded();
    let receipt = fixture.json(&["server", "publish", "--allow-provisioning-updates"]).success();
    assert_eq!(receipt["provisioningUpdates"], true);
    let archive = calls(&fixture, "xcodebuild archive").pop().unwrap();
    let export = calls(&fixture, "xcodebuild -exportArchive").pop().unwrap();
    assert!(archive.contains(" -allowProvisioningUpdates "), "{archive}");
    assert!(export.ends_with(" -allowProvisioningUpdates"), "{export}");
    assert!(
        calls(&fixture, "xcodebuild -showBuildSettings")[0].find("-allowProvisioning").is_none()
    );
}

/// Entitlements naming an iCloud container, as the target signs with them.
fn icloud_project(fixture: &Fixture) {
    let mut entitlements = plist::Dictionary::new();
    entitlements.insert(
        "com.apple.developer.icloud-container-identifiers".into(),
        plist::Value::Array(vec![plist::Value::String("iCloud.com.example.boxie".into())]),
    );
    let path = fixture.path("Boxie.entitlements");
    plist::Value::Dictionary(entitlements).to_file_xml(&path).unwrap();
    std::fs::write(fixture.path("tools/build-settings.json"), build_settings(Some(&path))).unwrap();
    fixture.change_app(|app| *app = app.clone().icloud(Some("Development")));
}

#[test]
fn an_icloud_app_needs_its_icloud_environment_and_exports_with_it() {
    let fixture = Fixture::seeded();
    icloud_project(&fixture);
    let error = fixture.json(&["server", "publish"]).assert_failed(3, "PRECONDITION_FAILED");
    assert_eq!(error["details"]["reason"], "icloud-environment-missing", "{error}");
    assert!(error["suggestions"].to_string().contains("icloud-environment"), "{error}");
    assert!(calls(&fixture, "xcodebuild archive").is_empty());

    let receipt = fixture
        .json(&[
            "server",
            "publish",
            "--icloud-environment",
            "Development",
            "--allow-compatibility-changes",
            "--notes",
            "Boxes now sync with iCloud.",
        ])
        .success();
    assert_eq!(receipt["outcome"], "published");
    let kinds: Vec<&str> = receipt["compatibilityChanges"]
        .as_array()
        .unwrap()
        .iter()
        .map(|change| change["kind"].as_str().unwrap())
        .collect();
    assert_eq!(kinds, ["icloud-containers", "icloud-environment"]);
    let options = plist::Value::from_file(fixture.path("tools/ExportOptions.plist")).unwrap();
    let environment =
        options.as_dictionary().and_then(|options| options.get("iCloudContainerEnvironment"));
    assert_eq!(environment.and_then(plist::Value::as_string), Some("Development"));
}

#[test]
fn a_failing_tool_is_build_failed_and_leaves_the_server_unchanged() {
    for tool in ["archive", "-exportArchive", "codesign"] {
        let fixture = Fixture::seeded();
        fixture.fail_tool(tool);
        let outcome = fixture.json(&["server", "publish"]);
        let error = outcome.assert_failed(6, "BUILD_FAILED");
        assert!(
            outcome.stderr.contains(": failed")
                || outcome.stderr.contains(&format!("{tool} failed")),
            "{}",
            outcome.stderr
        );
        assert!(error["details"]["command"].is_string(), "{error}");
        assert!(fixture.server().requests_to("POST", "/api/uploads").is_empty(), "{tool}");
    }
}

#[test]
fn a_macro_xcode_has_not_enabled_is_named_with_how_to_trust_it() {
    let fixture = Fixture::seeded();
    let refusal = "error: Macro \"StateMachineMacros\" from package \"StateMachine\" must be \
                   enabled before it can be used";
    std::fs::write(
        fixture.path("tools/fail-archive"),
        format!("{refusal}\n** ARCHIVE FAILED **\n"),
    )
    .unwrap();
    let cause = "failed: Xcode has not enabled the macro StateMachineMacros from package \
                 StateMachine on this Mac";
    let hint = "Open the project in Xcode on this Mac, build it once, and choose Trust & Enable \
                for each macro; then run the same command again";

    let outcome = fixture.json(&["server", "publish"]);
    let error = outcome.assert_failed(6, "BUILD_FAILED");
    assert!(error["message"].as_str().unwrap().ends_with(cause), "{error}");
    assert_eq!(error["suggestions"], serde_json::json!([hint]), "{error}");
    assert!(outcome.stderr.contains(refusal), "Xcode's own output reaches stderr");

    let outcome = fixture.run(&["server", "publish"]);
    assert_eq!(outcome.status, 6, "{}", outcome.stderr);
    assert!(outcome.stderr.contains(&format!("{cause}\nhint: {hint}\n")), "{}", outcome.stderr);
    assert!(calls(&fixture, "xcodebuild -exportArchive").is_empty());
    assert!(fixture.server().requests_to("POST", "/api/uploads").is_empty());
}

#[test]
fn without_xcodebuild_building_is_a_precondition_and_ipa_remains_available() {
    let fixture = Fixture::seeded();
    let path = Some(OsStr::new("/nowhere"));
    let error = fixture
        .run_with(&["server", "publish", "--output", "json"], &[("PATH", path)])
        .assert_failed(3, "PRECONDITION_FAILED");
    assert!(error["suggestions"].to_string().contains("--ipa"), "{error}");
}

#[test]
fn the_project_file_and_options_must_say_exactly_what_to_build() {
    let fixture = Fixture::seeded();
    std::fs::write(
        fixture.path("pkg-server.toml"),
        "workspace = \"Boxie.xcworkspace\"\nschemes = \"Boxie\"\n",
    )
    .unwrap();
    let error = fixture.json(&["server", "publish"]).assert_failed(2, "INVALID_ARGUMENT");
    assert!(error["message"].as_str().unwrap().contains("unknown key `schemes`"), "{error}");
    let error = fixture
        .json(&[
            "server",
            "publish",
            "--ipa",
            "Boxie.ipa",
            "--scheme",
            "Boxie",
            "--build-number",
            "9",
            "--allow-provisioning-updates",
        ])
        .assert_failed(2, "INVALID_ARGUMENT");
    assert_eq!(
        error["details"]["conflicts"],
        serde_json::json!(["--scheme", "--build-number", "--allow-provisioning-updates"])
    );
    assert!(fixture.tool_calls().is_empty() && fixture.server().requests().is_empty());
}

/// pkg's own publishing configuration, which leaves the team to whoever publishes it.
const PKG_PROJECT: &str = include_str!("../../../../apps/apple/pkg-server.toml");

#[test]
fn a_project_file_without_a_team_takes_it_from_the_command_line() {
    let fixture = Fixture::seeded();
    fixture.server().state().pkg_app = Some((TEAM.into(), BOXIE.into()));
    let project = fixture.path("apple");
    std::fs::create_dir(&project).unwrap();
    std::fs::write(project.join("pkg-server.toml"), PKG_PROJECT).unwrap();

    let outcome = run_in(&fixture, &project, &["server", "publish", "--output", "json"]);
    let error = outcome.assert_failed(2, "INVALID_ARGUMENT");
    assert!(error["message"].as_str().unwrap().contains("--team"), "{error}");
    assert!(fixture.tool_calls().is_empty());

    let outcome =
        run_in(&fixture, &project, &["server", "publish", "--team", TEAM, "--output", "json"]);
    let receipt = outcome.success();
    assert_eq!(receipt["outcome"], "published");
    let tools = fixture.tool_calls();
    assert_eq!(tools[0], "tuist generate --no-open");
    let pkg_scheme = crate::fake_server::presence_scheme(BOXIE);
    assert_eq!(
        receipt["presenceSchemes"],
        serde_json::json!({ "included": [pkg_scheme], "omitted": [] }),
        "pkg's own configuration declares the server's presence schemes"
    );
    assert!(
        fixture.tool_env().contains(&format!("PKG_PRESENCE_SCHEMES={pkg_scheme}\n")),
        "prepare received pkg's own scheme"
    );
    let archive = calls(&fixture, "xcodebuild archive").pop().unwrap();
    let project = project.canonicalize().unwrap();
    assert!(
        archive.contains(&format!("-workspace {}/Pkg.xcworkspace -scheme Pkg ", project.display())),
        "{archive}"
    );
    assert!(archive.contains(&format!("DEVELOPMENT_TEAM={TEAM} ")), "{archive}");
    let state = fixture.server().state();
    let app = state.apps.iter().find(|app| app.bundle_id == BOXIE).unwrap();
    assert_eq!(app.description.as_deref(), Some("pkg server client"));
}

#[test]
fn a_current_build_that_changes_while_xcode_builds_is_a_conflict() {
    let fixture = Fixture::seeded();
    let seen = fixture.server().state().apps[0].current.clone().unwrap();
    fixture.server().state().faults.release_after_preflight =
        Some(("1.2".into(), "1700000500".into()));
    let error = fixture.json(&["server", "publish"]).assert_failed(3, "CONFLICT");
    let current = fixture.server().state().apps[0].current.clone().unwrap();
    assert_ne!(current, seen);
    assert_eq!(error["details"]["currentArtifact"], current.as_str(), "{error}");
    let publication = fixture.server().requests_to("POST", "/api/uploads/").pop().unwrap().json();
    assert_eq!(
        publication["expectedCurrentArtifactId"],
        seen.as_str(),
        "the one seen before building"
    );
    assert!(fixture.server().state().notifications.is_empty());
}

#[test]
fn group_for_an_app_the_server_has_is_refused_before_building() {
    let fixture = Fixture::seeded();
    let error = fixture
        .json(&["server", "publish", "--group", "Family"])
        .assert_failed(3, "PRECONDITION_FAILED");
    assert_eq!(error["details"]["reason"], "publication.existing-app-groups", "{error}");
    assert!(error["suggestions"].to_string().contains("pkg server apps access com.example.boxie"));
    assert!(calls(&fixture, "xcodebuild archive").is_empty());
    assert!(fixture.server().requests_to("POST", "/api/uploads").is_empty());
    let text = fixture.run(&["server", "publish", "--group", "Family"]);
    assert_eq!(text.status, 3);
    assert!(text.stderr.contains("hint: "), "{}", text.stderr);
}

#[test]
fn all_members_combined_with_a_custom_group_is_refused_before_building() {
    let fixture = Fixture::seeded();
    for dry_run in [&["--dry-run"][..], &[]] {
        let args =
            [&["server", "publish", "--group", "Family", "--group", "All members"][..], dry_run]
                .concat();
        let error = fixture.json(&args).assert_failed(2, "INVALID_ARGUMENT");
        assert_eq!(error["details"]["reason"], "app.all-members-combined", "{error}");
    }
    assert!(calls(&fixture, "xcodebuild archive").is_empty());
    assert!(fixture.server().requests_to("POST", "/api/publishing/preflight").is_empty());
}
