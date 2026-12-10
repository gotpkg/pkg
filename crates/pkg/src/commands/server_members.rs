//! `pkg server members`, `members add`, and `members remove`: the server's allow list.

use pkg_core::ReceiptStatus;
use pkg_core::server::{
    MemberAddReceipt, MemberAddRequest, MemberRemoveReceipt, MemberRemoveRequest, ServerMember,
    ServerMembers, ServerMembersRequest,
};
use schemars::schema_for;

use super::common::{execute_server, table};
use super::list::CURSOR;
use super::server::{PAGE_LIMIT, SERVER, date};
use super::server_groups::{group_option, names};
use crate::NAME;
use crate::failure::{ErrorCode, Failure};
use crate::invocation::Invocation;
use crate::registry::{
    ArgumentKind, ArgumentSpec, CommandSpec, DRY_RUN, Effect, Example, Requirement, ValueKind,
};
use crate::response::{RenderOutput, Response};

const EMAIL: ArgumentSpec = ArgumentSpec {
    name: "email",
    kind: ArgumentKind::Positional,
    value: ValueKind::String,
    required: true,
    default: None,
    multiple: false,
    summary: "The email address, matched without regard to case or surrounding spaces",
};

const SERVER_ERRORS: &[ErrorCode] = &[
    ErrorCode::InvalidArgument,
    ErrorCode::PreconditionFailed,
    ErrorCode::Unauthenticated,
    ErrorCode::PermissionDenied,
    ErrorCode::Unavailable,
];

pub static COMMANDS: &[CommandSpec] = &[
    CommandSpec {
        id: "server.members",
        path: &["server", "members"],
        aliases: &[],
        summary: "List who may join the server",
        description: "Lists one page of the server's allow list: each address with its state \
            (`invited`, `active`, or `disabled`), its role (`member` or `administrator`), the \
            account's name once it has joined, when an outstanding invitation expires, and the \
            custom groups it belongs to. Administrators only; others get PERMISSION_DENIED. Never \
            changes anything.",
        arguments: &[SERVER, PAGE_LIMIT, CURSOR],
        effect: Effect::Reads,
        requires: &[Requirement::Server],
        dry_run: false,
        idempotent: true,
        errors: SERVER_ERRORS,
        examples: &[Example { summary: "List the allow list", args: &["server", "members"] }],
        synonyms: &["allow list", "allowlist", "users", "people", "invitations", "accounts"],
        output_schema: || schema_for!(ServerMembers),
        run: members,
    },
    CommandSpec {
        id: "server.members.add",
        path: &["server", "members", "add"],
        aliases: &[],
        summary: "Allow an address to join the server and invite it",
        description: "Adds the address to the allow list and emails it an invitation that works \
            once, for 7 days, and only for that address; an address that is already listed gets \
            a new invitation, which makes the earlier link stop working. --admin makes it an \
            administrator. --print-link sends no email and prints the invitation link instead, \
            to deliver another way: anyone holding it can join as that address, so pkg prints it \
            only then. --group, repeatable, also adds the address to those custom groups in the \
            same change, so its access is in place before it joins; it keeps the groups it \
            already has. NOT_FOUND for a group the server does not have, and CONFLICT for All \
            members, which every invited or active address belongs to. The receipt says whether \
            the email was sent and lists the address's custom groups. Administrators only. \
            --dry-run reads the allow list, and the groups with --group, reports what would \
            happen, and sends nothing.",
        arguments: &[
            EMAIL,
            ArgumentSpec {
                name: "admin",
                kind: ArgumentKind::Flag,
                value: ValueKind::Boolean,
                required: false,
                default: None,
                multiple: false,
                summary: "Make the address an administrator, who publishes and manages members",
            },
            ArgumentSpec {
                name: "print-link",
                kind: ArgumentKind::Flag,
                value: ValueKind::Boolean,
                required: false,
                default: None,
                multiple: false,
                summary: "Send no email and print the invitation link, which lets whoever holds \
                          it join as this address",
            },
            group_option(
                "Also add the address to this custom group, by ID or name; repeat for several",
            ),
            SERVER,
            DRY_RUN,
        ],
        effect: Effect::Modifies("the server's allow list, and sends an invitation"),
        requires: &[Requirement::Server],
        dry_run: true,
        idempotent: false,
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
                summary: "Preview inviting someone",
                args: &["server", "members", "add", "sam@example.com", "--dry-run"],
            },
            Example {
                summary: "Invite someone by email",
                args: &["server", "members", "add", "sam@example.com"],
            },
            Example {
                summary: "Invite an administrator and print the link to send yourself",
                args: &["server", "members", "add", "alex@example.com", "--admin", "--print-link"],
            },
            Example {
                summary: "Invite someone straight into a group",
                args: &["server", "members", "add", "jo@example.com", "--group", "Family"],
            },
        ],
        synonyms: &["invite", "allow", "member", "join", "user", "resend"],
        output_schema: || schema_for!(MemberAddReceipt),
        run: add,
    },
    CommandSpec {
        id: "server.members.remove",
        path: &["server", "members", "remove"],
        aliases: &["rm"],
        summary: "Take an address off the server's allow list",
        description: "Withdraws the address's pending invitation, or disables its account and \
            revokes its sessions, sign-ins, update credentials, download links, and notification \
            subscriptions; the receipt counts what was revoked. Apps already installed stay \
            installed. The server's last administrator cannot be removed: CONFLICT. NOT_FOUND for \
            an address that is not listed. Administrators only. --dry-run reads the allow list \
            and reports what would happen.",
        arguments: &[EMAIL, SERVER, DRY_RUN],
        effect: Effect::Modifies("the server's allow list and the account's access"),
        requires: &[Requirement::Server],
        dry_run: true,
        idempotent: false,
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
                summary: "Preview removing someone",
                args: &["server", "members", "remove", "sam@example.com", "--dry-run"],
            },
            Example {
                summary: "Remove someone",
                args: &["server", "members", "remove", "sam@example.com"],
            },
        ],
        synonyms: &["disable", "revoke", "uninvite", "delete", "kick", "withdraw"],
        output_schema: || schema_for!(MemberRemoveReceipt),
        run: remove,
    },
];

