//! The store operations through the library alone, against a fake store: signing in through the
//! browser, refreshing and revoking a login, and uploading and publishing an IPA while the store
//! fails on cue.

#![cfg(unix)]

#[expect(dead_code, reason = "shared with pkg's process tests, which use more of it")]
#[path = "support/fake_store/mod.rs"]
mod fake_store;
#[expect(dead_code, reason = "shared with pkg's process tests, which use more of it")]
#[path = "support/ipa_fixture.rs"]
mod ipa_fixture;

use std::collections::{BTreeMap, HashMap};
use std::ffi::OsString;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use pkg_core::store::{
    ExpectedCurrent, PublishReceipt, PublishRequest, PublishSource, SecretStore, StoreAppsRequest,
    StoreLoginRequest, StoreLogoutRequest,
};
use pkg_core::{Client, Error, ErrorKind, Mode, Progress, Recovery, Settings, StoreStep};
use serde_json::{Value, json};
use tempfile::TempDir;

use fake_store::{FakeStore, PART_IN_PROGRESS_RETRY_AFTER, SignIn, Tokens};
use ipa_fixture::IpaFixture;

const ADMIN: &str = "mark@example.com";
const TEAM: &str = "ABCDE12345";
const BOXIE: &str = "com.example.boxie";

/// A credential store in memory.
#[derive(Default)]
struct MemorySecrets(Mutex<HashMap<String, String>>);

impl MemorySecrets {
    fn get(&self, origin: &str) -> Option<Value> {
        let secrets = self.0.lock().unwrap();
        secrets.get(origin).map(|secret| serde_json::from_str(secret).unwrap())
    }
}

impl SecretStore for MemorySecrets {
    fn name(&self) -> String {
        "memory".into()
    }

    fn read(&self, origin: &str) -> Result<Option<String>, String> {
        Ok(self.0.lock().unwrap().get(origin).cloned())
    }

    fn write(&self, origin: &str, secret: &str) -> Result<(), String> {
        self.0.lock().unwrap().insert(origin.into(), secret.into());
        Ok(())
    }

    fn delete(&self, origin: &str) -> Result<bool, String> {
        Ok(self.0.lock().unwrap().remove(origin).is_some())
    }
}

/// A store with one administrator and Boxie 1.2 (1700000000) current, and a machine that has
/// not logged in to it.
struct Harness {
    store: FakeStore,
    dir: TempDir,
    secrets: Arc<MemorySecrets>,
    boxie: String,
    current: String,
}

