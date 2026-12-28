//! A fake pkg server on 127.0.0.1 that keeps its logins, allow list, catalog, and
//! uploads in memory, answers the server protocol 1 operations pkg calls in the shapes
//! `services/api/openapi.canonical.json` gives them, and records every request, so a test can
//! check what pkg did and did not do. [`Faults`] make it refuse, fail, or go quiet on cue.
//!
//! Shared by pkg-core's server tests and pkg's process tests (`#[path]`).

mod catalog;
mod groups;
mod http;
mod oauth;
pub(crate) mod provisioning;
mod publishing;

use std::collections::{BTreeMap, HashMap};
use std::net::TcpListener;
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use serde_json::{Value, json};

pub(crate) use self::http::{Request, Response};
pub(crate) use self::provisioning::Device;

/// The size of every upload part but the last: small, so a fixture IPA takes several parts.
pub(crate) const PART_SIZE: u64 = 1024;
/// The seconds `upload.part-in-progress` asks a client to wait: shorter than the real server's 5,
/// so tests stay quick and can still tell that pkg waited.
pub(crate) const PART_IN_PROGRESS_RETRY_AFTER: &str = "1";
/// When every seeded release was published and its profile expires.
pub(crate) const PUBLISHED_AT: &str = "2026-11-20T10:00:00Z";
pub(crate) const PROFILE_EXPIRES_AT: &str = "2027-11-20T10:00:00Z";
/// The device every build's profile covers.
pub(crate) const DEVICE: &str = "00008110-000A1B2C3D4E5F6A";
/// The built-in group's ID.
pub(crate) const ALL_MEMBERS: &str = "all-members";

/// Answers the requests under `/_fixture/`, which the server does not record: a test's way to
/// hand files to the fake tools pkg runs.
pub(crate) type FixtureRoutes = Box<dyn Fn(&Request) -> Option<Response> + Send>;

/// A running fake server.
pub(crate) struct FakeServer {
    origin: String,
    state: Arc<Mutex<State>>,
}

#[derive(Clone, Debug)]
pub(crate) struct Member {
    pub(crate) email: String,
    /// `member` or `administrator`.
    pub(crate) role: String,
    /// `invited`, `active`, or `disabled`.
    pub(crate) state: String,
    pub(crate) name: Option<String>,
}

#[derive(Clone, Debug)]
pub(crate) struct Artifact {
    pub(crate) id: String,
    pub(crate) version: String,
    pub(crate) build: String,
    pub(crate) sha256: String,
    pub(crate) size: u64,
    pub(crate) notes: String,
    /// The server's `Compatibility` object.
    pub(crate) compatibility: Value,
    /// How its compatibility differs from the build it replaced as current.
    pub(crate) changes: Value,
    /// The UDIDs its profiles list.
    pub(crate) provisioned: Vec<String>,
    /// The bundle identifiers of the app extensions in it.
    pub(crate) extensions: Vec<String>,
    /// Its IPA, for builds a test gave one; the others cannot be downloaded.
    pub(crate) ipa: Option<Vec<u8>>,
    /// The app's presence scheme, when this build registers it.
    pub(crate) presence_scheme: Option<String>,
}

#[derive(Clone, Debug)]
pub(crate) struct App {
    pub(crate) id: String,
    pub(crate) team_id: String,
    pub(crate) bundle_id: String,
    pub(crate) name: String,
    pub(crate) description: Option<String>,
    /// The current artifact's ID.
    pub(crate) current: Option<String>,
    pub(crate) artifacts: Vec<Artifact>,
    /// The IDs of the groups that may download it; `all-members` for everyone.
    pub(crate) groups: Vec<String>,
}

/// A custom group.
#[derive(Clone, Debug)]
pub(crate) struct Group {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) description: Option<String>,
    /// Its addresses.
    pub(crate) members: Vec<String>,
}