fn members(invocation: &Invocation) -> Result<Response, Failure> {
    let request = ServerMembersRequest {
        server: invocation.string("server"),
        limit: invocation.integer("limit").unwrap_or(50),
        cursor: invocation.string("cursor"),
    };
    execute_server(invocation, |client, progress| client.server_members(request, progress))
}

fn add(invocation: &Invocation) -> Result<Response, Failure> {
    let request = MemberAddRequest {
        server: invocation.string("server"),
        email: invocation.string("email").unwrap_or_default(),
        administrator: invocation.flag("admin"),
        print_link: invocation.flag("print-link"),
        groups: invocation.strings("group"),
        mode: invocation.mode(),
    };
    execute_server(invocation, |client, progress| client.server_member_add(request, progress))
}

fn remove(invocation: &Invocation) -> Result<Response, Failure> {
    let request = MemberRemoveRequest {
        server: invocation.string("server"),
        email: invocation.string("email").unwrap_or_default(),
        mode: invocation.mode(),
    };
    execute_server(invocation, |client, progress| client.server_member_remove(request, progress))
}

/// One row per address: its email, state, role, name, and custom groups.
pub fn member_rows(members: &[ServerMember]) -> Vec<Vec<String>> {
    members
        .iter()
        .map(|member| {
            let state = match (&member.state[..], &member.invitation_expires_at) {
                ("invited", Some(expires)) => format!("invited until {}", date(expires)),
                (state, _) => state.to_string(),
            };
            let groups: Vec<&str> = member.groups.iter().map(|group| group.name.as_str()).collect();
            vec![
                member.email.clone(),
                state,
                member.role.clone(),
                member.name.clone().unwrap_or_default(),
                groups.join(", "),
            ]
        })
        .collect()
}