impl Harness {
    fn new() -> Harness {
        let store = FakeStore::start("Tailstore");
        let (boxie, current) = {
            let mut state = store.state();
            state.add_member(ADMIN, "administrator", "active");
            state.sign_in_as = ADMIN.into();
            state.subscribers = 2;
            let boxie = state.add_app(TEAM, BOXIE, "Boxie");
            let current = state.add_release(&boxie, "1.2", "1700000000");
            (boxie, current)
        };
        let dir = tempfile::Builder::new().prefix("pkg-store-").tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("bin")).unwrap();
        fake_store::write_browser(&dir.path().join("bin/browser"), &dir.path().join("opened"));
        Harness { store, dir, secrets: Arc::default(), boxie, current }
    }

    /// A client whose child processes find only the fake browser: no Apple tools.
    fn client(&self) -> Client {
        let home = self.dir.path().join("home");
        let mut settings = Settings::new(home, "mise".into());
        settings.config_home = self.dir.path().join("config");
        settings.cache_dir = self.dir.path().join("cache");
        settings.secrets = self.secrets.clone();
        settings.child_env = BTreeMap::from([
            (OsString::from("PATH"), self.dir.path().join("bin").into_os_string()),
            (OsString::from("BROWSER"), OsString::from("browser")),
        ]);
        Client::new(settings).unwrap()
    }

    /// Saves a login as `store_login` leaves it, expiring at `expires_at`.
    fn save_login(&self, expires_at: u64) -> Tokens {
        let tokens = self.store.state().log_in(ADMIN);
        let secret = json!({
            "accessToken": tokens.access,
            "refreshToken": tokens.refresh,
            "expiresAt": expires_at,
        });
        self.secrets.write(self.store.origin(), &secret.to_string()).unwrap();
        std::fs::create_dir_all(self.dir.path().join("config")).unwrap();
        let connections = json!({
            "default": self.store.origin(),
            "connections": [{ "origin": self.store.origin(), "name": "Tailstore", "email": ADMIN, "role": "administrator" }],
        });
        std::fs::write(self.dir.path().join("config/store.json"), connections.to_string()).unwrap();
        tokens
    }

    /// Boxie 1.2 at `build`, written to the harness's directory.
    fn ipa(&self, build: &str) -> PathBuf {
        let path = self.dir.path().join(format!("Boxie-{build}.ipa"));
        IpaFixture::new(build).write(&path);
        path
    }

    fn publish(
        &self,
        ipa: &std::path::Path,
        expect_current: Option<ExpectedCurrent>,
        steps: &mut Vec<String>,
    ) -> Result<PublishReceipt, Error> {
        let request = PublishRequest {
            store: None,
            source: PublishSource::Ipa(ipa.to_path_buf()),
            notes: "Boxes can be shared from Photos.".into(),
            expect_current,
            allow_compatibility_changes: false,
            mode: Mode::Apply,
        };
        let mut progress = |event: Progress<'_>| {
            if let Progress::Store(step) = event {
                steps.push(format!("{step:?}"));
            }
        };
        self.client().store_publish(request, &mut progress).map(|outcome| outcome.result)
    }

    fn part_puts(&self, part: u64) -> usize {
        let suffix = format!("/parts/{part}");
        self.store
            .requests_to("PUT", "/api/uploads/")
            .iter()
            .filter(|request| request.path.ends_with(&suffix))
            .count()
    }

    fn artifacts(&self) -> usize {
        self.store.state().app(&self.boxie).unwrap().artifacts.len()
    }
}

#[test]
fn login_signs_in_through_the_browser_with_pkce_and_saves_the_login() {
    let harness = Harness::new();
    let mut sign_in = None;
    let outcome = harness
        .client()
        .store_login(
            StoreLoginRequest { url: harness.store.origin().into(), mode: Mode::Apply },
            &mut |event| {
                if let Progress::Store(StoreStep::SignIn { url }) = event {
                    sign_in = Some(url.to_string());
                }
            },
        )
        .unwrap();
    let receipt = outcome.result;
    assert_eq!(receipt.store, harness.store.origin());
    assert_eq!(receipt.account.as_ref().map(|account| account.email.as_str()), Some(ADMIN));
    assert!(receipt.default);

    let authorize = harness.store.requests_to("GET", "/api/auth/oauth2/authorize").remove(0);
    assert_eq!(authorize.param("code_challenge_method"), Some("S256"));
    assert!(sign_in.unwrap().contains("code_challenge="));
    let saved = harness.secrets.get(harness.store.origin()).expect("a saved login");
    assert!(harness.store.state().accepts(saved["accessToken"].as_str().unwrap()));
    assert!(harness.store.state().accepts(saved["refreshToken"].as_str().unwrap()));
    let connections =
        std::fs::read_to_string(harness.dir.path().join("config/store.json")).unwrap();
    let connections: Value = serde_json::from_str(&connections).unwrap();
    assert_eq!(connections["default"], harness.store.origin());
    for secret in harness.store.state().secrets.clone() {
        assert!(!connections.to_string().contains(&secret), "store.json holds a credential");
    }
}

#[test]
fn an_answer_to_another_sign_in_or_from_another_issuer_saves_nothing() {
    for sign_in in [SignIn::OtherState, SignIn::OtherIssuer, SignIn::Deny] {
        let harness = Harness::new();
        harness.store.state().faults.sign_in = sign_in;
        let error = harness
            .client()
            .store_login(
                StoreLoginRequest { url: harness.store.origin().into(), mode: Mode::Apply },
                &mut |_| {},
            )
            .unwrap_err();
        assert_eq!(error.kind, ErrorKind::Unauthenticated, "{sign_in:?}: {error:?}");
        assert!(harness.secrets.get(harness.store.origin()).is_none(), "{sign_in:?}");
        assert!(!harness.dir.path().join("config/store.json").exists(), "{sign_in:?}");
        assert!(harness.store.requests_to("POST", "/api/auth/oauth2/token").is_empty());
    }
}

