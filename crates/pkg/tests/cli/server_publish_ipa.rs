//! `pkg server publish --ipa`: the checks before uploading, the upload and its retries, the
//! publication's compare-and-set, and the automation credential, against the fake server.

use std::ffi::OsStr;
use std::path::PathBuf;

use serde_json::json;

use crate::ipa_fixture::IpaFixture;
use crate::server_fixture::{BOXIE, CURRENT_BUILD, FAMILY, IPA_BUILD, TEAM};
use crate::support::{Fixture, assert_matches_output_schema};

const PUBLISH_IPA: [&str; 4] = ["server", "publish", "--ipa", "Boxie.ipa"];

fn publish_ipa(fixture: &Fixture, extra: &[&str]) -> crate::support::Outcome {
    fixture.json(&[&PUBLISH_IPA[..], extra].concat())
}

/// Writes Boxie 1.2 at `build` as `name` where pkg runs.
fn write_ipa(fixture: &Fixture, name: &str, ipa: &IpaFixture) -> PathBuf {
    let path = fixture.path(name);
    ipa.write(&path);
    path
}

fn uploads_started(fixture: &Fixture) -> bool {
    !fixture.server().requests_to("POST", "/api/uploads").is_empty()
}

fn boxie_builds(fixture: &Fixture) -> Vec<String> {
    let state = fixture.server().state();
    let boxie = state.apps.iter().find(|app| app.bundle_id == BOXIE).unwrap();
    boxie.artifacts.iter().map(|artifact| artifact.build.clone()).collect()
}

fn part_puts(fixture: &Fixture, part: u64) -> usize {
    let suffix = format!("/parts/{part}");
    let puts = fixture.server().requests_to("PUT", "/api/uploads/");
    puts.iter().filter(|request| request.path.ends_with(&suffix)).count()
}

#[test]
fn an_ipa_is_published_as_it_was_built() {
    let fixture = Fixture::seeded();
    let outcome = publish_ipa(&fixture, &["--notes", "Nightly build"]);
    let receipt = outcome.success();
    assert_matches_output_schema(&["server", "publish"], &receipt);
    fixture.assert_keeps_secrets(&outcome);
    assert_eq!(receipt["source"], "ipa");
    assert_eq!(receipt["buildNumber"], "ipa");
    assert_eq!(receipt["release"]["build"], IPA_BUILD);
    assert_eq!(receipt["outcome"], "published");
    let ipa = fixture.path("Boxie.ipa").canonicalize().unwrap();
    assert_eq!(receipt["ipa"], ipa.display().to_string());
    assert!(fixture.tool_calls().iter().all(|call| !call.starts_with("xcodebuild")));
    assert_eq!(boxie_builds(&fixture).last().map(String::as_str), Some(IPA_BUILD));
    let publication = fixture.server().requests_to("POST", "/api/uploads/").pop().unwrap().json();
    assert_eq!(publication["notes"], "Nightly build");
    assert_eq!(publication["allowCompatibilityChanges"], false);
    assert_eq!(publication["expectedCurrentArtifactId"], receipt["current"]["expected"]);
}

#[test]
fn an_ipa_the_server_already_has_is_returned_without_notifying_anyone_again() {
    let fixture = Fixture::seeded();
    publish_ipa(&fixture, &[]).success();
    let again = fixture.run(&PUBLISH_IPA);
    let origin = fixture.server().origin();
    assert!(
        again.text().starts_with(&format!("{origin} already had Boxie 1.2 ({IPA_BUILD}); nothing changed and no one was notified again.")),
        "{}",
        again.stdout
    );
    assert_eq!(fixture.server().state().notifications.len(), 1);
    assert_eq!(part_puts(&fixture, 1), 1, "the bytes were not sent again");
}

#[test]
fn an_ipa_that_is_not_newer_is_refused_before_uploading() {
    let fixture = Fixture::seeded();
    write_ipa(&fixture, "Boxie.ipa", &IpaFixture::new("1600000000"));
    let error = publish_ipa(&fixture, &[]).assert_failed(3, "PRECONDITION_FAILED");
    assert!(error["details"]["reason"].as_str().unwrap().ends_with("not-newer"), "{error}");
    assert_eq!(error["details"]["newest"], format!("1.2 ({CURRENT_BUILD})"));
    assert_eq!(error["details"]["refusals"].as_array().map(Vec::len), Some(1), "{error}");
    let text = fixture.run(&PUBLISH_IPA);
    assert!(!text.stderr.contains("\n  - "), "one refusal is the message alone: {}", text.stderr);
    assert!(!uploads_started(&fixture));
}

