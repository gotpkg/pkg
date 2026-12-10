//! `pkg server resign`, once: re-signing the seeded server's current builds with the fake
//! `codesign` and `security`, and the refusals that come before anything is signed. Signing needs
//! macOS, so most tests run only there; off macOS the command must refuse before any request.

use crate::support::Fixture;

#[test]
fn listen_and_poll_cannot_be_combined_with_app_or_dry_run() {
    let fixture = Fixture::seeded();
    for args in [
        &["server", "resign", "--app", "com.example.boxie", "--listen", "127.0.0.1:0"][..],
        &["server", "resign", "--dry-run", "--poll", "15m"],
    ] {
        let error = fixture.json(args).assert_failed(2, "INVALID_ARGUMENT");
        assert!(error["message"].as_str().unwrap().contains("cannot be combined"), "{error}");
    }
    assert!(fixture.server().requests().is_empty());
}

#[test]
fn intervals_and_addresses_that_are_not_ones_are_refused() {
    let fixture = Fixture::seeded();
    for (args, argument) in [
        (&["server", "resign", "--poll", "30s"][..], "poll"),
        (&["server", "resign", "--poll", "15"], "poll"),
        (&["server", "resign", "--poll", "1d"], "poll"),
        (&["server", "resign", "--listen", "localhost"], "listen"),
    ] {
        let error = fixture.json(args).assert_failed(2, "INVALID_ARGUMENT");
        assert_eq!(error["details"]["argument"], argument, "{error}");
    }
    let text = fixture.run(&["server", "resign", "--poll", "30s"]);
    assert!(text.stderr.contains("at most once a minute"), "{}", text.stderr);
    assert!(fixture.server().requests().is_empty());
}

#[cfg(not(target_os = "macos"))]
#[test]
fn resigning_off_macos_is_refused_before_any_request() {
    let fixture = Fixture::seeded();
    for args in [&["server", "resign"][..], &["server", "resign", "--poll", "15m"]] {
        let error = fixture.json(args).assert_failed(3, "PRECONDITION_FAILED");
        assert!(error["message"].as_str().unwrap().contains("macOS"), "{error}");
    }
    assert!(fixture.server().requests().is_empty());
    assert!(fixture.tool_calls().is_empty());
}

#[cfg(target_os = "macos")]
mod on_a_mac {
    use std::io::{Cursor, Read};

    use crate::fake_server::DEVICE;
    use crate::fake_server::provisioning::profile;
    use crate::server_fixture::{
        BOXIE, CERTIFICATE, CURRENT_BUILD, IDENTITY, IDENTITY_NAME, MEMBER, NEW_DEVICE, NOTES,
        WIDGET, identities,
    };
    use crate::support::{Fixture, assert_matches_output_schema};

    /// The current artifact of the app with `bundle_id`: its ID and IPA.
    fn current(fixture: &Fixture, bundle_id: &str) -> (String, Vec<u8>) {
        let state = fixture.server().state();
        let app = state.apps.iter().find(|app| app.bundle_id == bundle_id).unwrap();
        let id = app.current.clone().unwrap();
        let artifact = app.artifacts.iter().find(|artifact| artifact.id == id).unwrap();
        (id, artifact.ipa.clone().unwrap())
    }

