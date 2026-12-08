//! The store side of the process tests' fixture: a fake store pkg is logged in to, a fake browser,
//! and fake `xcodebuild`, `codesign`, `security`, and `tuist` first on `PATH`, which log their
//! arguments and environment. `pkg store` runs end to end without Apple's tools, a real browser,
//! or the machine's credential store.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};

use crate::fake_store::{self, FakeStore, Response, Tokens};
use crate::ipa_fixture::IpaFixture;
use crate::support::{Fixture, Outcome};

pub(crate) const STORE_NAME: &str = "Tailstore";
pub(crate) const ADMIN: &str = "mark@example.com";
pub(crate) const MEMBER: &str = "noah@example.com";
pub(crate) const INVITED: &str = "sam@example.com";
pub(crate) const TEAM: &str = "ABCDE12345";
pub(crate) const BOXIE: &str = "com.example.boxie";
/// Boxie's current build in the seeded store, version 1.2.
pub(crate) const CURRENT_BUILD: &str = "1700000000";
/// The build of the seeded `Boxie.ipa`, version 1.2.
pub(crate) const IPA_BUILD: &str = "1800000000";
/// The address the registry's examples name; tests run them against the fake store instead.
pub(crate) const STORE_EXAMPLE: &str = "https://store.example.com";
/// The seeded `pkg-store.toml`.
pub(crate) const PROJECT: &str =
    "workspace = \"Boxie.xcworkspace\"\nscheme = \"Boxie\"\nteam = \"ABCDE12345\"\n";

/// A stand-in for xcodebuild. It logs each call and its environment, answers
/// `-showBuildSettings` from `build-settings.json`, and archives and exports the fixture app the
/// fake store's `/_fixture/` routes build at the build number pkg passes, or the one in
/// `archived-build`. A file `fail-<action>` makes that action fail.
const XCODEBUILD: &str = r#"#!/bin/sh
tools='@TOOLS@'
fixtures='@STORE@/_fixture'
curl='@CURL@'
printf 'xcodebuild %s\n' "$*" >> "$tools/calls"
{ echo "== xcodebuild $1"; env; } >> "$tools/env"
action=$1
if [ -f "$tools/fail-$action" ]; then echo "xcodebuild: $action failed" >&2; exit 65; fi
while [ $# -gt 0 ]; do
  case "$1" in
    -archivePath) archive=$2; shift;;
    -exportPath) export=$2; shift;;
    -exportOptionsPlist) options=$2; shift;;
    CURRENT_PROJECT_VERSION=*) build=${1#CURRENT_PROJECT_VERSION=};;
  esac
  shift
done
case "$action" in
  -showBuildSettings) cat "$tools/build-settings.json";;
  archive)
    [ -f "$tools/archived-build" ] && build=$(cat "$tools/archived-build")
    app="$archive/Products/Applications/Boxie.app"
    mkdir -p "$app"
    printf '%s' "$build" > "$archive/build"
    "$curl" -fsS "$fixtures/Info.plist?build=$build" -o "$app/Info.plist" &&
      "$curl" -fsS "$fixtures/executable" -o "$app/Boxie";;
  -exportArchive)
    cp "$options" "$tools/ExportOptions.plist"
    mkdir -p "$export"
    "$curl" -fsS "$fixtures/app.ipa?build=$(cat "$archive/build")" -o "$export/Boxie.ipa";;
  *) echo "fake xcodebuild cannot $action" >&2; exit 64;;
esac
"#;

/// A stand-in for another tool: it logs the call and its environment, and fails when a file
/// `fail-<name>` exists.
const TOOL: &str = r#"#!/bin/sh
tools='@TOOLS@'
printf '@NAME@ %s\n' "$*" >> "$tools/calls"
{ echo "== @NAME@"; env; } >> "$tools/env"
if [ -f "$tools/fail-@NAME@" ]; then echo "@NAME@: failed" >&2; exit 1; fi
"#;

/// A fixture's fake store, and the app its fake xcodebuild builds.
pub(crate) struct StoreSide {
    store: FakeStore,
    app: Arc<Mutex<IpaFixture>>,
}