#[derive(Clone, Debug)]
pub(crate) struct Upload {
    pub(crate) id: String,
    pub(crate) key: String,
    pub(crate) sha256: String,
    pub(crate) size: u64,
    pub(crate) parts: BTreeMap<u64, Vec<u8>>,
    pub(crate) artwork: Option<Vec<u8>>,
    /// The publication receipt, once published.
    pub(crate) receipt: Option<Value>,
}

/// What the browser comes back with after the server's sign-in page.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum SignIn {
    /// The code, with the request's `state` and the server's issuer.
    #[default]
    Allow,
    /// An answer to some other sign-in.
    OtherState,
    /// An answer claiming another issuer.
    OtherIssuer,
    /// The person declined.
    Deny,
}

/// Ways the server misbehaves, each armed by a test.
#[derive(Debug, Default)]
pub(crate) struct Faults {
    /// Read every request and close the connection without answering.
    pub(crate) down: bool,
    pub(crate) sign_in: SignIn,
    pub(crate) refuse_refresh: bool,
    /// Answer revocation with 503.
    pub(crate) refuse_revocation: bool,
    /// Part number → how many more attempts at it get 503.
    pub(crate) failing_parts: HashMap<u64, u32>,
    /// Part number → how many more attempts at it get 409 `upload.part-in-progress`, as if an
    /// earlier request for the part were still being written.
    pub(crate) parts_in_progress: HashMap<u64, u32>,
    /// How many more publications are carried out but their answer lost.
    pub(crate) lost_publications: u32,
    /// A version and build another publisher makes current just before the next publication.
    pub(crate) concurrent_release: Option<(String, String)>,
    /// A version and build another publisher makes current just after the next preflight, as if
    /// it published while pkg was building.
    pub(crate) release_after_preflight: Option<(String, String)>,
    /// Why invitation emails cannot be sent.
    pub(crate) email_failure: Option<String>,
    /// Refuse to generate provisioning profiles, as a server without App Store Connect
    /// credentials does.
    pub(crate) provisioning_unconfigured: bool,
    /// Refuse the next re-provisioning with 409 `artifact.not-current`, as if the app's current
    /// build changed while pkg re-signed it.
    pub(crate) reprovision_conflict: bool,
    /// List All members as if it were a custom group, so that only the server's own refusal stops
    /// a client from naming it together with a custom group.
    pub(crate) all_members_listed_as_custom: bool,
    /// Answer the presence-scheme list with 404 `resource.not-found`, as a server from before it
    /// does.
    pub(crate) presence_schemes_unsupported: bool,
    /// Answer the presence-scheme list with this body instead of the server's own list.
    pub(crate) presence_schemes_answer: Option<Value>,
}

struct Grant {
    email: String,
    expired: bool,
    revoked: bool,
}

struct Code {
    challenge: String,
    redirect_uri: String,
    email: String,
}

/// Everything the server knows. Tests read and arrange it through [`FakeServer::state`].
pub(crate) struct State {
    origin: String,
    pub(crate) members: Vec<Member>,
    pub(crate) apps: Vec<App>,
    /// The custom groups; All members is implied.
    pub(crate) groups: Vec<Group>,
    /// The team and bundle identifier of the server's pkg app, which must keep All members.
    pub(crate) pkg_app: Option<(String, String)>,
    pub(crate) uploads: Vec<Upload>,
    /// The largest artwork the server accepts, in bytes, as its preflight reports.
    pub(crate) max_artwork_size: u64,
    pub(crate) devices: Vec<Device>,
    /// The UDIDs the profiles last generated for each artifact list, by artifact ID.
    pub(crate) profiles: HashMap<String, Vec<String>>,
    /// The certificates (DER) every generated profile lets sign.
    pub(crate) profile_certificates: Vec<Vec<u8>>,
    pub(crate) faults: Faults,
    /// Every request but `/_fixture/` ones, in arrival order.
    pub(crate) requests: Vec<Request>,
    /// Who signs in through the browser.
    pub(crate) sign_in_as: String,
    /// Members subscribed to update notifications.
    pub(crate) subscribers: u64,
    /// The addresses invitation emails went to.
    pub(crate) emails: Vec<String>,
    /// The artifacts notifications were queued for, with their recipients.
    pub(crate) notifications: Vec<(String, u64)>,
    /// Every credential, code, and invitation link the server handed out.
    pub(crate) secrets: Vec<String>,
    access: HashMap<String, Grant>,
    refresh: HashMap<String, String>,
    automation: HashMap<String, Option<Vec<String>>>,
    codes: HashMap<String, Code>,
    /// What each preflight said about the IPA with a digest: the server's stand-in for reading
    /// the uploaded IPA's metadata.
    preflights: HashMap<String, Value>,
    fixtures: Option<FixtureRoutes>,
    next: u64,
}