#[test]
fn an_expired_login_is_refreshed_and_the_rotated_tokens_are_saved() {
    let harness = Harness::new();
    let old = harness.save_login(0);
    harness.store.state().expire(&old.access);
    let apps = harness
        .client()
        .store_apps(StoreAppsRequest { store: None, limit: 50, cursor: None }, &mut |_| {})
        .unwrap()
        .result;
    assert_eq!(apps.items.len(), 1);

    let refresh = harness.store.requests_to("POST", "/api/auth/oauth2/token").remove(0).form();
    assert_eq!(refresh["grant_type"], "refresh_token");
    assert_eq!(refresh["refresh_token"], old.refresh);
    let saved = harness.secrets.get(harness.store.origin()).unwrap();
    let access = saved["accessToken"].as_str().unwrap();
    assert_ne!(access, old.access);
    assert_ne!(saved["refreshToken"], old.refresh.as_str(), "the rotated refresh token is kept");
    let listed = harness.store.requests_to("GET", "/api/apps").remove(0);
    assert_eq!(listed.bearer(), Some(access));
}

#[test]
fn a_refused_refresh_is_unauthenticated_and_says_to_log_in_again() {
    let harness = Harness::new();
    harness.save_login(0);
    harness.store.state().faults.refuse_refresh = true;
    let error = harness
        .client()
        .store_apps(StoreAppsRequest { store: None, limit: 50, cursor: None }, &mut |_| {})
        .unwrap_err();
    assert_eq!(error.kind, ErrorKind::Unauthenticated, "{error:?}");
    assert!(
        error.recovery.contains(&Recovery::StoreLogin(harness.store.origin().into())),
        "{error:?}"
    );
    assert!(harness.store.requests_to("GET", "/api/apps").is_empty());
}

#[test]
fn logout_forgets_the_login_even_when_the_store_cannot_confirm_the_revocation() {
    let harness = Harness::new();
    harness.save_login(u64::MAX / 2);
    harness.store.state().faults.down = true;
    let outcome = harness
        .client()
        .store_logout(StoreLogoutRequest { store: None, mode: Mode::Apply }, &mut |_| {})
        .unwrap();
    assert_eq!(outcome.result.revocation, "unconfirmed");
    assert!(outcome.result.revocation_problem.is_some());
    assert!(outcome.result.secret_deleted && outcome.result.connection_removed);
    assert!(harness.secrets.get(harness.store.origin()).is_none());
    assert_eq!(outcome.warnings.len(), 1);
}

#[test]
fn an_interrupted_upload_resumes_without_resending_the_parts_the_store_has() {
    let harness = Harness::new();
    harness.save_login(u64::MAX / 2);
    let ipa = harness.ipa("1800000000");
    harness.store.state().faults.failing_parts.insert(2, 4);
    let error = harness.publish(&ipa, None, &mut Vec::new()).unwrap_err();
    assert_eq!(error.kind, ErrorKind::Unavailable, "{error:?}");
    assert_eq!(harness.part_puts(1), 1);
    assert_eq!(harness.artifacts(), 1, "nothing was published");

    let receipt = harness.publish(&ipa, None, &mut Vec::new()).unwrap();
    assert_eq!(receipt.outcome.as_deref(), Some("published"));
    assert_eq!(harness.part_puts(1), 1, "part 1 was not sent again");
    assert_eq!(harness.store.state().uploads.len(), 1, "the second run found the first upload");
}

#[test]
fn a_part_that_fails_once_is_sent_again() {
    let harness = Harness::new();
    harness.save_login(u64::MAX / 2);
    harness.store.state().faults.failing_parts.insert(2, 1);
    let mut steps = Vec::new();
    let receipt = harness.publish(&harness.ipa("1800000000"), None, &mut steps).unwrap();
    assert_eq!(receipt.outcome.as_deref(), Some("published"));
    assert_eq!(harness.part_puts(2), 2);
    assert!(steps.iter().any(|step| step.starts_with("Retry { part: 2, attempt: 1")), "{steps:?}");
}