impl RenderOutput for ServerMembers {
    fn render_text(&self) -> String {
        if self.items.is_empty() {
            return format!("{}'s allow list is empty.", self.server);
        }
        let mut text = table(&member_rows(&self.items));
        if let Some(cursor) = &self.next_cursor {
            text.push_str(&format!("More members: {NAME} server members --cursor {cursor}\n"));
        }
        text
    }
}

impl RenderOutput for MemberAddReceipt {
    fn render_text(&self) -> String {
        let role = if self.role == "administrator" { " as an administrator" } else { "" };
        let groups = if self.groups.is_empty() {
            String::new()
        } else {
            format!(" Groups: {}.", names(&self.groups))
        };
        if self.status == ReceiptStatus::DryRun {
            let action = match self.outcome.as_str() {
                "already-active" => format!("{} already has an account; no invitation", self.email),
                "invited-again" => {
                    format!("Would invite {}{role} again, replacing the earlier link", self.email)
                }
                _ => format!("Would add {}{role} to {}'s allow list", self.email, self.server),
            };
            let delivery = match (self.outcome.as_str(), self.delivery.as_str()) {
                ("already-active", _) => String::new(),
                (_, "link") => " and print the invitation link".into(),
                _ => " and email the invitation".into(),
            };
            return format!("{action}{delivery}.{groups}\nDry run: nothing was changed or sent.\n");
        }
        let mut text = match self.outcome.as_str() {
            "added" => format!("Added {}{role} to {}'s allow list.", self.email, self.server),
            "invited-again" => {
                format!("Invited {}{role} again; the earlier link no longer works.", self.email)
            }
            "already-active" => {
                format!("{} already has an account; no invitation was created.", self.email)
            }
            other => format!("{}: {other}.", self.email),
        };
        text.push_str(&groups);
        match (&self.invitation_url, self.email_sent, &self.email_failure) {
            (Some(url), _, _) => text.push_str(&format!(
                " No email was sent. Send them this link, which lets whoever holds it join as {}:\n  {url}",
                self.email
            )),
            (None, true, _) => text.push_str(" The invitation email was sent."),
            (None, false, Some(failure)) => {
                text.push_str(&format!(" The invitation email was not sent: {failure}."));
            }
            (None, false, None) => {}
        }
        format!("{text}\n")
    }
}

impl RenderOutput for MemberRemoveReceipt {
    fn render_text(&self) -> String {
        if self.status == ReceiptStatus::DryRun {
            let action = match self.outcome.as_str() {
                "invitation-withdrawn" => format!("Would withdraw {}'s invitation", self.email),
                "already-disabled" => format!("{}'s account is already disabled", self.email),
                _ => format!(
                    "Would disable {}'s account and revoke its sign-ins, update credentials, \
                     download links, and notification subscriptions",
                    self.email
                ),
            };
            return format!("{action}.\nDry run: nothing was changed.\n");
        }
        let mut text = match self.outcome.as_str() {
            "invitation-withdrawn" => format!("Withdrew {}'s invitation.", self.email),
            "already-disabled" => format!("{}'s account was already disabled.", self.email),
            "account-disabled" => format!("Disabled {}'s account.", self.email),
            other => format!("{}: {other}.", self.email),
        };
        if let Some(revoked) = &self.revoked {
            text.push_str(&format!(
                " Revoked {} sessions, {} sign-ins, {} update credentials, {} download links, and \
                 {} notification subscriptions; deleted {} launch reports.",
                revoked.sessions,
                revoked.oauth_tokens,
                revoked.update_credentials,
                revoked.grants,
                revoked.push_subscriptions,
                revoked.launch_reports
            ));
        }
        format!("{text}\n")
    }
}