impl FakeServer {
    /// A server with no members, apps, or logins.
    pub(crate) fn start() -> FakeServer {
        let listener = TcpListener::bind("127.0.0.1:0").expect("a local port");
        let origin = format!("http://{}", listener.local_addr().expect("an address"));
        let state = Arc::new(Mutex::new(State {
            origin: origin.clone(),
            members: Vec::new(),
            apps: Vec::new(),
            groups: Vec::new(),
            pkg_app: None,
            uploads: Vec::new(),
            max_artwork_size: 1_000_000,
            devices: Vec::new(),
            profiles: HashMap::new(),
            profile_certificates: Vec::new(),
            faults: Faults::default(),
            requests: Vec::new(),
            sign_in_as: String::new(),
            subscribers: 0,
            emails: Vec::new(),
            notifications: Vec::new(),
            secrets: Vec::new(),
            access: HashMap::new(),
            refresh: HashMap::new(),
            automation: HashMap::new(),
            codes: HashMap::new(),
            preflights: HashMap::new(),
            fixtures: None,
            next: 0,
        }));
        let served = Arc::clone(&state);
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(stream) = stream else { continue };
                let state = Arc::clone(&served);
                std::thread::spawn(move || {
                    let Some(request) = http::read_request(&stream) else { return };
                    let answer = lock(&state).answer(request);
                    if let Some(response) = answer {
                        http::write_response(&stream, &response);
                    }
                });
            }
        });
        FakeServer { origin, state }
    }

    /// `http://127.0.0.1:<port>`.
    pub(crate) fn origin(&self) -> &str {
        &self.origin
    }

    pub(crate) fn state(&self) -> MutexGuard<'_, State> {
        lock(&self.state)
    }

    /// Every request so far but `/_fixture/` ones.
    pub(crate) fn requests(&self) -> Vec<Request> {
        self.state().requests.clone()
    }

    /// The requests that were `method` on a path starting with `prefix`.
    pub(crate) fn requests_to(&self, method: &str, prefix: &str) -> Vec<Request> {
        self.requests()
            .into_iter()
            .filter(|request| request.method == method && request.path.starts_with(prefix))
            .collect()
    }

    /// Lets `routes` answer `/_fixture/` requests.
    pub(crate) fn serve_fixtures(&self, routes: FixtureRoutes) {
        self.state().fixtures = Some(routes);
    }
}

fn lock(state: &Mutex<State>) -> MutexGuard<'_, State> {
    state.lock().unwrap_or_else(PoisonError::into_inner)
}

/// What a login hands out.
#[derive(Clone, Debug)]
pub(crate) struct Tokens {
    pub(crate) access: String,
    pub(crate) refresh: String,
}

impl State {
    pub(crate) fn origin(&self) -> &str {
        &self.origin
    }

    /// A fresh identifier such as `app-3`.
    fn id(&mut self, kind: &str) -> String {
        self.next += 1;
        format!("{kind}-{}", self.next)
    }

