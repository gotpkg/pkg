//! `pkg server login`, `logout`, `list`, and `info`: connecting to a pkg server and reading
//! its catalog. Members and publishing live in `server_members.rs` and `server_publish.rs`.

use pkg_core::server::{
    LoginReceipt, LogoutReceipt, ServerAppDetails, ServerAppRequest, ServerApps, ServerAppsRequest,
    ServerLoginRequest, ServerLogoutRequest, ServerRelease,
};
use pkg_core::{ReceiptStatus, ServerStep};
use schemars::schema_for;
use serde_json::{Value, json};

use super::common::{execute_server, for_people, table};
use super::list::CURSOR;
use crate::NAME;
use crate::failure::{ErrorCode, Failure};
use crate::invocation::Invocation;
use crate::registry::{
    ArgumentKind, ArgumentSpec, CommandSpec, DRY_RUN, Effect, Example, Requirement, ValueKind,
};
use crate::response::{RenderOutput, Response};

/// `--server`, which every server command but `login` accepts.
pub const SERVER: ArgumentSpec = ArgumentSpec {
    name: "server",
    kind: ArgumentKind::Option,
    value: ValueKind::String,
    required: false,
    default: None,
    multiple: false,
    summary: "The server to use for this command only, such as `https://pkg.example.com`; \
              otherwise `PKG_SERVER_URL`, then the server `pkg server login` saved",
};

/// `--limit` for the server's pages.
pub const PAGE_LIMIT: ArgumentSpec = ArgumentSpec {
    name: "limit",
    kind: ArgumentKind::Option,
    value: ValueKind::Integer { min: 1, max: Some(100) },
    required: false,
    default: Some("50"),
    multiple: false,
    summary: "The most entries on the page",
};

/// What a server command reports while it works, as the line people see on stderr.
pub fn step_line(step: ServerStep<'_>) -> String {
    match step {
        ServerStep::SignIn { url } => format!(
            "Opening the server's sign-in page in your browser. If it does not open, visit:\n  {url}"
        ),
        ServerStep::Prepare => "Preparing the project".into(),
        ServerStep::Archive { scheme, build } => {
            format!("Archiving {scheme} as build {build} with xcodebuild")
        }
        ServerStep::Export => "Exporting the signed IPA".into(),
        ServerStep::Verify => "Checking the IPA".into(),
        ServerStep::Preflight => "Asking the server whether it accepts the release".into(),
        ServerStep::Upload { part, parts } => format!("Uploading part {part} of {parts}"),
        ServerStep::Retry { part: 0, attempt, problem } => {
            format!("Trying again after attempt {attempt} failed: {problem}")
        }
        ServerStep::Retry { part, attempt, problem } => {
            format!("Sending part {part} again after attempt {attempt} failed: {problem}")
        }
        ServerStep::Artwork => "Uploading the app icon as its artwork".into(),
        ServerStep::Publish => "Publishing".into(),
        ServerStep::Download { app, version, build } => {
            format!("Downloading {app} {version} ({build}) to re-sign it")
        }
        ServerStep::Profiles => "Asking the server for fresh provisioning profiles".into(),
        ServerStep::Sign { bundle } => format!("Signing {bundle}"),
        ServerStep::Reprovision => "Replacing the build on the server".into(),
        ServerStep::Watch { address, poll } => {
            let mut lines = Vec::new();
            if let Some(address) = address {
                lines.push(format!("Listening for webhooks on {address}"));
            }
            if let Some(poll) = poll {
                lines.push(format!("Checking the server every {}", interval(poll)));
            }
            lines.join("\n")
        }
    }
}

/// An interval as `--poll` takes it: `15m`, `1h`, `90s`.
fn interval(duration: std::time::Duration) -> String {
    match duration.as_secs() {
        seconds if seconds % 3600 == 0 => format!("{}h", seconds / 3600),
        seconds if seconds % 60 == 0 => format!("{}m", seconds / 60),
        seconds => format!("{seconds}s"),
    }
}

const SERVER_EXAMPLE: &str = "https://server.example.com";

