//! `pkg server resign`: re-sign current builds on a Mac for the enabled devices they miss, once or
//! whenever the server says a device needs it.

use std::cell::Cell;
use std::io::Write;
use std::net::SocketAddr;
use std::ops::ControlFlow;

use pkg_core::server::{ResignReceipt, ResignRequest, ResignedApp, WatchRequest, parse_interval};
use pkg_core::{Client, Outcome, Progress, ReceiptStatus};
use schemars::schema_for;
use serde_json::{Value, json};

use super::common::{execute_server, failure, table};
use super::server::{SERVER, step_line};
use crate::environment::webhook_secret;
use crate::failure::{ErrorCode, Failure};
use crate::invocation::{Invocation, OutputFormat};
use crate::registry::{
    ArgumentKind, ArgumentSpec, CommandSpec, DRY_RUN, Effect, Example, Requirement, ValueKind,
};
use crate::response::{RenderOutput, Response};

const fn text(name: &'static str, summary: &'static str) -> ArgumentSpec {
    ArgumentSpec {
        name,
        kind: ArgumentKind::Option,
        value: ValueKind::String,
        required: false,
        default: None,
        multiple: false,
        summary,
    }
}

pub static COMMANDS: &[CommandSpec] = &[CommandSpec {
    id: "server.resign",
    path: &["server", "resign"],
    aliases: &[],
    summary: "Re-sign current builds for the enabled devices they miss",
    description: "On a Mac, for each app the server lists as missing an enabled device, or only \
        --app (re-signed even when no device is missing), downloads the current build's IPA and \
        checks its SHA-256, unpacks it under pkg's cache directory, picks the signing identity \
        (--identity, else the Keychain identity whose certificate signed the build; without one, \
        PRECONDITION_FAILED), asks the server for fresh `pkg-managed` provisioning profiles for \
        the app and its extensions (PRECONDITION_FAILED, before anything is signed, when one does \
        not allow the identity's certificate), signs each extension and then the app with `codesign`, \
        keeping the entitlements each was signed with, verifies the result, uploads it, and has \
        the server replace the build in place: same version and build, no new-build \
        notification. One app at a time, under a lock in the cache directory; the first app that \
        fails stops the run, and the error lists the apps finished before it. A build that \
        changed on the server meanwhile is CONFLICT. Off macOS, or on a server without App Store \
        Connect credentials, PRECONDITION_FAILED. --dry-run downloads and unpacks each build and \
        reads its identity, and generates no profile, signs nothing, and uploads nothing. \
        --listen accepts the server's signed webhooks (with the secret in \
        PKG_SERVER_WEBHOOK_SECRET) and --poll checks the server every interval; with either, pkg \
        runs once at startup, then after each delivery or interval, printing each run's receipt \
        (one JSON line with --output json) and each failed run's error on stderr, until it is \
        stopped. Neither can be combined with --app or --dry-run.",
    arguments: &[
        text(
            "app",
            "Re-sign only this app: its app ID, or a bundle identifier such as \
                     `com.example.boxie`",
        ),
        text(
            "identity",
            "Sign with this identity in the Keychain, named by its SHA-1 hash, its name, or part \
             of its name, instead of the one whose certificate signed each build",
        ),
        text(
            "listen",
            "Keep running and accept the server's webhook deliveries on this address, such as \
             `127.0.0.1:8787`, checked with PKG_SERVER_WEBHOOK_SECRET",
        ),
        text(
            "poll",
            "Keep running and check the server every interval: a whole number and s, m, or h, \
             such as `15m`; at least 1m",
        ),
        SERVER,
        DRY_RUN,
    ],
    effect: Effect::Modifies(
        "the server's current builds, whose IPAs are replaced by copies signed for more devices",
    ),
    requires: &[Requirement::Server, Requirement::Signing],
    dry_run: true,
    idempotent: false,
    errors: &[
        ErrorCode::InvalidArgument,
        ErrorCode::NotFound,
        ErrorCode::PreconditionFailed,
        ErrorCode::Unauthenticated,
        ErrorCode::PermissionDenied,
        ErrorCode::Conflict,
        ErrorCode::BuildFailed,
        ErrorCode::Unavailable,
    ],
    examples: &[
        Example {
            summary: "Preview re-signing the builds that miss a device",
            args: &["server", "resign", "--dry-run"],
        },
        Example {
            summary: "Re-sign every build that misses an enabled device",
            args: &["server", "resign"],
        },
        Example {
            summary: "Re-sign one app's current build",
            args: &["server", "resign", "--app", "com.example.boxie"],
        },
    ],
    synonyms: &[
        "reprovision",
        "provision",
        "codesign",
        "sign",
        "devices",
        "udid",
        "profile",
        "webhook",
        "poll",
        "launchd",
    ],
    output_schema: || schema_for!(ResignReceipt),
    run: resign,
}];

fn resign(invocation: &Invocation) -> Result<Response, Failure> {
    let (listen, poll) = (invocation.string("listen"), invocation.string("poll"));
    if listen.is_none() && poll.is_none() {
        let request = ResignRequest {
            server: invocation.string("server"),
            app: invocation.string("app"),
            identity: invocation.string("identity"),
            mode: invocation.mode(),
        };
        return execute_server(invocation, |client, progress| {
            client.server_resign(request, progress)
        });
    }
    let conflicts: Vec<String> = ["app", "dry-run"]
        .into_iter()
        .filter(|name| invocation.given(name))
        .map(|name| format!("--{name}"))
        .collect();
    if !conflicts.is_empty() {
        return Err(Failure::invalid_argument(format!(
            "--listen and --poll keep re-signing every build that misses a device, so they \
             cannot be combined with {}",
            conflicts.join(" or ")
        ))
        .with_details(json!({ "argument": if listen.is_some() { "listen" } else { "poll" }, "conflicts": conflicts })));
    }
    let request = WatchRequest {
        server: invocation.string("server"),
        identity: invocation.string("identity"),
        listen: listen.map(|address| address_of(&address)).transpose()?,
        poll: poll.map(|interval| parse_interval(&interval)).transpose()?,
        webhook_secret: webhook_secret(),
    };
    watch(invocation, request)
}