    /// A fresh secret such as `fake-access-3-…`, remembered so tests can look for leaks.
    fn secret(&mut self, kind: &str) -> String {
        self.next += 1;
        let secret = format!("fake-{kind}-{}-7Hq2xVb9", self.next);
        self.secrets.push(secret.clone());
        secret
    }

    pub(crate) fn add_member(&mut self, email: &str, role: &str, state: &str) {
        let name = (state != "invited").then(|| {
            let local = email.split('@').next().unwrap_or(email);
            let mut name = local.to_string();
            name[..1].make_ascii_uppercase();
            name
        });
        self.members.push(Member {
            email: email.into(),
            role: role.into(),
            state: state.into(),
            name,
        });
        self.members.sort_by(|left, right| left.email.cmp(&right.email));
    }

    pub(crate) fn member(&self, email: &str) -> Option<&Member> {
        self.members.iter().find(|member| member.email == email)
    }

    /// Signs `email` in as the CLI would after the browser: an access and a refresh token.
    pub(crate) fn log_in(&mut self, email: &str) -> Tokens {
        let access = self.secret("access");
        let refresh = self.secret("refresh");
        self.access
            .insert(access.clone(), Grant { email: email.into(), expired: false, revoked: false });
        self.refresh.insert(refresh.clone(), email.into());
        Tokens { access, refresh }
    }

    /// Makes the server refuse `access` as expired.
    pub(crate) fn expire(&mut self, access: &str) {
        if let Some(grant) = self.access.get_mut(access) {
            grant.expired = true;
        }
    }

    /// Whether `token`, an access or refresh token, still works.
    pub(crate) fn accepts(&self, token: &str) -> bool {
        self.refresh.contains_key(token)
            || self.access.get(token).is_some_and(|grant| !grant.expired && !grant.revoked)
    }

    /// An automation credential for publishing, restricted to `apps` when given.
    pub(crate) fn automation_token(&mut self, apps: Option<Vec<String>>) -> String {
        let token = format!("pkgp_{}", self.secret("automation"));
        self.secrets.push(token.clone());
        self.automation.insert(token.clone(), apps);
        token
    }

    pub(crate) fn add_app(&mut self, team: &str, bundle_id: &str, name: &str) -> String {
        let id = self.id("app");
        self.apps.push(App {
            id: id.clone(),
            team_id: team.into(),
            bundle_id: bundle_id.into(),
            name: name.into(),
            description: None,
            current: None,
            artifacts: Vec::new(),
            groups: vec![ALL_MEMBERS.into()],
        });
        self.apps.sort_by(|left, right| left.name.cmp(&right.name));
        id
    }

    pub(crate) fn app(&self, id: &str) -> Option<&App> {
        self.apps.iter().find(|app| app.id == id)
    }

    fn app_mut(&mut self, id: &str) -> Option<&mut App> {
        self.apps.iter_mut().find(|app| app.id == id)
    }

    /// Publishes a release of bytes nobody has, without entitlements, covering [`DEVICE`], and
    /// makes it current.
    pub(crate) fn add_release(&mut self, app: &str, version: &str, build: &str) -> String {
        let id = self.id("artifact");
        let sha256 = format!("{:0>64}", format!("{:x}", self.next));
        let artifact = Artifact {
            id: id.clone(),
            version: version.into(),
            build: build.into(),
            sha256,
            size: 2048,
            notes: format!("Release {version} ({build})"),
            compatibility: no_entitlements(),
            changes: json!([]),
            provisioned: vec![DEVICE.into()],
            extensions: Vec::new(),
            ipa: None,
            presence_scheme: None,
        };
        let app = self.app_mut(app).expect("a known app");
        app.artifacts.push(artifact);
        app.current = Some(id.clone());
        id
    }

    /// Makes the app's current build one that registers its presence scheme.
    pub(crate) fn register_presence_scheme(&mut self, app: &str) {
        let app = self.app_mut(app).expect("a known app");
        let scheme = presence_scheme(&app.bundle_id);
        let current = app.current.clone().expect("a current build");
        let artifact = app.artifacts.iter_mut().find(|artifact| artifact.id == current);
        artifact.expect("the current build").presence_scheme = Some(scheme);
    }