pub static COMMANDS: &[CommandSpec] = &[
    CommandSpec {
        id: "server.login",
        path: &["server", "login"],
        aliases: &[],
        summary: "Log in to a server through your browser and make it the default",
        description: "Reads the server's sign-in details (`GET /api/server`), checks that it \
            speaks server protocol 1, and opens its sign-in page in your browser (`BROWSER`, else \
            the system's opener; the address is also printed on stderr). After you sign in and \
            allow access, pkg keeps the login in your system's credential store (the macOS \
            Keychain, the Windows Credential Manager, or the Secret Service on Linux) and the \
            server's address and your account in `servers.json` in pkg's configuration directory, \
            never a credential. The server becomes the default for `pkg server` commands. Waits \
            up to five minutes. Without a usable credential store it fails with \
            PRECONDITION_FAILED: set PKG_SERVER_TOKEN instead. Plain `http://` works only for this \
            machine. --dry-run checks the address, the server, the credential store, and the \
            browser, and opens and saves nothing.",
        arguments: &[
            ArgumentSpec {
                name: "url",
                kind: ArgumentKind::Positional,
                value: ValueKind::String,
                required: true,
                default: None,
                multiple: false,
                summary: "The server's address, such as `https://pkg.example.com`",
            },
            DRY_RUN,
        ],
        effect: Effect::Modifies("your server login and pkg's server connections"),
        requires: &[Requirement::Server],
        dry_run: true,
        idempotent: false,
        errors: &[
            ErrorCode::InvalidArgument,
            ErrorCode::PreconditionFailed,
            ErrorCode::Unauthenticated,
            ErrorCode::Unavailable,
        ],
        examples: &[
            Example {
                summary: "Check that pkg can log in to a server",
                args: &["server", "login", SERVER_EXAMPLE, "--dry-run"],
            },
            Example { summary: "Log in to a server", args: &["server", "login", SERVER_EXAMPLE] },
        ],
        synonyms: &[
            "sign in",
            "signin",
            "connect",
            "authenticate",
            "oauth",
            "account",
            "auth",
            "store",
        ],
        output_schema: || schema_for!(LoginReceipt),
        run: login,
    },
    CommandSpec {
        id: "server.logout",
        path: &["server", "logout"],
        aliases: &[],
        summary: "Revoke pkg's login to a server and forget it",
        description: "Asks the server to revoke pkg's login, then deletes the login from your \
            credential store and the connection from `servers.json`, even when the server cannot be \
            reached or refuses; the receipt then says the revocation is unconfirmed rather than \
            claiming it. Logging out of the default server leaves no default. NOT_FOUND when pkg \
            has no login for the server. --dry-run reports what it would delete and revokes \
            nothing.",
        arguments: &[SERVER, DRY_RUN],
        effect: Effect::Modifies("your server login and pkg's server connections"),
        requires: &[Requirement::Server],
        dry_run: true,
        idempotent: false,
        errors: &[ErrorCode::InvalidArgument, ErrorCode::NotFound, ErrorCode::PreconditionFailed],
        examples: &[
            Example { summary: "Preview logging out", args: &["server", "logout", "--dry-run"] },
            Example { summary: "Log out of the default server", args: &["server", "logout"] },
        ],
        synonyms: &["sign out", "signout", "disconnect", "revoke", "forget"],
        output_schema: || schema_for!(LogoutReceipt),
        run: logout,
    },
    CommandSpec {
        id: "server.list",
        path: &["server", "list"],
        aliases: &["ls"],
        summary: "List the server's apps",
        description: "Lists one page of the server's apps by name: each app's bundle identifier, \
            signing team, and current build. Pass --limit and --cursor to page through the rest. \
            Never changes anything.",
        arguments: &[SERVER, PAGE_LIMIT, CURSOR],
        effect: Effect::Reads,
        requires: &[Requirement::Server],
        dry_run: false,
        idempotent: true,
        errors: &[
            ErrorCode::InvalidArgument,
            ErrorCode::PreconditionFailed,
            ErrorCode::Unauthenticated,
            ErrorCode::PermissionDenied,
            ErrorCode::Unavailable,
        ],
        examples: &[
            Example { summary: "List the default server's apps", args: &["server", "list"] },
            Example {
                summary: "List another server's apps",
                args: &["server", "list", "--server", SERVER_EXAMPLE],
            },
        ],
        synonyms: &["apps", "catalog", "browse", "show", "ios", "store"],
        output_schema: || schema_for!(ServerApps),
        run: list,
    },
    CommandSpec {
        id: "server.info",
        path: &["server", "info"],
        aliases: &[],
        summary: "Describe one app and its releases",
        description: "Describes an app, named by the server's app ID or its bundle identifier, and \
            one page of its releases, newest first: version and build, whether each is current, \
            available, withdrawn, or expired, signing mode, minimum iOS version, size, digest, \
            provisioning-profile expiry, release notes, and the entitlements that matter for \
            compatibility. Administrators also see the device identifiers each build's profile \
            covers. A bundle identifier that apps of several teams use fails with \
            INVALID_ARGUMENT and lists their IDs. Never changes anything.",
        arguments: &[
            ArgumentSpec {
                name: "app",
                kind: ArgumentKind::Positional,
                value: ValueKind::String,
                required: true,
                default: None,
                multiple: false,
                summary: "The app: the server's app ID, or its bundle identifier such as \
                          `com.example.boxie`",
            },
            SERVER,
            PAGE_LIMIT,
            CURSOR,
        ],
        effect: Effect::Reads,
        requires: &[Requirement::Server],
        dry_run: false,
        idempotent: true,
        errors: &[
            ErrorCode::InvalidArgument,
            ErrorCode::NotFound,
            ErrorCode::PreconditionFailed,
            ErrorCode::Unauthenticated,
            ErrorCode::PermissionDenied,
            ErrorCode::Unavailable,
        ],
        examples: &[Example {
            summary: "Describe an app by its bundle identifier",
            args: &["server", "info", "com.example.boxie"],
        }],
        synonyms: &["app", "releases", "builds", "history", "devices", "expiry", "provisioning"],
        output_schema: || schema_for!(ServerAppDetails),
        run: info,
    },
];

