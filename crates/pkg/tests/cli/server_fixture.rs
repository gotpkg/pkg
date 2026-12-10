//! The server side of the process tests' fixture: a fake server pkg is logged in to, a fake browser,
//! and fake `xcodebuild`, `codesign`, `security`, and `tuist` first on `PATH`, which log their
//! arguments and environment. `pkg server` runs end to end without Apple's tools, a real browser,
//! or the machine's credential store.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};

use crate::fake_server::{self, DEVICE, FakeServer, Response, Tokens};
use crate::ipa_fixture::IpaFixture;
use crate::support::{Fixture, Outcome};

pub(crate) const ADMIN: &str = "mark@example.com";
pub(crate) const MEMBER: &str = "noah@example.com";
pub(crate) const INVITED: &str = "sam@example.com";
pub(crate) const TEAM: &str = "ABCDE12345";
pub(crate) const BOXIE: &str = "com.example.boxie";
pub(crate) const WIDGET: &str = "com.example.boxie.widget";
pub(crate) const NOTES: &str = "com.example.notes";
/// The member's device, which the seeded builds do not cover.
pub(crate) const NEW_DEVICE: &str = "00008120-001A2B3C4D5E6F70";
/// Boxie's current build in the seeded server, version 1.2.
pub(crate) const CURRENT_BUILD: &str = "1700000000";
/// The build of the seeded `Boxie.ipa`, version 1.2.
pub(crate) const IPA_BUILD: &str = "1800000000";
/// The seeded custom group: the member is in it, and it is the only group that may download Notes.
pub(crate) const FAMILY: &str = "Family";
/// The address the registry's examples name; tests run them against the fake server instead.
pub(crate) const SERVER_EXAMPLE: &str = "https://server.example.com";
/// The seeded `pkg-server.toml`.
pub(crate) const PROJECT: &str =
    "workspace = \"Boxie.xcworkspace\"\nscheme = \"Boxie\"\nteam = \"ABCDE12345\"\n";

/// A stand-in for xcodebuild. It logs each call and its environment, answers
/// `-showBuildSettings` from `build-settings.json`, and archives and exports the fixture app the
/// fake server's `/_fixture/` routes build at the build number pkg passes, or the one in
/// `archived-build`. A file `fail-<action>` makes that action fail, printing the file's contents
/// as Xcode's output when it has any.
const XCODEBUILD: &str = r#"#!/bin/sh
tools='@TOOLS@'
fixtures='@SERVER@/_fixture'
curl='@CURL@'
printf 'xcodebuild %s\n' "$*" >> "$tools/calls"
{ echo "== xcodebuild $1"; env; } >> "$tools/env"
action=$1
if [ -f "$tools/fail-$action" ]; then
  if [ -s "$tools/fail-$action" ]; then cat "$tools/fail-$action" >&2; else echo "xcodebuild: $action failed" >&2; fi
  exit 65
fi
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

/// A stand-in for codesign. It logs each call and its environment, and acts by what the call
/// asks: `--extract-certificates=<prefix>` writes `certificate.der` as `<prefix>0`; `-d
/// --entitlements` prints entitlements naming the bundle; `--sign` copies the entitlements file it
/// is given to `signed-<bundle>.entitlements` and rewrites the bundle's signature; `--verify`
/// succeeds. A file `fail-codesign` fails every call, `fail-codesign-<action>` (`sign`, `verify`,
/// `entitlements`, `extract-certificates`) only that action, and `fail-codesign-<action>-<bundle>`
/// only that action on the bundle with that file name, such as `Notes.app`.
const CODESIGN: &str = r#"#!/bin/sh
tools='@TOOLS@'
printf 'codesign %s\n' "$*" >> "$tools/calls"
{ echo "== codesign"; env; } >> "$tools/env"
if [ -f "$tools/fail-codesign" ]; then echo "codesign: failed" >&2; exit 1; fi
action=other
for argument in "$@"; do
  case "$argument" in
    --verify) action=verify;;
    --sign) action=sign;;
    --extract-certificates=*) action=extract-certificates; prefix=${argument#--extract-certificates=};;
    --entitlements) [ "$action" = other ] && action=entitlements;;
  esac
done
for bundle; do :; done
name=$(basename "$bundle")
if [ -f "$tools/fail-codesign-$action" ] || [ -f "$tools/fail-codesign-$action-$name" ]; then
  echo "codesign: $action failed for $name" >&2; exit 1