    /// Answers one request; `None` closes the connection without an answer.
    fn answer(&mut self, request: Request) -> Option<Response> {
        if request.path.starts_with("/_fixture/") {
            let answer = self.fixtures.as_ref().and_then(|routes| routes(&request));
            return Some(answer.unwrap_or_else(|| Response::empty(404)));
        }
        self.requests.push(request.clone());
        if self.faults.down {
            return None;
        }
        let segments = request.segments();
        let words: Vec<&str> = segments.iter().map(String::as_str).collect();
        match (request.method.as_str(), words.as_slice()) {
            ("GET", ["server"]) => Some(Response::json(200, &self.discovery())),
            ("GET", ["auth", "oauth2", "authorize"]) => Some(self.authorize(&request)),
            ("POST", ["auth", "oauth2", "token"]) => Some(self.token(&request)),
            ("POST", ["auth", "oauth2", "revoke"]) => Some(self.revoke(&request)),
            ("POST", ["publishing", "preflight"]) => Some(self.preflight(&request)),
            ("GET", ["publishing", "presence-schemes"]) => Some(self.presence_schemes(&request)),
            ("POST", ["uploads", _, "reprovisioning"]) => {
                Some(self.reprovision(&request, words[1]))
            }
            ("POST", ["uploads", ..]) | ("GET" | "PUT", ["uploads", _, ..]) => {
                self.uploads(&request, &words[1..])
            }
            ("GET", ["devices"])
            | ("GET", ["provisioning", "pending"])
            | ("GET", ["apps", _, "provisioning"])
            | ("GET", ["artifacts", _, "ipa"])
            | ("POST", ["artifacts", _, "provisioning-profiles"]) => {
                Some(self.provisioning(&request, &words))
            }
            _ => Some(self.catalog(&request, &words)),
        }
    }
}

/// A bundle identifier's presence scheme: `pkg-` and the lowercase hexadecimal SHA-256 of its
/// exact UTF-8 bytes.
pub(crate) fn presence_scheme(bundle_id: &str) -> String {
    format!("pkg-{}", publishing::hex(bundle_id.as_bytes()))
}

/// Every compatibility entitlement empty: an app that uses none.
pub(crate) fn no_entitlements() -> Value {
    json!({
        "appGroups": [],
        "apsEnvironment": null,
        "associatedDomains": [],
        "icloudContainers": [],
        "icloudEnvironment": null,
        "keychainAccessGroups": [],
    })
}

/// Writes a browser for `BROWSER` that logs each address it is asked to open in `log` and follows
/// the server's sign-in redirect to pkg's loopback callback in the background, as a real browser
/// returns before the person signs in. It needs nothing on the `PATH` it runs with.
#[cfg(unix)]
pub(crate) fn write_browser(path: &Path, log: &Path) {
    let script = format!(
        "#!/bin/sh\nprintf '%s\\n' \"$1\" >> '{}'\n'{}' -fsSL --max-time 30 -o /dev/null \"$1\" >/dev/null 2>&1 &\n",
        log.display(),
        curl().display()
    );
    write_script(path, &script);
}

/// curl, which the fake browser and the fake tools fetch with.
pub(crate) fn curl() -> std::path::PathBuf {
    let path = std::env::var_os("PATH").unwrap_or_default();
    pkg_core::find_on_path("curl".as_ref(), &path)
        .or_else(|| pkg_core::find_on_path("curl".as_ref(), "/usr/bin:/bin".as_ref()))
        .expect("curl, which the fake browser runs")
}

/// Writes an executable shell script.
#[cfg(unix)]
pub(crate) fn write_script(path: &Path, script: &str) {
    use std::os::unix::fs::PermissionsExt;
    std::fs::write(path, script).expect("a script");
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755))
        .expect("an executable script");
}