#[test]
fn a_version_and_build_published_with_other_bytes_is_a_conflict_before_uploading() {
    let fixture = Fixture::seeded();
    write_ipa(&fixture, "Boxie.ipa", &IpaFixture::new(CURRENT_BUILD));
    let error = publish_ipa(&fixture, &[]).assert_failed(3, "CONFLICT");
    assert!(
        error["details"]["reason"].as_str().unwrap().ends_with("version-build-reused"),
        "{error}"
    );
    assert!(!uploads_started(&fixture));
}

#[test]
fn an_ipa_of_an_icloud_app_without_its_icloud_environment_is_refused() {
    let fixture = Fixture::seeded();
    write_ipa(&fixture, "Boxie.ipa", &IpaFixture::new(IPA_BUILD).icloud(None));
    let error = publish_ipa(&fixture, &[]).assert_failed(3, "PRECONDITION_FAILED");
    assert_eq!(error["details"]["reason"], "icloud-environment-missing", "{error}");
    assert!(fixture.server().requests().is_empty());
}

#[test]
fn a_compatibility_change_needs_permission_and_notes_that_explain_it() {
    let fixture = Fixture::seeded();
    write_ipa(&fixture, "Boxie.ipa", &IpaFixture::new(IPA_BUILD).icloud(Some("Production")));
    let error = publish_ipa(&fixture, &[]).assert_failed(3, "PRECONDITION_FAILED");
    assert_eq!(
        error["details"]["changes"],
        serde_json::json!(["icloud-containers", "icloud-environment"])
    );
    assert!(error["suggestions"].to_string().contains("--allow-compatibility-changes"), "{error}");
    let error = publish_ipa(&fixture, &["--allow-compatibility-changes"])
        .assert_failed(2, "INVALID_ARGUMENT");
    assert_eq!(error["details"]["argument"], "notes", "{error}");
    assert!(!uploads_started(&fixture));

    let receipt =
        publish_ipa(&fixture, &["--allow-compatibility-changes", "--notes", "Boxes now sync."])
            .success();
    assert_eq!(receipt["compatibilityChanges"][0]["kind"], "icloud-containers");
    let publication = fixture.server().requests_to("POST", "/api/uploads/").pop().unwrap().json();
    assert_eq!(publication["allowCompatibilityChanges"], true);
    let text = fixture.run(&["server", "info", BOXIE, "--limit", "1"]);
    assert!(
        text.text().contains("changed icloud-environment: none -> Production"),
        "{}",
        text.stdout
    );
}

#[test]
fn without_apple_tools_the_receipt_says_their_verification_did_not_run() {
    let fixture = Fixture::seeded();
    let empty = fixture.path("empty");
    std::fs::create_dir(&empty).unwrap();
    let outcome = fixture.run_with(
        &[&PUBLISH_IPA[..], &["--output", "json"]].concat(),
        &[("PATH", Some(empty.as_os_str()))],
    );
    let receipt = outcome.success();
    assert_eq!(receipt["appleVerification"]["ran"], false);
    assert!(receipt["appleVerification"]["reason"].as_str().unwrap().contains("not available"));
    let fixture = Fixture::seeded();
    let text = fixture.run_with(&PUBLISH_IPA, &[("PATH", Some(empty.as_os_str()))]);
    assert!(
        text.text().contains("Apple's tools did not run: codesign and security are not available"),
        "{}",
        text.stdout
    );
}

#[test]
fn a_part_that_fails_once_is_sent_again() {
    let fixture = Fixture::seeded();
    fixture.server().state().faults.failing_parts.insert(2, 1);
    let outcome = publish_ipa(&fixture, &[]);
    outcome.success();
    assert!(
        outcome.stderr.contains("Sending part 2 again after attempt 1 failed"),
        "{}",
        outcome.stderr
    );
    assert_eq!(part_puts(&fixture, 2), 2);
}