impl StoreSide {
    /// Starts an empty store and writes the fake browser and tools into the fixture's `tools/`.
    pub(crate) fn start(fixture: &Fixture) -> StoreSide {
        let store = FakeStore::start(STORE_NAME);
        let app = Arc::new(Mutex::new(IpaFixture::new("1")));
        let built = Arc::clone(&app);
        store.serve_fixtures(Box::new(move |request| {
            let mut app = built.lock().unwrap_or_else(PoisonError::into_inner).clone();
            if let Some(build) = request.param("build") {
                app.build = build.into();
            }
            let bytes = match request.path.as_str() {
                "/_fixture/Info.plist" => app.info_plist_xml(),
                "/_fixture/executable" => app.executable(),
                "/_fixture/app.ipa" => app.bytes(),
                _ => return None,
            };
            Some(Response::bytes("application/octet-stream", bytes))
        }));
        let tools = fixture.path("tools");
        fake_store::write_browser(&tools.join("browser"), &tools.join("opened"));
        let fill = |script: &str, name: &str| {
            script
                .replace("@TOOLS@", &tools.display().to_string())
                .replace("@STORE@", store.origin())
                .replace("@CURL@", &fake_store::curl().display().to_string())
                .replace("@NAME@", name)
        };
        fake_store::write_script(&tools.join("xcodebuild"), &fill(XCODEBUILD, "xcodebuild"));
        for name in ["codesign", "security", "tuist"] {
            fake_store::write_script(&tools.join(name), &fill(TOOL, name));
        }
        std::fs::write(tools.join("build-settings.json"), build_settings(None))
            .expect("the build settings");
        StoreSide { store, app }
    }
}

/// `xcodebuild -showBuildSettings -json` for Boxie 1.2, signed with `entitlements` when given.
pub(crate) fn build_settings(entitlements: Option<&Path>) -> String {
    let mut settings = json!({
        "WRAPPER_EXTENSION": "app",
        "PRODUCT_BUNDLE_IDENTIFIER": BOXIE,
        "MARKETING_VERSION": "1.2",
    });
    if let Some(entitlements) = entitlements {
        settings["CODE_SIGN_ENTITLEMENTS"] = json!(entitlements);
    }
    json!([
        { "target": "BoxieWidget", "buildSettings": { "WRAPPER_EXTENSION": "appex", "PRODUCT_BUNDLE_IDENTIFIER": "com.example.boxie.widget" } },
        { "target": "Boxie", "buildSettings": settings },
    ])
    .to_string()
}

pub(crate) fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |elapsed| elapsed.as_secs())
}

impl Fixture {
    pub(crate) fn store(&self) -> &FakeStore {
        &self.store_side().store
    }

    /// What `seeded` adds: a store with an administrator (who is logged in, and whose store is
    /// the default), a member, an invited address, Boxie 1.1 and 1.2 (current) and Notes 2.0,
    /// and two members subscribed to notifications; `pkg-store.toml` for Boxie and `Boxie.ipa`
    /// at [`IPA_BUILD`] in the directory pkg runs in.
    pub(crate) fn seed_store(&self) {
        let store = self.store();
        {
            let mut state = store.state();
            state.add_member(ADMIN, "administrator", "active");
            state.add_member(MEMBER, "member", "active");
            state.add_member(INVITED, "member", "invited");
            state.sign_in_as = ADMIN.into();
            state.subscribers = 2;
            let boxie = state.add_app(TEAM, BOXIE, "Boxie");
            state.add_release(&boxie, "1.1", "1690000000");
            state.add_release(&boxie, "1.2", CURRENT_BUILD);
            let notes = state.add_app(TEAM, "com.example.notes", "Notes");
            state.add_release(&notes, "2.0", "1700000000");
        }
        self.save_login(store, ADMIN, true);
        std::fs::write(self.path("pkg-store.toml"), PROJECT).expect("pkg-store.toml");
        IpaFixture::new(IPA_BUILD).write(&self.path("Boxie.ipa"));
    }