fn login(invocation: &Invocation) -> Result<Response, Failure> {
    let request = ServerLoginRequest {
        url: invocation.string("url").unwrap_or_default(),
        mode: invocation.mode(),
    };
    execute_server(invocation, |client, progress| client.server_login(request, progress))
}

fn logout(invocation: &Invocation) -> Result<Response, Failure> {
    let request =
        ServerLogoutRequest { server: invocation.string("server"), mode: invocation.mode() };
    execute_server(invocation, |client, progress| client.server_logout(request, progress))
}

fn list(invocation: &Invocation) -> Result<Response, Failure> {
    let request = ServerAppsRequest {
        server: invocation.string("server"),
        limit: invocation.integer("limit").unwrap_or(50),
        cursor: invocation.string("cursor"),
    };
    execute_server(invocation, |client, progress| client.server_apps(request, progress))
}

fn info(invocation: &Invocation) -> Result<Response, Failure> {
    let request = ServerAppRequest {
        server: invocation.string("server"),
        app: invocation.string("app").unwrap_or_default(),
        limit: invocation.integer("limit").unwrap_or(50),
        cursor: invocation.string("cursor"),
    };
    execute_server(invocation, |client, progress| client.server_app(request, progress))
}

impl RenderOutput for LoginReceipt {
    fn render_text(&self) -> String {
        let server = host(&self.server);
        let config = for_people(&self.config);
        match (&self.status, &self.account) {
            (ReceiptStatus::Completed, Some(account)) => format!(
                "Logged in to {server} as {} ({}).\n{} is now the default server. The login is in \
                 {}, and the connection in {config}.\n",
                account.email, account.role, self.server, self.credential_store
            ),
            _ => {
                let browser = match &self.browser {
                    Some(program) => format!("with {}", for_people(program)),
                    None => "by hand: no browser opener was found".into(),
                };
                format!(
                    "Would open {server}'s sign-in page {browser}, keep the login in {}, and save \
                     the connection in {config} as the default server.\nDry run: nothing was \
                     opened or saved.\n",
                    self.credential_store
                )
            }
        }
    }

    fn render_json(&self) -> Value {
        json!({
            "status": self.status,
            "server": self.server,
            "account": self.account,
            "default": self.default,
            "config": self.config.to_string_lossy(),
            "credentialStore": self.credential_store,
            "browser": self.browser.as_ref().map(|program| program.to_string_lossy()),
        })
    }
}

impl RenderOutput for LogoutReceipt {
    fn render_text(&self) -> String {
        if self.status == ReceiptStatus::DryRun {
            return format!(
                "Would ask {} to revoke pkg's login, then delete the login and the connection \
                 from this machine.\nDry run: nothing was revoked or deleted.\n",
                self.server
            );
        }
        let revocation = match (self.revocation.as_str(), &self.revocation_problem) {
            ("revoked", _) => "The server revoked the login.".to_string(),
            (_, Some(problem)) => {
                format!("The server did not confirm it revoked the login: {problem}.")
            }
            _ => "There was no login to revoke at the server.".to_string(),
        };
        format!(
            "Logged out of {}. {revocation} The login and the connection are deleted from this \
             machine.\n",
            self.server
        )
    }

    fn render_json(&self) -> Value {
        json!({
            "status": self.status,
            "server": self.server,
            "revocation": self.revocation,
            "revocationProblem": self.revocation_problem,
            "secretDeleted": self.secret_deleted,
            "connectionRemoved": self.connection_removed,
            "config": self.config.to_string_lossy(),
        })
    }
}