#[test]
fn running_the_same_ipa_again_resumes_its_upload_without_resending_stored_parts() {
    let fixture = Fixture::seeded();
    fixture.server().state().faults.failing_parts.insert(2, 4);
    let error = publish_ipa(&fixture, &[]).assert_failed(5, "UNAVAILABLE");
    assert!(
        error["suggestions"].as_array().is_some_and(|suggestions| !suggestions.is_empty()),
        "{error}"
    );
    assert_eq!(boxie_builds(&fixture).len(), 2, "nothing was published");

    let receipt = publish_ipa(&fixture, &[]).success();
    assert_eq!(receipt["outcome"], "published");
    assert_eq!(part_puts(&fixture, 1), 1, "part 1 was sent again");
    assert_eq!(fixture.server().state().uploads.len(), 1);
}

#[test]
fn a_lost_answer_to_publication_is_resolved_by_reading_the_upload() {
    let fixture = Fixture::seeded();
    fixture.server().state().faults.lost_publications = 1;
    let outcome = publish_ipa(&fixture, &[]);
    let receipt = outcome.success();
    assert_eq!(receipt["outcome"], "published");
    assert_eq!(receipt["notifications"]["state"], "unknown");
    assert!(outcome.stderr.contains("answer to the publication was lost"), "{}", outcome.stderr);
    assert_eq!(boxie_builds(&fixture).len(), 3, "published once");
    assert_eq!(fixture.server().state().notifications.len(), 1, "notified once");
    let reads = fixture.server().requests_to("GET", "/api/uploads/");
    assert_eq!(reads.len(), 1, "{reads:?}");
}

#[test]
fn a_current_build_that_changed_publishes_nothing_until_the_same_build_is_published_against_it() {
    let fixture = Fixture::seeded();
    fixture.server().state().faults.concurrent_release = Some(("1.2".into(), "1700000500".into()));
    let outcome = fixture.json(&["server", "publish"]);
    let error = outcome.assert_failed(3, "CONFLICT");
    let current = fixture.server().state().apps[0].current.clone().unwrap();
    assert_eq!(error["details"]["currentArtifact"], current.as_str(), "{error}");
    let ipa = error["details"]["path"].as_str().expect("the IPA's path").to_string();
    assert!(ipa.ends_with("/export/Boxie.ipa"), "{ipa}");
    let suggested = format!("pkg server publish --ipa {ipa} --expect-current {current}");
    assert!(error["suggestions"].to_string().contains(&suggested), "{error}");
    assert_eq!(boxie_builds(&fixture), ["1690000000", CURRENT_BUILD, "1700000500"]);
    assert!(fixture.server().state().notifications.is_empty());
    let parts = fixture.server().requests_to("PUT", "/api/uploads/").len();
    let tools = fixture.tool_calls().len();

    let receipt =
        fixture.json(&["server", "publish", "--ipa", &ipa, "--expect-current", &current]).success();
    assert_eq!(receipt["outcome"], "published");
    assert_eq!(receipt["current"]["expected"], current.as_str());
    assert_eq!(fixture.tool_calls().len() - tools, 2, "only codesign and security ran again");
    let resent = fixture.server().requests_to("PUT", "/api/uploads/").len() - parts;
    assert!(resent <= 1, "the parts were sent again, not only the artwork");
    let state = fixture.server().state();
    let published = state.apps[0].artifacts.last().unwrap();
    assert_eq!(receipt["artifact"]["sha256"], published.sha256.as_str());
    assert_eq!(state.uploads.len(), 1, "the staged upload was published");
}

#[test]
fn expect_current_none_publishes_only_while_the_app_has_no_current_build() {
    let fixture = Fixture::seeded();
    let error = publish_ipa(&fixture, &["--expect-current", "none"]).assert_failed(3, "CONFLICT");
    assert!(error["details"]["currentArtifact"].is_string(), "{error}");
    assert_eq!(boxie_builds(&fixture).len(), 2);
}

