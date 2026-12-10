//! `pkg server devices`: members' enrolled devices and the current builds that do not cover them.

use pkg_core::server::{ServerDevice, ServerDevices, ServerDevicesRequest};
use schemars::schema_for;

use super::common::{execute_server, join_words, table};
use super::list::CURSOR;
use super::server::{PAGE_LIMIT, SERVER};
use crate::NAME;
use crate::failure::{ErrorCode, Failure};
use crate::invocation::Invocation;
use crate::registry::{
    ArgumentKind, ArgumentSpec, CommandSpec, Effect, Example, Requirement, ValueKind,
};
use crate::response::{RenderOutput, Response};

pub static COMMANDS: &[CommandSpec] = &[CommandSpec {
    id: "server.devices",
    path: &["server", "devices"],
    aliases: &[],
    summary: "List members' enrolled devices and the builds that miss them",
    description: "Lists one page of every member's enrolled devices, newest first: the label, \
        the UDID, the member, the device's registration with Apple (`manual`, `pending`, \
        `processing`, `enabled`, or `failed`, with Apple's explanation of a failure), whether \
        pkg's current build covers it (`pkgStatus`), and the apps whose current build does not \
        cover it yet. --pending lists only enabled devices that some current build misses, which \
        is what `pkg server resign` fixes. Administrators only; others get PERMISSION_DENIED. \
        Never changes anything.",
    arguments: &[
        ArgumentSpec {
            name: "pending",
            kind: ArgumentKind::Flag,
            value: ValueKind::Boolean,
            required: false,
            default: None,
            multiple: false,
            summary: "Only enabled devices that some current build does not cover yet",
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
        ErrorCode::PreconditionFailed,
        ErrorCode::Unauthenticated,
        ErrorCode::PermissionDenied,
        ErrorCode::Unavailable,
    ],
    examples: &[
        Example { summary: "List enrolled devices", args: &["server", "devices"] },
        Example {
            summary: "List the devices a current build still misses",
            args: &["server", "devices", "--pending"],
        },
    ],
    synonyms: &["iphone", "ipad", "udid", "enroll", "register", "provisioning", "coverage"],
    output_schema: || schema_for!(ServerDevices),
    run: devices,
}];

fn devices(invocation: &Invocation) -> Result<Response, Failure> {
    let request = ServerDevicesRequest {
        server: invocation.string("server"),
        pending: invocation.flag("pending"),
        limit: invocation.integer("limit").unwrap_or(50),
        cursor: invocation.string("cursor"),
    };
    execute_server(invocation, |client, progress| client.server_devices(request, progress))
}

impl RenderOutput for ServerDevices {
    fn render_text(&self) -> String {
        if self.items.is_empty() && self.pending {
            return format!(
                "Every current build on {} covers every enabled device.\n",
                self.server
            );
        }
        if self.items.is_empty() {
            return format!("{} has no enrolled devices.\n", self.server);
        }
        let rows: Vec<Vec<String>> = self.items.iter().map(row).collect();
        let mut text = String::new();
        for (line, device) in table(&rows).lines().zip(&self.items) {
            text.push_str(line);
            text.push('\n');
            if !device.missing_apps.is_empty() {
                let apps: Vec<String> = device
                    .missing_apps
                    .iter()
                    .map(|app| format!("{} {} ({})", app.name, app.version, app.build))
                    .collect();
                text.push_str(&format!("    not covered by {}\n", join_words(&apps)));
            }
        }
        if let Some(cursor) = &self.next_cursor {
            let pending = if self.pending { " --pending" } else { "" };
            text.push_str(&format!(
                "More devices: {NAME} server devices{pending} --cursor {cursor}\n"
            ));
        }
        text
    }
}

fn row(device: &ServerDevice) -> Vec<String> {
    let registration = match &device.registration.detail {
        Some(detail) => format!("{}: {detail}", device.registration.state),
        None => device.registration.state.clone(),
    };
    vec![
        device.label.clone(),
        device.udid.clone(),
        device.member.email.clone(),
        registration,
        device.pkg_status.clone(),
    ]
}