    /// Saves a login to `store` as `email`, as `pkg store login` leaves it: tokens valid for an
    /// hour in the test credential store, and the connection in `store.json`, as the default
    /// when `default`.
    pub(crate) fn save_login(&self, store: &FakeStore, email: &str, default: bool) -> Tokens {
        let (tokens, role) = {
            let mut state = store.state();
            let role = state.member(email).map(|member| member.role.clone()).unwrap_or_default();
            (state.log_in(email), role)
        };
        self.save_tokens(store.origin(), &tokens, now() + 3600);
        let mut connections =
            self.store_json().unwrap_or_else(|| json!({ "default": null, "connections": [] }));
        let name = store.state().name.clone();
        connections["connections"].as_array_mut().expect("connections").push(json!({
            "origin": store.origin(), "name": name, "email": email, "role": role,
        }));
        if default {
            connections["default"] = json!(store.origin());
        }
        let path = self.store_json_path();
        std::fs::create_dir_all(path.parent().expect("a directory")).expect("pkg's config");
        std::fs::write(path, connections.to_string()).expect("store.json");
        tokens
    }

    /// Writes tokens the way the test credential store keeps them: one file per origin.
    pub(crate) fn save_tokens(&self, origin: &str, tokens: &Tokens, expires_at: u64) {
        let secret = json!({
            "accessToken": tokens.access,
            "refreshToken": tokens.refresh,
            "expiresAt": expires_at,
        });
        std::fs::create_dir_all(self.path("credentials")).expect("the credential store");
        std::fs::write(self.credential(origin), secret.to_string()).expect("a saved login");
    }

    /// The tokens saved for `origin`, if any.
    pub(crate) fn saved_tokens(&self, origin: &str) -> Option<Value> {
        let text = std::fs::read_to_string(self.credential(origin)).ok()?;
        Some(serde_json::from_str(&text).expect("a saved login pkg wrote"))
    }

    fn credential(&self, origin: &str) -> PathBuf {
        let name: String =
            origin.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '_' }).collect();
        self.path("credentials").join(name)
    }

    pub(crate) fn store_json_path(&self) -> PathBuf {
        self.home().join(".config/pkg/store.json")
    }

    /// `store.json`, if pkg or the test wrote one.
    pub(crate) fn store_json(&self) -> Option<Value> {
        let text = std::fs::read_to_string(self.store_json_path()).ok()?;
        Some(serde_json::from_str(&text).expect("store.json is JSON"))
    }

    /// `args` with the registry examples' store address replaced by the fake store's.
    pub(crate) fn store_args(&self, args: &[&str]) -> Vec<String> {
        args.iter()
            .map(|arg| {
                if *arg == STORE_EXAMPLE {
                    self.store().origin().to_string()
                } else {
                    (*arg).to_string()
                }
            })
            .collect()
    }

    /// The fake tools' calls, each `<tool> <arguments>`.
    pub(crate) fn tool_calls(&self) -> Vec<String> {
        std::fs::read_to_string(self.path("tools/calls"))
            .unwrap_or_default()
            .lines()
            .map(str::to_string)
            .collect()
    }

    /// Every environment the fake tools ran with.
    pub(crate) fn tool_env(&self) -> String {
        std::fs::read_to_string(self.path("tools/env")).unwrap_or_default()
    }

    /// The addresses the fake browser was asked to open.
    pub(crate) fn opened(&self) -> Vec<String> {
        std::fs::read_to_string(self.path("tools/opened"))
            .unwrap_or_default()
            .lines()
            .map(str::to_string)
            .collect()
    }

    /// Changes the app the fake xcodebuild archives and exports.
    pub(crate) fn change_app(&self, change: impl FnOnce(&mut IpaFixture)) {
        change(&mut self.store_side().app.lock().unwrap_or_else(PoisonError::into_inner));
    }

    /// Makes the fake `tool` fail; `archive` and `-exportArchive` for xcodebuild's actions.
    pub(crate) fn fail_tool(&self, tool: &str) {
        std::fs::write(self.path(&format!("tools/fail-{tool}")), "").expect("the failure");
    }

    /// Fails the test when anything pkg printed holds a credential, code, or invitation link the
    /// store handed out.
    pub(crate) fn assert_keeps_secrets(&self, outcome: &Outcome) {
        for secret in self.store().state().secrets.clone() {
            assert!(
                !outcome.stdout.contains(&secret) && !outcome.stderr.contains(&secret),
                "pkg printed {secret}:\nstdout: {}\nstderr: {}",
                outcome.stdout,
                outcome.stderr
            );
        }
    }
}