#[test]
fn an_automation_credential_replaces_the_login_and_reaches_no_program() {
    let fixture = Fixture::seeded();
    let token = fixture.server().state().automation_token(None);
    std::fs::remove_dir_all(fixture.path("credentials")).unwrap();
    std::fs::remove_file(fixture.servers_json_path()).unwrap();
    let origin = fixture.server().origin().to_string();
    let env = [
        ("PKG_SERVER_TOKEN", Some(OsStr::new(&token))),
        ("PKG_SERVER_URL", Some(OsStr::new(&origin))),
    ];
    let outcome = fixture.run_with(&["server", "publish", "--output", "json"], &env);
    assert_eq!(outcome.success()["outcome"], "published");
    fixture.assert_keeps_secrets(&outcome);
    let requests = fixture.server().requests();
    assert!(
        requests.iter().all(|request| request.bearer() == Some(token.as_str())),
        "{requests:?}"
    );
    let environments = fixture.tool_env();
    assert!(environments.contains("== xcodebuild archive"), "the tools ran");
    for leaked in [token.as_str(), "PKG_SERVER_TOKEN", "PKG_SERVER_TEST_CREDENTIALS"] {
        assert!(!environments.contains(leaked), "a program received {leaked}");
    }

    let fixture = Fixture::seeded();
    let token = fixture.server().state().automation_token(None);
    write_ipa(&fixture, "Boxie.ipa", &IpaFixture::new("1800000001"));
    publish_ipa(&fixture, &[]).success();
    let before = fixture.server().requests().len();
    write_ipa(&fixture, "Boxie.ipa", &IpaFixture::new("1800000002"));
    let outcome = fixture.run_with(
        &[&PUBLISH_IPA[..], &["--output", "json"]].concat(),
        &[("PKG_SERVER_TOKEN", Some(OsStr::new(&token)))],
    );
    outcome.success();
    let requests = fixture.server().requests();
    assert!(
        requests[before..].iter().all(|request| request.bearer() == Some(token.as_str())),
        "the saved login was used"
    );
}

#[test]
fn an_automation_credential_for_other_apps_may_not_publish_this_one() {
    let fixture = Fixture::seeded();
    let token = fixture.server().state().automation_token(Some(vec!["app-elsewhere".into()]));
    let outcome = fixture.run_with(
        &[&PUBLISH_IPA[..], &["--output", "json"]].concat(),
        &[("PKG_SERVER_TOKEN", Some(OsStr::new(&token)))],
    );
    let error = outcome.assert_failed(4, "PERMISSION_DENIED");
    assert!(error["details"]["reason"].as_str().unwrap().ends_with("app-not-in-scope"), "{error}");
    assert!(!uploads_started(&fixture));
    fixture.assert_keeps_secrets(&outcome);
}

#[test]
fn a_missing_ipa_is_not_found() {
    let fixture = Fixture::seeded();
    let error =
        fixture.json(&["server", "publish", "--ipa", "Nothing.ipa"]).assert_failed(3, "NOT_FOUND");
    assert!(error["details"]["path"].as_str().unwrap().ends_with("Nothing.ipa"), "{error}");
}

#[test]
fn an_ipa_dry_run_checks_it_and_asks_the_server_but_uploads_nothing() {
    let fixture = Fixture::seeded();
    let before = fixture.snapshot();
    let receipt = publish_ipa(&fixture, &["--dry-run"]).success();
    assert_matches_output_schema(&["server", "publish"], &receipt);
    assert_eq!(receipt["status"], "dry-run");
    assert_eq!(receipt["release"]["build"], IPA_BUILD);
    assert_eq!(
        receipt["artifact"]["size"],
        std::fs::metadata(fixture.path("Boxie.ipa")).unwrap().len()
    );
    assert!(receipt["artifact"]["id"].is_null(), "a new build has no artifact yet");
    assert_eq!(receipt["unknown"], serde_json::json!([]));
    assert_eq!(receipt["artwork"]["width"], 2);
    assert!(receipt["outcome"].is_null() && receipt["notifications"].is_null());
    let text = fixture.run(&[&PUBLISH_IPA[..], &["--dry-run"]].concat());
    let text = text.text();
    assert!(text.starts_with("Would publish Boxie 1.2 (1800000000) to "), "{text}");
    let artwork =
        |line: &str| line.trim_start().starts_with("artwork ") && line.ends_with(" bytes");
    assert!(text.lines().any(|line| artwork(line) && line.contains(" 2×2 pixels, ")), "{text}");
    assert_eq!(fixture.snapshot(), before);
    let requests = fixture.server().requests();
    assert!(
        requests.iter().all(|request| request.is("POST", "/api/publishing/preflight")),
        "{requests:?}"
    );

    write_ipa(&fixture, "Boxie.ipa", &IpaFixture::new("1600000000"));
    let error = publish_ipa(&fixture, &["--dry-run"]).assert_failed(3, "PRECONDITION_FAILED");
    assert!(error["details"]["reason"].as_str().unwrap().ends_with("not-newer"), "{error}");
}