fn address_of(text: &str) -> Result<SocketAddr, Failure> {
    text.parse().map_err(|_| {
        Failure::invalid_argument(format!(
            "`{text}` is not an address to listen on: write an IP address and a port, such as \
             127.0.0.1:8787"
        ))
        .with_details(json!({ "argument": "listen", "value": text }))
    })
}

/// Runs the watch until pkg is stopped, writing each run's receipt to stdout and each failed
/// run's error to stderr as it ends.
fn watch(invocation: &Invocation, request: WatchRequest) -> Result<Response, Failure> {
    let mut client = Client::new(invocation.environment()?)?;
    let forwarded_output = Cell::new(false);
    let mut unwritable: Option<Failure> = None;
    let mut on_run = |result: Result<Outcome<ResignReceipt>, pkg_core::Error>| {
        let written = match result {
            Ok(outcome) => print_receipt(&outcome.result, invocation.output),
            Err(error) => {
                print_failure(&failure(error, forwarded_output.get()), invocation.output);
                Ok(())
            }
        };
        forwarded_output.set(false);
        match written {
            Ok(()) => ControlFlow::Continue(()),
            Err(error) => {
                unwritable = (error.kind() != std::io::ErrorKind::BrokenPipe).then(|| {
                    Failure::internal(format!("cannot write to stdout: {error}"))
                        .with_details(json!({ "stream": "stdout" }))
                });
                ControlFlow::Break(())
            }
        }
    };
    let mut progress = |event: Progress<'_>| {
        let mut stderr = std::io::stderr().lock();
        let _ = match event {
            Progress::Output { text, .. } => {
                forwarded_output.set(true);
                stderr.write_all(text.as_bytes())
            }
            Progress::Server(step) => writeln!(stderr, "{}", step_line(step)),
            Progress::Warning(warning) => writeln!(stderr, "warning: {warning}"),
            Progress::Step(_) | Progress::Plan(_) => Ok(()),
        };
        let _ = stderr.flush();
    };
    client.server_resign_watch(request, &mut on_run, &mut progress)?;
    match unwritable {
        Some(failure) => Err(failure),
        // Only a closed stdout ends a watch; there is nothing left to print.
        None => Ok(Response { result: Value::Null, text: String::new(), warnings: Vec::new() }),
    }
}

fn print_receipt(receipt: &ResignReceipt, output: OutputFormat) -> std::io::Result<()> {
    let response = Response::new(receipt, output);
    let rendered = match output {
        OutputFormat::Json => response.result.to_string(),
        OutputFormat::Text => response.text,
    };
    let mut stdout = std::io::stdout().lock();
    writeln!(stdout, "{}", rendered.trim_end_matches('\n'))?;
    stdout.flush()
}

fn print_failure(failure: &Failure, output: OutputFormat) {
    let mut stderr = std::io::stderr().lock();
    let _ = match output {
        OutputFormat::Text => write!(stderr, "{}", failure.to_text()),
        OutputFormat::Json => writeln!(stderr, "{}", failure.to_json()),
    };
    let _ = stderr.flush();
}

impl RenderOutput for ResignReceipt {
    fn render_text(&self) -> String {
        let mut text = String::new();
        if self.apps.is_empty() {
            text.push_str(&format!(
                "Every current build on {} covers every enabled device.\n",
                self.server
            ));
        }
        for app in &self.apps {
            text.push_str(&app_lines(app, &self.server, self.status));
        }
        if self.status == ReceiptStatus::DryRun {
            text.push_str(
                "Dry run: no profile was generated, and nothing was signed or uploaded.\n",
            );
        }
        text
    }
}

fn app_lines(app: &ResignedApp, server: &str, status: ReceiptStatus) -> String {
    let build = format!("{} {} ({})", app.app.name, app.artifact.version, app.artifact.build);
    let headline = match (status, app.outcome.as_str()) {
        (ReceiptStatus::DryRun, _) => format!("Would re-sign {build} on {server}."),
        (_, "existing") => format!("{server} already had this re-signed {build}; nothing changed."),
        _ => format!("Re-signed {build} on {server}; it keeps its version and build."),
    };
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut row = |label: &str, value: String| rows.push(vec![label.to_string(), value]);
    row("identity", format!("{} ({})", app.identity.name, app.identity.id));
    row("extensions", or_none(&app.extensions));
    let missing: Vec<String> = app
        .missing_devices
        .iter()
        .map(|device| format!("{} ({}, {})", device.udid, device.label, device.member.email))
        .collect();
    row("missing", or_none(&missing));
    if let Some(added) = &app.devices_added {
        row("added", or_none(added));
    }
    if let Some(sha256) = &app.sha256 {
        row("sha256", sha256.clone());
    }
    if let Some(emailed) = app.members_emailed {
        let members = if emailed == 1 { "member" } else { "members" };
        row("emailed", format!("{emailed} {members} that pkg now installs on their device"));
    }
    format!("{headline}\n{}", table(&rows))
}

fn or_none(values: &[String]) -> String {
    if values.is_empty() { "none".into() } else { values.join(", ") }
}