/// The host of a server's origin, which is how people tell servers apart: `pkg.example.com`.
fn host(origin: &str) -> &str {
    origin.split_once("://").map_or(origin, |(_, host)| host)
}

/// `1.2 (1796751000)`.
fn numbers(version: &str, build: &str) -> String {
    format!("{version} ({build})")
}

/// `1.2 MB`, `830 KB`, `512 bytes`.
pub fn size(bytes: u64) -> String {
    const UNITS: [&str; 3] = ["KB", "MB", "GB"];
    if bytes < 1000 {
        return format!("{bytes} bytes");
    }
    let mut value = bytes as f64 / 1000.0;
    let mut unit = 0;
    while value >= 1000.0 && unit + 1 < UNITS.len() {
        value /= 1000.0;
        unit += 1;
    }
    format!("{value:.1} {}", UNITS[unit])
}

/// The date of an RFC 3339 timestamp: `2027-01-05`.
pub fn date(timestamp: &str) -> &str {
    timestamp.get(..10).unwrap_or(timestamp)
}

impl RenderOutput for ServerApps {
    fn render_text(&self) -> String {
        if self.items.is_empty() {
            return format!("{} has no apps yet.", self.server);
        }
        let rows: Vec<Vec<String>> = self
            .items
            .iter()
            .map(|app| {
                let current = app.current.as_ref().map_or_else(
                    || "no current build".to_string(),
                    |current| numbers(&current.version, &current.build),
                );
                vec![app.name.clone(), app.bundle_id.clone(), current, app.team_id.clone()]
            })
            .collect();
        let mut text = table(&rows);
        if let Some(cursor) = &self.next_cursor {
            text.push_str(&format!("More apps: {NAME} server list --cursor {cursor}\n"));
        }
        text
    }
}

impl RenderOutput for ServerAppDetails {
    fn render_text(&self) -> String {
        let app = &self.app;
        let mut text = format!("{} ({}, team {})\n", app.name, app.bundle_id, app.team_id);
        if let Some(description) = &app.description {
            text.push_str(&format!("{description}\n"));
        }
        text.push_str(&format!("App ID: {}\n", app.id));
        match &app.current {
            Some(current) => text.push_str(&format!(
                "Current build: {}, profile expires {}\n",
                numbers(&current.version, &current.build),
                date(&current.profile_expires_at)
            )),
            None => text.push_str("No current build.\n"),
        }
        if self.releases.items.is_empty() {
            return text;
        }
        text.push_str("\nReleases:\n");
        for release in &self.releases.items {
            text.push_str(&release_lines(release));
        }
        if let Some(cursor) = &self.releases.next_cursor {
            text.push_str(&format!(
                "More releases: {NAME} server info {} --cursor {cursor}\n",
                app.bundle_id
            ));
        }
        text
    }
}

fn release_lines(release: &ServerRelease) -> String {
    let state = if release.current { "current".to_string() } else { release.state.clone() };
    let mut text = format!(
        "  {}  {state}, {}, iOS {} or later, {}, published {}, profile expires {}\n",
        numbers(&release.version, &release.build),
        release.signing_mode,
        release.minimum_os,
        size(release.size),
        date(&release.published_at),
        date(&release.profile_expires_at),
    );
    text.push_str(&format!("    sha256 {}\n", release.sha256));
    for change in &release.compatibility_changes {
        text.push_str(&format!(
            "    changed {}: {} -> {}\n",
            change.kind,
            or_none(&change.previous),
            or_none(&change.current)
        ));
    }
    if let Some(devices) = &release.provisioned_devices {
        text.push_str(&format!("    devices ({}): {}\n", devices.len(), or_none(devices)));
    }
    for line in release.notes.lines().filter(|line| !line.trim().is_empty()) {
        text.push_str(&format!("    {line}\n"));
    }
    text
}

fn or_none(values: &[String]) -> String {
    if values.is_empty() { "none".into() } else { values.join(", ") }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sizes_read_like_a_person_writes_them() {
        assert_eq!(size(512), "512 bytes");
        assert_eq!(size(12_345_678), "12.3 MB");
        assert_eq!(size(4_000_000_000), "4.0 GB");
    }

    #[test]
    fn the_sign_in_line_shows_the_address_in_case_the_browser_does_not_open() {
        let line = step_line(ServerStep::SignIn { url: "https://pkg.example.com/authorize" });
        assert!(line.ends_with("\n  https://pkg.example.com/authorize"), "{line}");
    }
}