#[test]
fn every_refusal_is_reported_under_the_first_ones_code_and_nothing_is_uploaded() {
    let fixture = Fixture::seeded();
    let older = IpaFixture::new("1600000000").icloud(Some("Production"));
    write_ipa(&fixture, "Boxie.ipa", &older);
    for dry_run in [&["--dry-run"][..], &[]] {
        let error = publish_ipa(&fixture, dry_run).assert_failed(3, "PRECONDITION_FAILED");
        assert_eq!(error["details"]["reason"], "publication.not-newer", "{error}");
        let refusals = error["details"]["refusals"].as_array().expect("every refusal");
        let reasons: Vec<&str> =
            refusals.iter().map(|refusal| refusal["reason"].as_str().unwrap()).collect();
        assert_eq!(reasons, ["publication.not-newer", "release.compatibility-change"]);
        assert_eq!(refusals[0]["message"], error["message"]);

        let text = fixture.run(&[&PUBLISH_IPA[..], dry_run].concat());
        assert_eq!(text.status, 3, "{}", text.stderr);
        for refusal in refusals {
            let line = format!("\n  - {}\n", refusal["message"].as_str().unwrap());
            assert!(text.stderr.contains(&line), "{line}\n{}", text.stderr);
        }
    }
    assert!(!uploads_started(&fixture));
}

/// Writes an IPA of an app the seeded server does not have.
fn write_new_app(fixture: &Fixture) {
    let mut ipa = IpaFixture::new("1");
    ipa.bundle_id = "com.example.cards".into();
    ipa.name = "Cards".into();
    write_ipa(fixture, "Cards.ipa", &ipa);
}

#[test]
fn a_new_app_gets_the_groups_its_first_publication_names() {
    let fixture = Fixture::seeded();
    write_new_app(&fixture);
    let family = fixture.server().state().group_named(FAMILY).unwrap().id.clone();
    let args = ["server", "publish", "--ipa", "Cards.ipa", "--group", "family"];

    let dry = fixture.json(&[&args[..], &["--dry-run"]].concat()).success();
    assert_matches_output_schema(&["server", "publish"], &dry);
    assert_eq!(dry["groups"], json!([{ "id": family, "name": FAMILY, "builtIn": false }]));
    assert!(!uploads_started(&fixture));
    let text = fixture.run(&[&args[..], &["--dry-run"]].concat());
    assert!(text.text().contains("groups"), "{}", text.stdout);
    assert!(text.text().contains(FAMILY), "{}", text.stdout);

    let receipt = fixture.json(&args).success();
    assert_eq!(receipt["groups"], dry["groups"]);
    let publication = fixture.server().requests_to("POST", "/api/uploads/").pop().unwrap().json();
    assert_eq!(publication["groupIds"], json!([family]));
    let state = fixture.server().state();
    let cards = state.apps.iter().find(|app| app.bundle_id == "com.example.cards").unwrap();
    assert_eq!(cards.groups, std::slice::from_ref(&family));
}

#[test]
fn without_group_publishing_sends_no_groups_and_reports_none() {
    let fixture = Fixture::seeded();
    write_new_app(&fixture);
    let receipt = fixture.json(&["server", "publish", "--ipa", "Cards.ipa"]).success();
    assert!(receipt["groups"].is_null(), "{receipt}");
    let publication = fixture.server().requests_to("POST", "/api/uploads/").pop().unwrap().json();
    assert!(publication.get("groupIds").is_none(), "{publication}");
    assert!(fixture.server().requests_to("GET", "/api/groups").is_empty());
}

#[test]
fn group_for_an_app_the_server_has_is_refused_before_uploading() {
    let fixture = Fixture::seeded();
    for dry_run in [&["--dry-run"][..], &[]] {
        let error = publish_ipa(&fixture, &[&["--group", FAMILY][..], dry_run].concat())
            .assert_failed(3, "PRECONDITION_FAILED");
        assert_eq!(error["details"]["reason"], "publication.existing-app-groups", "{error}");
        let hints = error["suggestions"].as_array().unwrap();
        assert!(
            hints.iter().any(|hint| hint
                .as_str()
                .unwrap()
                .contains("pkg server apps access com.example.boxie")),
            "{error}"
        );
    }
    assert!(!uploads_started(&fixture));
}