#[test]
fn a_part_the_store_is_still_writing_is_sent_again_after_the_pause_it_asks_for() {
    let harness = Harness::new();
    harness.save_login(u64::MAX / 2);
    harness.store.state().faults.parts_in_progress.insert(2, 1);
    let started = Instant::now();
    let mut steps = Vec::new();
    let receipt = harness.publish(&harness.ipa("1800000000"), None, &mut steps).unwrap();
    assert_eq!(receipt.outcome.as_deref(), Some("published"));
    assert_eq!(harness.part_puts(2), 2);
    let asked = PART_IN_PROGRESS_RETRY_AFTER.parse().unwrap();
    assert!(started.elapsed() >= Duration::from_secs(asked), "pkg did not wait as asked");
    assert!(steps.iter().any(|step| step.starts_with("Retry { part: 2, attempt: 1")), "{steps:?}");
}

#[test]
fn a_lost_publication_answer_is_resolved_by_reading_the_upload_not_by_publishing_again() {
    let harness = Harness::new();
    harness.save_login(u64::MAX / 2);
    harness.store.state().faults.lost_publications = 1;
    let receipt = harness.publish(&harness.ipa("1800000000"), None, &mut Vec::new()).unwrap();
    assert_eq!(receipt.outcome.as_deref(), Some("published"));
    assert_eq!(receipt.current.selected, Some(true));
    assert_eq!(receipt.notifications.as_ref().map(|n| n.state.as_str()), Some("unknown"));
    assert_eq!(harness.artifacts(), 2, "one new build");
    assert_eq!(harness.store.state().notifications.len(), 1, "notified once");
    let order: Vec<String> = harness
        .store
        .requests()
        .iter()
        .filter(|request| {
            request.path.starts_with("/api/uploads/") && !request.path.contains("/parts/")
        })
        .filter(|request| !request.path.ends_with("/artwork"))
        .map(|request| format!("{} {}", request.method, request.path.rsplit('/').next().unwrap()))
        .collect();
    let upload = order[1].rsplit(' ').next().unwrap().to_string();
    assert_eq!(order, ["POST publication", format!("GET {upload}").as_str(), "POST publication"]);
}

#[test]
fn a_current_build_that_changed_publishes_nothing_until_the_same_bytes_are_published_against_it() {
    let harness = Harness::new();
    harness.save_login(u64::MAX / 2);
    let ipa = harness.ipa("1800000000");
    harness.store.state().faults.concurrent_release = Some(("1.2".into(), "1700000500".into()));
    let error = harness.publish(&ipa, None, &mut Vec::new()).unwrap_err();
    assert_eq!(error.kind, ErrorKind::Conflict, "{error:?}");
    let concurrent = harness.store.state().app(&harness.boxie).unwrap().current.clone().unwrap();
    assert_ne!(concurrent, harness.current);
    assert_eq!(error.details.current_artifact, Some(Some(concurrent.clone())));
    assert_eq!(error.details.path.as_deref(), Some(ipa.as_path()));
    assert!(error.recovery.contains(&Recovery::PublishIpa {
        ipa: ipa.clone(),
        expect_current: Some(concurrent.clone()),
    }));
    assert_eq!(harness.artifacts(), 2, "only the other publisher's build");
    assert!(harness.store.state().notifications.is_empty());
    let parts = harness.store.requests_to("PUT", "/api/uploads/").len();

    let receipt = harness
        .publish(&ipa, Some(ExpectedCurrent::Artifact(concurrent.clone())), &mut Vec::new())
        .unwrap();
    assert_eq!(receipt.outcome.as_deref(), Some("published"));
    assert_eq!(receipt.current.expected.as_deref(), Some(concurrent.as_str()));
    let published =
        harness.store.state().app(&harness.boxie).unwrap().artifacts.last().unwrap().clone();
    assert_eq!(
        Some(published.sha256.as_str()),
        receipt.artifact.as_ref().map(|a| a.sha256.as_str())
    );
    let resent = harness.store.requests_to("PUT", "/api/uploads/").len() - parts;
    assert!(resent <= 1, "only the artwork may be sent again, not the IPA's parts");
}