    fn entry(ipa: &[u8], name: &str) -> (Vec<u8>, Option<u32>) {
        let mut archive = zip::ZipArchive::new(Cursor::new(ipa)).unwrap();
        let mut file = archive.by_name(name).unwrap_or_else(|_| panic!("no {name}"));
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes).unwrap();
        (bytes, file.unix_mode())
    }

    /// The fake codesign's signing calls, each the bundle's file name.
    fn signed(fixture: &Fixture) -> Vec<String> {
        fixture
            .tool_calls()
            .iter()
            .filter(|call| call.starts_with("codesign --force --sign"))
            .map(|call| call.rsplit('/').next().unwrap().to_string())
            .collect()
    }

    fn work_left(fixture: &Fixture) -> Vec<String> {
        std::fs::read_dir(fixture.path("cache/pkg/server/resign"))
            .map(|entries| {
                entries.map(|entry| entry.unwrap().file_name().to_string_lossy().into()).collect()
            })
            .unwrap_or_default()
    }

    #[test]
    fn a_dry_run_reports_apps_devices_extensions_and_identity_and_changes_nothing() {
        let fixture = Fixture::seeded();
        let before = fixture.snapshot();
        let (boxie, boxie_ipa) = current(&fixture, BOXIE);
        let receipt = fixture.json(&["server", "resign", "--dry-run"]).success();
        assert_matches_output_schema(&["server", "resign"], &receipt);
        assert_eq!(
            (receipt["status"].as_str(), receipt["trigger"].as_str()),
            (Some("dry-run"), Some("command"))
        );
        assert!(receipt["identity"].is_null());
        let apps = receipt["apps"].as_array().unwrap();
        let bundle_ids: Vec<&str> =
            apps.iter().map(|app| app["app"]["bundleId"].as_str().unwrap()).collect();
        assert_eq!(bundle_ids, [BOXIE, NOTES]);
        let app = &apps[0];
        assert_eq!(app["artifact"]["id"], boxie.as_str());
        assert_eq!(app["artifact"]["build"], CURRENT_BUILD);
        assert_eq!(app["outcome"], "would-reprovision");
        assert_eq!(app["extensions"], serde_json::json!([WIDGET]));
        assert_eq!(app["missingDevices"][0]["udid"], NEW_DEVICE);
        assert_eq!(app["missingDevices"][0]["member"]["email"], MEMBER);
        assert_eq!(app["identity"], serde_json::json!({ "id": IDENTITY, "name": IDENTITY_NAME }));
        assert!(app["devicesAdded"].is_null() && app["sha256"].is_null(), "{app}");

        assert_eq!(fixture.snapshot(), before, "the home directory is unchanged");
        assert!(fixture.server().requests_to("POST", "/api/").is_empty(), "nothing was asked for");
        assert!(signed(&fixture).is_empty());
        assert_eq!(current(&fixture, BOXIE).1, boxie_ipa);
        assert!(work_left(&fixture).is_empty(), "{:?}", work_left(&fixture));

        let text = fixture.run(&["server", "resign", "--dry-run"]);
        let origin = fixture.server().origin();
        let text = text.text();
        assert!(
            text.starts_with(&format!("Would re-sign Boxie 1.2 ({CURRENT_BUILD}) on {origin}.\n")),
            "{text}"
        );
        assert!(text.contains(&format!("identity    {IDENTITY_NAME} ({IDENTITY})")), "{text}");
        assert!(
            text.contains(&format!("missing     {NEW_DEVICE} (Noah's iPhone, {MEMBER})")),
            "{text}"
        );
        assert!(
            text.ends_with(
                "Dry run: no profile was generated, and nothing was signed or uploaded.\n"
            ),
            "{text}"
        );
    }

    #[test]
    fn resigning_signs_extensions_before_their_app_and_replaces_the_build_in_place() {
        let fixture = Fixture::seeded();
        let (boxie, _) = current(&fixture, BOXIE);
        let outcome = fixture.json(&["server", "resign"]);
        let receipt = outcome.success();
        fixture.assert_keeps_secrets(&outcome);
        assert_matches_output_schema(&["server", "resign"], &receipt);
        assert_eq!(receipt["status"], "completed");
        let app = &receipt["apps"][0];
        assert_eq!(app["outcome"], "reprovisioned");
        assert_eq!(app["devicesAdded"], serde_json::json!([NEW_DEVICE]));
        assert_eq!(app["membersEmailed"], 1);
        let (id, ipa) = current(&fixture, BOXIE);
        assert_eq!(id, boxie, "the build keeps its artifact");
        let digest = fixture.server().state().artifact(&id).unwrap().1.sha256.clone();
        assert_eq!(app["sha256"], digest.as_str());

        assert_eq!(signed(&fixture), ["BoxieWidget.appex", "Boxie.app", "Notes.app"]);
        let calls = fixture.tool_calls();
        let sign = calls
            .iter()
            .position(|call| call.ends_with("/Boxie.app") && call.contains("--sign"))
            .unwrap();
        let verify = calls
            .iter()
            .position(|call| {
                call.starts_with("codesign --verify --deep --strict")
                    && call.ends_with("/Boxie.app")
            })
            .unwrap();
        assert!(sign < verify, "{calls:#?}");
        assert!(
            calls[sign].starts_with(&format!("codesign --force --sign {IDENTITY} --entitlements ")),
            "{}",
            calls[sign]
        );
        assert!(
            calls[sign].contains(" --generate-entitlement-der --timestamp=none "),
            "{}",
            calls[sign]
        );
        for bundle in ["BoxieWidget.appex", "Boxie.app"] {
            let kept = std::fs::read_to_string(
                fixture.path(&format!("tools/signed-{bundle}.entitlements")),
            )
            .unwrap();
            assert!(
                kept.contains(&format!("<string>ABCDE12345.{bundle}</string>")),
                "{bundle}: {kept}"
            );
        }

        let devices = [DEVICE.to_string(), NEW_DEVICE.to_string()];
        let app_path = "Payload/Boxie.app/";
        assert_eq!(
            entry(&ipa, &format!("{app_path}embedded.mobileprovision")).0,
            profile(BOXIE, &devices, &[CERTIFICATE.to_vec()])
        );
        let widget = format!("{app_path}PlugIns/BoxieWidget.appex/");
        assert_eq!(
            entry(&ipa, &format!("{widget}embedded.mobileprovision")).0,
            profile(WIDGET, &devices, &[CERTIFICATE.to_vec()])
        );
        assert_eq!(
            entry(&ipa, &format!("{widget}_CodeSignature/CodeResources")).0,
            b"signed again\n"
        );
        let (_, mode) = entry(&ipa, &format!("{app_path}Boxie"));
        assert_eq!(mode.map(|mode| mode & 0o777), Some(0o755), "the executable stays executable");

        let profiles = fixture
            .server()
            .requests_to("POST", &format!("/api/artifacts/{boxie}/provisioning-profiles"));
        assert_eq!(profiles[0].json()["bundleIds"], serde_json::json!([BOXIE, WIDGET]));
        let replaced = fixture.server().requests_to("POST", "/api/uploads/");
        let replaced: Vec<&crate::fake_server::Request> =
            replaced.iter().filter(|request| request.path.ends_with("/reprovisioning")).collect();
        assert_eq!(replaced[0].json()["artifactId"], boxie.as_str());
        assert!(work_left(&fixture).is_empty(), "{:?}", work_left(&fixture));

        let again = fixture.run(&["server", "resign"]);
        let origin = fixture.server().origin();
        assert_eq!(
            again.text(),
            format!("Every current build on {origin} covers every enabled device.\n")
        );
    }

    #[test]
    fn the_receipt_says_what_each_app_got() {
        let fixture = Fixture::seeded();
        let text = fixture.run(&["server", "resign"]);
        let origin = fixture.server().origin();
        let text = text.text();
        assert!(
            text.starts_with(&format!("Re-signed Boxie 1.2 ({CURRENT_BUILD}) on {origin}; it keeps its version and build.\n")),
            "{text}"
        );
        assert!(text.contains(&format!("extensions  {WIDGET}\n")), "{text}");
        assert!(text.contains(&format!("added       {NEW_DEVICE}\n")), "{text}");
        assert!(
            text.contains("emailed     1 member that pkg now installs on their device\n"),
            "{text}"
        );
        assert!(text.contains("Re-signed Notes 2.0 (1700000000)"), "{text}");
    }

    #[test]
    fn app_resigns_one_app_even_when_no_device_is_missing() {
        let fixture = Fixture::seeded();
        fixture.server().state().devices.retain(|device| device.udid == DEVICE);
        let none = fixture.json(&["server", "resign"]).success();
        assert_eq!(none["apps"], serde_json::json!([]));
        assert!(fixture.server().requests_to("GET", "/api/artifacts/").is_empty());

        let receipt = fixture.json(&["server", "resign", "--app", BOXIE]).success();
        let apps = receipt["apps"].as_array().unwrap();
        assert_eq!(apps.len(), 1);
        assert_eq!(apps[0]["outcome"], "reprovisioned");
        assert_eq!(apps[0]["missingDevices"], serde_json::json!([]));
        assert_eq!(apps[0]["devicesAdded"], serde_json::json!([]));
        assert_eq!(signed(&fixture), ["BoxieWidget.appex", "Boxie.app"]);

        let error = fixture
            .json(&["server", "resign", "--app", "com.example.nothing"])
            .assert_failed(3, "NOT_FOUND");
        assert!(error["suggestions"].to_string().contains("pkg server list"), "{error}");
    }

    #[test]
    fn without_a_keychain_identity_for_the_builds_certificate_nothing_is_signed() {
        let fixture = Fixture::seeded();
        let others = identities(&[(
            "0123456789ABCDEF0123456789ABCDEF01234567",
            "Apple Development: Sam (ZYXWV98765)",
        )]);
        std::fs::write(fixture.path("tools/identities"), others).unwrap();
        let error = fixture.json(&["server", "resign"]).assert_failed(3, "PRECONDITION_FAILED");
        assert_eq!(error["details"]["value"], IDENTITY, "{error}");
        assert!(error["suggestions"].to_string().contains("--identity"), "{error}");
        assert!(fixture.server().requests_to("POST", "/api/").is_empty());

        let named = "Apple Development: Sam (ZYXWV98765)";
        let receipt =
            fixture.json(&["server", "resign", "--dry-run", "--identity", "Sam"]).success();
        assert_eq!(receipt["identity"], "Sam");
        assert_eq!(
            receipt["apps"][0]["identity"],
            serde_json::json!({ "id": "0123456789ABCDEF0123456789ABCDEF01234567", "name": named })
        );
        let unknown = fixture.json(&["server", "resign", "--dry-run", "--identity", "Alex"]);
        unknown.assert_failed(3, "PRECONDITION_FAILED");
    }

    #[test]
    fn an_identity_the_fresh_profiles_do_not_allow_signs_nothing() {
        let fixture = Fixture::seeded();
        let sam =
            ("0123456789ABCDEF0123456789ABCDEF01234567", "Apple Development: Sam (ZYXWV98765)");
        let keychain = identities(&[(IDENTITY, IDENTITY_NAME), sam]);
        std::fs::write(fixture.path("tools/identities"), keychain).unwrap();
        let (boxie, ipa) = current(&fixture, BOXIE);
        let error = fixture
            .json(&["server", "resign", "--identity", "Sam"])
            .assert_failed(3, "PRECONDITION_FAILED");
        let message = error["message"].as_str().unwrap();
        assert!(message.contains("pkg-managed development com.example.boxie"), "{error}");
        assert!(message.contains(sam.1), "{error}");
        assert!(signed(&fixture).is_empty());
        assert_eq!(current(&fixture, BOXIE), (boxie.clone(), ipa.clone()));

        fixture.server().state().profile_certificates = vec![b"another certificate".to_vec()];
        let error = fixture.json(&["server", "resign"]).assert_failed(3, "PRECONDITION_FAILED");
        assert!(error["message"].as_str().unwrap().contains(IDENTITY_NAME), "{error}");
        assert!(signed(&fixture).is_empty());
        assert_eq!(current(&fixture, BOXIE), (boxie, ipa));
    }

    #[test]
    fn a_failing_codesign_stops_the_run_and_names_the_apps_finished_before() {
        let fixture = Fixture::seeded();
        std::fs::write(fixture.path("tools/fail-codesign-sign-Notes.app"), "").unwrap();
        let (notes, notes_ipa) = current(&fixture, NOTES);
        let error = fixture.json(&["server", "resign"]).assert_failed(6, "BUILD_FAILED");
        assert_eq!(error["details"]["completed"], serde_json::json!([BOXIE]), "{error}");
        assert_eq!(current(&fixture, NOTES), (notes, notes_ipa), "Notes is unchanged");
        assert!(work_left(&fixture).is_empty(), "{:?}", work_left(&fixture));

        let fixture = Fixture::seeded();
        std::fs::write(fixture.path("tools/fail-codesign-sign-Notes.app"), "").unwrap();
        let text = fixture.run(&["server", "resign"]);
        assert_eq!(text.status, 6);
        assert!(
            text.stderr.contains("completed before the failure: com.example.boxie\n"),
            "{}",
            text.stderr
        );
        assert_eq!(
            text.stderr.matches("codesign: sign failed for Notes.app").count(),
            1,
            "{}",
            text.stderr
        );
    }

    #[test]
    fn a_build_that_changed_on_the_server_meanwhile_is_a_conflict() {
        let fixture = Fixture::seeded();
        let (boxie, ipa) = current(&fixture, BOXIE);
        fixture.server().state().faults.reprovision_conflict = true;
        let error = fixture.json(&["server", "resign"]).assert_failed(3, "CONFLICT");
        assert_eq!(error["details"]["reason"], "artifact.not-current", "{error}");
        assert!(error["suggestions"].to_string().contains("run the same command again"), "{error}");
        assert_eq!(current(&fixture, BOXIE), (boxie, ipa));
    }

    #[test]
    fn a_server_without_app_store_connect_credentials_is_a_precondition_failure() {
        let fixture = Fixture::seeded();
        fixture.server().state().faults.provisioning_unconfigured = true;
        let error = fixture.json(&["server", "resign"]).assert_failed(3, "PRECONDITION_FAILED");
        assert_eq!(error["details"]["reason"], "provisioning.unconfigured", "{error}");
        assert!(signed(&fixture).is_empty());
    }

    #[test]
    fn listening_without_the_webhook_secret_is_refused() {
        let fixture = Fixture::seeded();
        let error = fixture
            .json(&["server", "resign", "--listen", "127.0.0.1:0"])
            .assert_failed(3, "PRECONDITION_FAILED");
        assert!(error["suggestions"].to_string().contains("PKG_SERVER_WEBHOOK_SECRET"), "{error}");
        assert!(fixture.server().requests().is_empty());
    }
}