#[test]
fn an_automation_credential_cannot_choose_groups() {
    let fixture = Fixture::seeded();
    write_new_app(&fixture);
    let token = fixture.server().state().automation_token(None);
    for dry_run in [&["--dry-run"][..], &[]] {
        let args = [
            &["server", "publish", "--ipa", "Cards.ipa", "--group", FAMILY, "--output", "json"][..],
            dry_run,
        ]
        .concat();
        let outcome = fixture.run_with(&args, &[("PKG_SERVER_TOKEN", Some(OsStr::new(&token)))]);
        outcome.assert_failed(4, "PERMISSION_DENIED");
        fixture.assert_keeps_secrets(&outcome);
    }
    assert!(fixture.server().requests().is_empty(), "{:?}", fixture.server().requests());
}

#[test]
fn a_group_the_server_does_not_have_is_refused_before_asking_about_the_release() {
    let fixture = Fixture::seeded();
    write_new_app(&fixture);
    let error = fixture
        .json(&["server", "publish", "--ipa", "Cards.ipa", "--group", "Strangers"])
        .assert_failed(3, "NOT_FOUND");
    assert_eq!(error["details"]["value"], "Strangers", "{error}");
    assert!(fixture.server().requests_to("POST", "/api/publishing/preflight").is_empty());
}

#[test]
fn a_first_publication_of_the_servers_pkg_app_must_keep_all_members() {
    let fixture = Fixture::seeded();
    write_new_app(&fixture);
    fixture.server().state().pkg_app = Some((TEAM.into(), "com.example.cards".into()));
    let error = fixture
        .json(&["server", "publish", "--ipa", "Cards.ipa", "--group", FAMILY])
        .assert_failed(3, "CONFLICT");
    assert_eq!(error["details"]["reason"], "app.all-members-required", "{error}");
    let receipt = fixture
        .json(&["server", "publish", "--ipa", "Cards.ipa", "--group", "All members"])
        .success();
    assert_eq!(
        receipt["groups"],
        json!([{ "id": "all-members", "name": "All members", "builtIn": true }])
    );
}

/// Asserts the refusal of All members named together with a custom group, in both renderings.
fn assert_all_members_combined_refused(fixture: &Fixture, args: &[&str]) {
    let error = fixture.json(args).assert_failed(2, "INVALID_ARGUMENT");
    assert_eq!(error["details"]["reason"], "app.all-members-combined", "{error}");
    assert_eq!(error["details"]["argument"], "group", "{error}");
    assert!(
        error["message"].as_str().unwrap().contains("All members already includes everyone"),
        "{error}"
    );
    assert!(
        error["suggestions"].to_string().contains(r#"--group \"All members\" alone"#),
        "{error}"
    );
    let text = fixture.run(args);
    assert_eq!(text.status, 2, "{}", text.stderr);
    assert!(text.stdout.is_empty(), "{}", text.stdout);
    assert!(text.stderr.contains("error: ") && text.stderr.contains("hint: "), "{}", text.stderr);
}

#[test]
fn all_members_is_never_combined_with_a_custom_group_for_a_new_app() {
    let fixture = Fixture::seeded();
    write_new_app(&fixture);
    for dry_run in [&["--dry-run"][..], &[]] {
        let args = [
            &[
                "server",
                "publish",
                "--ipa",
                "Cards.ipa",
                "--group",
                "All members",
                "--group",
                FAMILY,
            ][..],
            dry_run,
        ]
        .concat();
        assert_all_members_combined_refused(&fixture, &args);
    }
    let requests = fixture.server().requests();
    assert!(requests.iter().all(|request| request.is("GET", "/api/groups")), "{requests:?}");
    assert!(fixture.server().state().apps.iter().all(|app| app.bundle_id != "com.example.cards"));
}

#[test]
fn the_servers_refusal_to_combine_all_members_reads_the_same_when_publishing() {
    let fixture = Fixture::seeded();
    write_new_app(&fixture);
    fixture.server().state().faults.all_members_listed_as_custom = true;
    assert_all_members_combined_refused(
        &fixture,
        &["server", "publish", "--ipa", "Cards.ipa", "--group", "All members", "--group", FAMILY],
    );
    assert!(
        !fixture.server().requests_to("POST", "/api/uploads/").is_empty(),
        "the server refused"
    );
    assert!(fixture.server().state().apps.iter().all(|app| app.bundle_id != "com.example.cards"));
}
