//! `pkg server apps access`: which groups may download an app.

use pkg_core::ReceiptStatus;
use pkg_core::server::{AccessChange, AppAccess, AppAccessRequest, GroupReference};
use schemars::schema_for;
use serde_json::json;

use super::common::execute_server;
use super::server::SERVER;
use super::server_groups::{group_option, names};
use crate::failure::{ErrorCode, Failure};
use crate::invocation::Invocation;
use crate::registry::{
    ArgumentKind, ArgumentSpec, CommandSpec, DRY_RUN, Effect, Example, Requirement, ValueKind,
};
use crate::response::{RenderOutput, Response};

pub static COMMANDS: &[CommandSpec] = &[CommandSpec {
    id: "server.apps.access",
    path: &["server", "apps", "access"],
    aliases: &[],
    summary: "Show or choose the groups that may download an app",
    description: "Without --group or --clear, shows which groups may download the app, named by \
        the server's app ID or its bundle identifier as `pkg server info` names it, and whether \
        only administrators can; administrators always can. --group, repeatable, replaces the \
        app's groups with the ones named, by ID or name, and --group \"All members\" gives the \
        app back to everyone. An app has All members alone, one or more custom groups, or no \
        group: All members already includes everyone a custom group can, so naming it together \
        with a custom group is INVALID_ARGUMENT, in a dry run too. --clear leaves the app to \
        administrators only. --group and --clear together are INVALID_ARGUMENT. Members outside \
        every chosen group stop seeing the app and lose its download links, notifications, and \
        updates at once; copies already installed keep working. The server's own pkg app must \
        keep All members: CONFLICT. Groups the app already has exactly are left alone, and the \
        receipt says `unchanged`. NOT_FOUND for an app or group the server does not have. \
        Administrators only. --dry-run reads the app and the groups and changes nothing; it \
        cannot tell which app is the server's pkg app.",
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
        group_option(
            "Let this group download the app, by ID or name; repeat for several custom groups. \
             Replaces the app's groups; All members stands alone",
        ),
        ArgumentSpec {
            name: "clear",
            kind: ArgumentKind::Flag,
            value: ValueKind::Boolean,
            required: false,
            default: None,
            multiple: false,
            summary: "Leave the app to administrators only: no group may download it",
        },
        SERVER,
        DRY_RUN,
    ],
    effect: Effect::Modifies("which groups may download the app"),
    requires: &[Requirement::Server],
    dry_run: true,
    idempotent: true,
    errors: &[
        ErrorCode::InvalidArgument,
        ErrorCode::NotFound,
        ErrorCode::PreconditionFailed,
        ErrorCode::Unauthenticated,
        ErrorCode::PermissionDenied,
        ErrorCode::Conflict,
        ErrorCode::Unavailable,
    ],
    examples: &[
        Example {
            summary: "Show who can download an app",
            args: &["server", "apps", "access", "com.example.boxie"],
        },
        Example {
            summary: "Preview giving an app to one group only",
            args: &[
                "server",
                "apps",
                "access",
                "com.example.boxie",
                "--group",
                "Family",
                "--dry-run",
            ],
        },
        Example {
            summary: "Give an app to one group",
            args: &["server", "apps", "access", "com.example.boxie", "--group", "Family"],
        },
        Example {
            summary: "Give an app back to every member",
            args: &["server", "apps", "access", "com.example.notes", "--group", "All members"],
        },
        Example {
            summary: "Leave an app to administrators only",
            args: &["server", "apps", "access", "com.example.boxie", "--clear"],
        },
    ],
    synonyms: &[
        "permissions",
        "audience",
        "groups",
        "restrict",
        "share",
        "visibility",
        "who",
        "download",
    ],
    output_schema: || schema_for!(AppAccess),
    run: access,
}];

fn access(invocation: &Invocation) -> Result<Response, Failure> {
    let groups = invocation.strings("group");
    let change = match (groups.is_empty(), invocation.flag("clear")) {
        (true, false) => AccessChange::Show,
        (true, true) => AccessChange::AdministratorsOnly,
        (false, false) => AccessChange::Groups(groups),
        (false, true) => {
            return Err(Failure::invalid_argument(
                "--clear leaves the app to administrators only, so it cannot be combined with \
                 --group",
            )
            .with_details(json!({ "argument": "clear", "conflicts": ["--group"] })));
        }
    };
    let request = AppAccessRequest {
        server: invocation.string("server"),
        app: invocation.string("app").unwrap_or_default(),
        change,
        mode: invocation.mode(),
    };
    execute_server(invocation, |client, progress| client.server_app_access(request, progress))
}

/// Who may download an app with `groups`: `administrators and Family`.
fn audience(groups: &[GroupReference]) -> String {
    if groups.is_empty() {
        return "administrators only".into();
    }
    let mut everyone =
        vec![GroupReference { id: String::new(), name: "administrators".into(), built_in: false }];
    everyone.extend(groups.iter().cloned());
    names(&everyone)
}

impl RenderOutput for AppAccess {
    fn render_text(&self) -> String {
        let app = format!("{} ({})", self.app.name, self.app.bundle_id);
        let previous = self.previous_groups.as_deref().unwrap_or_default();
        let dry_run = self.status == ReceiptStatus::DryRun;
        let mut text = match (self.outcome.as_str(), dry_run, self.groups.is_empty()) {
            ("changed", true, true) => format!(
                "Would leave {app} to administrators only, instead of {}.",
                audience(previous)
            ),
            ("changed", true, false) => format!(
                "Would let {} download {app}, instead of {}.",
                audience(&self.groups),
                audience(previous)
            ),
            ("changed", false, true) => format!(
                "Only administrators can see and download {app} now; before, {} could.",
                names(previous)
            ),
            ("changed", false, false) => format!(
                "{} can download {app} now; before, {}.",
                upper(&audience(&self.groups)),
                audience(previous)
            ),
            ("unchanged", _, true) => {
                format!("Only administrators can see and download {app} already; nothing changed.")
            }
            ("unchanged", _, false) => format!(
                "{app} can already be downloaded by exactly {}; nothing changed.",
                audience(&self.groups)
            ),
            (_, _, true) => format!("Only administrators can see and download {app}."),
            (_, _, false) => format!("{app} can be downloaded by {}.", audience(&self.groups)),
        };
        let takes_everyone = previous.iter().any(|group| group.built_in)
            && !self.groups.iter().any(|group| group.built_in);
        if dry_run && self.outcome == "changed" && takes_everyone {
            text.push_str(&format!(
                " A dry run cannot tell whether {} is the server's pkg app; the server refuses to \
                 take All members off its pkg app.",
                self.app.name
            ));
        }
        text.push('\n');
        if dry_run {
            text.push_str("Dry run: nothing was changed.\n");
        }
        text
    }
}

/// `text` with its first letter capitalized.
fn upper(text: &str) -> String {
    let mut characters = text.chars();
    characters
        .next()
        .map(|first| first.to_uppercase().chain(characters).collect())
        .unwrap_or_default()
}