fi
case "$action" in
  extract-certificates) cp "$tools/certificate.der" "${prefix}0";;
  entitlements)
    printf '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n\t<key>application-identifier</key>\n\t<string>ABCDE12345.%s</string>\n</dict>\n</plist>\n' "$name";;
  sign)
    while [ $# -gt 0 ]; do
      if [ "$1" = --entitlements ]; then cp "$2" "$tools/signed-$name.entitlements"; fi
      shift
    done
    mkdir -p "$bundle/_CodeSignature"
    printf 'signed again\n' > "$bundle/_CodeSignature/CodeResources";;
esac
"#;

/// A stand-in for security. It logs each call and its environment; `find-identity` prints the
/// file `identities`. A file `fail-security` fails every call, and `fail-security-<command>` only
/// that command.
const SECURITY: &str = r#"#!/bin/sh
tools='@TOOLS@'
printf 'security %s\n' "$*" >> "$tools/calls"
{ echo "== security"; env; } >> "$tools/env"
if [ -f "$tools/fail-security" ] || [ -f "$tools/fail-security-$1" ]; then
  echo "security: $1 failed" >&2; exit 1
fi
if [ "$1" = find-identity ]; then cat "$tools/identities"; fi
"#;

/// The certificate the fake codesign extracts from every app, and the SHA-1 the Keychain names the
/// identity it belongs to by.
pub(crate) const CERTIFICATE: &[u8] = b"fake Apple Development certificate for ABCDE12345";
pub(crate) const IDENTITY: &str = "F0D531C3D62B8F968C5B8A59FEF91679395C4421";
pub(crate) const IDENTITY_NAME: &str = "Apple Development: Mark Example (ABCDE12345)";

/// `security find-identity -v -p codesigning`'s answer for a Keychain with these identities, each
/// its SHA-1 and name.
pub(crate) fn identities(identities: &[(&str, &str)]) -> String {
    let mut text = String::new();
    for (index, (hash, name)) in identities.iter().enumerate() {
        text.push_str(&format!("  {}) {hash} \"{name}\"\n", index + 1));
    }
    text.push_str(&format!("     {} valid identities found\n", identities.len()));
    text
}

/// The seeded current Boxie 1.2, with its widget extension.
pub(crate) fn boxie_ipa() -> IpaFixture {
    IpaFixture::new(CURRENT_BUILD).extension("BoxieWidget", WIDGET)
}

/// The seeded current Notes 2.0.
pub(crate) fn notes_ipa() -> IpaFixture {
    IpaFixture {
        bundle_id: NOTES.into(),
        name: "Notes".into(),
        version: "2.0".into(),
        ..IpaFixture::new("1700000000")
    }
}

/// A fixture's fake server, and the app its fake xcodebuild builds.
pub(crate) struct ServerSide {
    server: FakeServer,
    app: Arc<Mutex<IpaFixture>>,
}

impl ServerSide {
    /// Starts an empty server and writes the fake browser and tools into the fixture's `tools/`.
    pub(crate) fn start(fixture: &Fixture) -> ServerSide {
        let server = FakeServer::start();
        let app = Arc::new(Mutex::new(IpaFixture::new("1")));
        let built = Arc::clone(&app);
        server.serve_fixtures(Box::new(move |request| {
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
        fake_server::write_browser(&tools.join("browser"), &tools.join("opened"));
        let fill = |script: &str, name: &str| {
            script
                .replace("@TOOLS@", &tools.display().to_string())
                .replace("@SERVER@", server.origin())
                .replace("@CURL@", &fake_server::curl().display().to_string())
                .replace("@NAME@", name)
        };
        fake_server::write_script(&tools.join("xcodebuild"), &fill(XCODEBUILD, "xcodebuild"));
        fake_server::write_script(&tools.join("codesign"), &fill(CODESIGN, "codesign"));
        fake_server::write_script(&tools.join("security"), &fill(SECURITY, "security"));
        fake_server::write_script(&tools.join("tuist"), &fill(TOOL, "tuist"));
        std::fs::write(tools.join("certificate.der"), CERTIFICATE).expect("the certificate");
        std::fs::write(tools.join("identities"), identities(&[(IDENTITY, IDENTITY_NAME)]))
            .expect("the Keychain's identities");
        std::fs::write(tools.join("build-settings.json"), build_settings(None))
            .expect("the build settings");
        server.state().profile_certificates = vec![CERTIFICATE.to_vec()];
        ServerSide { server, app }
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
    pub(crate) fn server(&self) -> &FakeServer {
        &self.server_side().server
    }

    /// What `seeded` adds: a server with an administrator (who is logged in, and whose server is
    /// the default), a member, an invited address, Boxie 1.1 and 1.2 (current, with a widget
    /// extension) for All members and Notes 2.0 for the group [`FAMILY`] alone, which lists the
    /// member, whose current IPAs can be downloaded, the administrator's enabled [`DEVICE`], which
    /// every build covers, and the member's enabled [`NEW_DEVICE`], which none does, and two
    /// members subscribed to notifications; `pkg-server.toml` for Boxie and `Boxie.ipa` at
    /// [`IPA_BUILD`] in the directory pkg runs in.
    pub(crate) fn seed_server(&self) {
        let server = self.server();
        {
            let mut state = server.state();
            state.add_member(ADMIN, "administrator", "active");
            state.add_member(MEMBER, "member", "active");
            state.add_member(INVITED, "member", "invited");
            state.sign_in_as = ADMIN.into();
            state.subscribers = 2;
            let boxie = state.add_app(TEAM, BOXIE, "Boxie");
            state.add_release(&boxie, "1.1", "1690000000");
            let current = state.add_release(&boxie, "1.2", CURRENT_BUILD);
            state.attach_ipa(&current, boxie_ipa().bytes(), &[WIDGET]);
            let notes = state.add_app(TEAM, NOTES, "Notes");
            let current = state.add_release(&notes, "2.0", "1700000000");
            state.attach_ipa(&current, notes_ipa().bytes(), &[]);
            let family = state.add_group(FAMILY, Some("Everyone at home"));
            state.add_to_group(&family, MEMBER);
            state.apps.iter_mut().find(|app| app.id == notes).expect("Notes").groups = vec![family];
            state.add_device(ADMIN, DEVICE, "Mark's iPhone", "enabled");
            state.add_device(MEMBER, NEW_DEVICE, "Noah's iPhone", "enabled");
        }
        self.save_login(server, ADMIN, true);
        std::fs::write(self.path("pkg-server.toml"), PROJECT).expect("pkg-server.toml");
        IpaFixture::new(IPA_BUILD).write(&self.path("Boxie.ipa"));
    }

    /// Saves a login to `server` as `email`, as `pkg server login` leaves it: tokens valid for an
    /// hour in the test credential store, and the connection in `servers.json`, as the default
    /// when `default`.
    pub(crate) fn save_login(&self, server: &FakeServer, email: &str, default: bool) -> Tokens {
        let (tokens, role) = {
            let mut state = server.state();
            let role = state.member(email).map(|member| member.role.clone()).unwrap_or_default();
            (state.log_in(email), role)
        };
        self.save_tokens(server.origin(), &tokens, now() + 3600);
        let mut connections =
            self.servers_json().unwrap_or_else(|| json!({ "default": null, "connections": [] }));
        connections["connections"].as_array_mut().expect("connections").push(json!({
            "origin": server.origin(), "email": email, "role": role,
        }));
        if default {
            connections["default"] = json!(server.origin());
        }
        let path = self.servers_json_path();
        std::fs::create_dir_all(path.parent().expect("a directory")).expect("pkg's config");
        std::fs::write(path, connections.to_string()).expect("servers.json");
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

    pub(crate) fn servers_json_path(&self) -> PathBuf {
        self.home().join(".config/pkg/servers.json")
    }

    /// `servers.json`, if pkg or the test wrote one.
    pub(crate) fn servers_json(&self) -> Option<Value> {
        let text = std::fs::read_to_string(self.servers_json_path()).ok()?;
        Some(serde_json::from_str(&text).expect("servers.json is JSON"))
    }

    /// `args` with the registry examples' server address replaced by the fake server's.
    pub(crate) fn server_args(&self, args: &[&str]) -> Vec<String> {
        args.iter()
            .map(|arg| {
                if *arg == SERVER_EXAMPLE {
                    self.server().origin().to_string()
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
        change(&mut self.server_side().app.lock().unwrap_or_else(PoisonError::into_inner));
    }

    /// Makes the fake `tool` fail; `archive` and `-exportArchive` for xcodebuild's actions.
    pub(crate) fn fail_tool(&self, tool: &str) {
        std::fs::write(self.path(&format!("tools/fail-{tool}")), "").expect("the failure");
    }

    /// Fails the test when anything pkg printed holds a credential, code, or invitation link the
    /// server handed out.
    pub(crate) fn assert_keeps_secrets(&self, outcome: &Outcome) {
        for secret in self.server().state().secrets.clone() {
            assert!(
                !outcome.stdout.contains(&secret) && !outcome.stderr.contains(&secret),
                "pkg printed {secret}:\nstdout: {}\nstderr: {}",
                outcome.stdout,
                outcome.stderr
            );
        }
    }
}
