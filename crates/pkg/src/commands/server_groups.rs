//! `pkg server groups` and its subcommands: All members and the custom groups that decide who may
//! download each app.

use pkg_core::ReceiptStatus;
use pkg_core::server::{
    GroupCreateReceipt, GroupCreateRequest, GroupDeleteReceipt, GroupDeleteRequest, GroupMembers,
    GroupMembersRequest, GroupMembershipReceipt, GroupMembershipRequest, GroupReference,
    GroupRenameReceipt, GroupRenameRequest, ServerGroups, ServerGroupsRequest,
};
use schemars::schema_for;

use super::common::{execute_server, table};
use super::list::CURSOR;
use super::server::{PAGE_LIMIT, SERVER};
use super::server_members::member_rows;
use crate::NAME;
use crate::failure::{ErrorCode, Failure};
use crate::invocation::Invocation;
use crate::registry::{
    ArgumentKind, ArgumentSpec, CommandSpec, DRY_RUN, Effect, Example, Requirement, ValueKind,
};
use crate::response::{RenderOutput, Response};

/// `<group>`, the group a command acts on.
const GROUP: ArgumentSpec = ArgumentSpec {
    name: "group",
    kind: ArgumentKind::Positional,
    value: ValueKind::String,
    required: true,
    default: None,
    multiple: false,
    summary: "The group: its ID, or its name without regard to case or surrounding spaces",
};

const EMAILS: ArgumentSpec = ArgumentSpec {
    name: "email",
    kind: ArgumentKind::Positional,
    value: ValueKind::String,
    required: true,
    default: None,
    multiple: true,
    summary: "The addresses, matched without regard to case or surrounding spaces",
};

const DESCRIPTION: ArgumentSpec = ArgumentSpec {
    name: "description",
    kind: ArgumentKind::Option,
    value: ValueKind::String,
    required: false,
    default: None,
    multiple: false,
    summary: "What the group is for, up to 500 characters; empty for none",
};

/// `--group`, repeatable, as a command that takes groups for something else declares it.
pub const fn group_option(summary: &'static str) -> ArgumentSpec {
    ArgumentSpec {
        name: "group",
        kind: ArgumentKind::Option,
        value: ValueKind::String,
        required: false,
        default: None,
        multiple: true,
        summary,
    }
}

const READ_ERRORS: &[ErrorCode] = &[
    ErrorCode::InvalidArgument,
    ErrorCode::NotFound,
    ErrorCode::PreconditionFailed,
    ErrorCode::Unauthenticated,
    ErrorCode::PermissionDenied,
    ErrorCode::Unavailable,
];

const CHANGE_ERRORS: &[ErrorCode] = &[
    ErrorCode::InvalidArgument,
    ErrorCode::NotFound,
    ErrorCode::PreconditionFailed,
    ErrorCode::Unauthenticated,
    ErrorCode::PermissionDenied,
    ErrorCode::Conflict,
    ErrorCode::Unavailable,
];

pub static COMMANDS: &[CommandSpec] = &[
    CommandSpec {
        id: "server.groups",
        path: &["server", "groups"],
        aliases: &[],
        summary: "List the groups that decide who may download each app",
        description: "Lists one page of the server's groups: All members first, the built-in group \
            of every invited or active address, then the custom groups by name, each with its ID, \
            description, how many addresses it holds, and how many apps it may download. Commands \
            that take a group accept its ID or its name, matched without regard to case or \
            surrounding spaces. Administrators only; others get PERMISSION_DENIED. Never changes \
            anything.",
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
        examples: &[Example { summary: "List the groups", args: &["server", "groups"] }],
        synonyms: &["audiences", "circles", "teams", "permissions", "access", "all members"],
        output_schema: || schema_for!(ServerGroups),
        run: list,
    },
    CommandSpec {
        id: "server.groups.create",
        path: &["server", "groups", "create"],
        aliases: &[],
        summary: "Create a custom group of addresses",
        description: "Creates a custom group with no addresses and no apps. Its name, trimmed, must \
            differ from every other group's, All members included, without regard to case: a \
            taken name is CONFLICT. Add addresses with `pkg server groups members add` and let it \
            download an app with `pkg server apps access`. Administrators only. --dry-run reads \
            the groups, reports what would happen, and creates nothing.",
        arguments: &[
            ArgumentSpec {
                name: "name",
                kind: ArgumentKind::Positional,
                value: ValueKind::String,
                required: true,
                default: None,
                multiple: false,
                summary: "The group's name, 1 to 100 characters",
            },
            DESCRIPTION,
            SERVER,
            DRY_RUN,
        ],
        effect: Effect::Modifies("the server's groups"),
        requires: &[Requirement::Server],
        dry_run: true,
        idempotent: false,
        errors: CHANGE_ERRORS,
        examples: &[
            Example {
                summary: "Preview creating a group",
                args: &[
                    "server",
                    "groups",
                    "create",
                    "Beta Testers",
                    "--description",
                    "Early builds",
                    "--dry-run",
                ],
            },
            Example {
                summary: "Create a group",
                args: &[
                    "server",
                    "groups",
                    "create",
                    "Beta Testers",
                    "--description",
                    "Early builds",
                ],
            },
        ],
        synonyms: &["add", "new", "make", "audience", "circle"],
        output_schema: || schema_for!(GroupCreateReceipt),
        run: create,
    },
    CommandSpec {
        id: "server.groups.rename",
        path: &["server", "groups", "rename"],
        aliases: &[],
        summary: "Rename a custom group or change its description",
        description: "Renames a custom group; --description also replaces its description, and an \
            empty one removes it. The new name must differ from every other group's without \
            regard to case: a taken name is CONFLICT. All members cannot be renamed: CONFLICT. \
            NOT_FOUND for a group the server does not have. Administrators only. --dry-run reads \
            the groups, reports what would happen, and changes nothing.",
        arguments: &[
            GROUP,
            ArgumentSpec {
                name: "new-name",
                kind: ArgumentKind::Positional,
                value: ValueKind::String,
                required: true,
                default: None,
                multiple: false,
                summary: "The group's new name, 1 to 100 characters; its current one to change only \
                          the description",
            },
            DESCRIPTION,
            SERVER,
            DRY_RUN,
        ],
        effect: Effect::Modifies("the server's groups"),
        requires: &[Requirement::Server],
        dry_run: true,
        idempotent: false,
        errors: CHANGE_ERRORS,
        examples: &[
            Example {
                summary: "Preview renaming a group",
                args: &["server", "groups", "rename", "Family", "Close family", "--dry-run"],
            },
            Example {
                summary: "Rename a group and describe it",
                args: &[
                    "server",
                    "groups",
                    "rename",
                    "Family",
                    "Close family",
                    "--description",
                    "Everyone at home",
                ],
            },
        ],
        synonyms: &["edit", "update", "describe", "change", "name"],
        output_schema: || schema_for!(GroupRenameReceipt),
        run: rename,
    },
    CommandSpec {
        id: "server.groups.delete",
        path: &["server", "groups", "delete"],
        aliases: &["rm"],
        summary: "Delete a custom group",
        description: "Deletes a custom group: its addresses leave it, and every app stops naming \
            it. An app it was the only group of is left to administrators only and never falls \
            back to All members; the receipt lists every app the group could download and marks \
            those. All members cannot be deleted: CONFLICT. NOT_FOUND for a group the server does \
            not have. Administrators only. --dry-run reads the group and names the same apps.",
        arguments: &[GROUP, SERVER, DRY_RUN],
        effect: Effect::Modifies("the server's groups and the apps that name the group"),
        requires: &[Requirement::Server],
        dry_run: true,
        idempotent: false,
        errors: CHANGE_ERRORS,
        examples: &[
            Example {
                summary: "See which apps would be left to administrators only",
                args: &["server", "groups", "delete", "Family", "--dry-run"],
            },
            Example { summary: "Delete a group", args: &["server", "groups", "delete", "Family"] },
        ],
        synonyms: &["remove", "drop", "destroy"],
        output_schema: || schema_for!(GroupDeleteReceipt),
        run: delete,
    },
    CommandSpec {
        id: "server.groups.members",
        path: &["server", "groups", "members"],
        aliases: &[],
        summary: "List a group's addresses",
        description: "Lists one page of a group's addresses in address order, each with its state, \
            role, name, and custom groups, as `pkg server members` does; for All members, every \
            invited or active address. NOT_FOUND for a group the server does not have. \
            Administrators only. Never changes anything.",
        arguments: &[GROUP, SERVER, PAGE_LIMIT, CURSOR],
        effect: Effect::Reads,
        requires: &[Requirement::Server],
        dry_run: false,
        idempotent: true,
        errors: READ_ERRORS,
        examples: &[
            Example {
                summary: "List a group's addresses",
                args: &["server", "groups", "members", "Family"],
            },
            Example {
                summary: "List everyone All members holds",
                args: &["server", "groups", "members", "All members"],
            },
        ],
        synonyms: &["who", "people", "users", "addresses", "list"],
        output_schema: || schema_for!(GroupMembers),
        run: members,
    },
    CommandSpec {
        id: "server.groups.members.add",
        path: &["server", "groups", "members", "add"],
        aliases: &[],
        summary: "Add addresses to a custom group",
        description: "Adds invited or active addresses on the allow list to a custom group, before \
            or after they join. pkg reads the allow list first and changes nothing when any \
            address is not on it (NOT_FOUND) or is disabled (CONFLICT). All members cannot be \
            changed: CONFLICT. The receipt says, address by address, whether it was `added` or \
            `already-in-group`. Administrators only. --dry-run reads the groups and the allow list \
            and changes nothing.",
        arguments: &[GROUP, EMAILS, SERVER, DRY_RUN],
        effect: Effect::Modifies("the group's addresses, and so which apps they may download"),
        requires: &[Requirement::Server],
        dry_run: true,
        idempotent: true,
        errors: CHANGE_ERRORS,
        examples: &[
            Example {
                summary: "Preview adding someone to a group",
                args: &[
                    "server",
                    "groups",
                    "members",
                    "add",
                    "Family",
                    "sam@example.com",
                    "--dry-run",
                ],
            },
            Example {
                summary: "Add someone to a group",
                args: &["server", "groups", "members", "add", "Family", "sam@example.com"],
            },
        ],
        synonyms: &["join", "include", "grant", "allow", "invite"],
        output_schema: || schema_for!(GroupMembershipReceipt),
        run: add,
    },
    CommandSpec {
        id: "server.groups.members.remove",
        path: &["server", "groups", "members", "remove"],
        aliases: &["rm"],
        summary: "Take addresses out of a custom group",
        description: "Takes addresses out of a custom group. They lose access at once to every app \
            they could download only through it, download links they hold included; apps already \
            installed stay installed. pkg reads the allow list first and changes nothing when any \
            address is not on it (NOT_FOUND). All members cannot be changed: CONFLICT. The \
            receipt says, address by address, whether it was `removed` or `not-in-group`. \
            Administrators only. --dry-run reads the groups and the allow list and changes \
            nothing.",
        arguments: &[GROUP, EMAILS, SERVER, DRY_RUN],
        effect: Effect::Modifies("the group's addresses, and so which apps they may download"),
        requires: &[Requirement::Server],
        dry_run: true,
        idempotent: true,
        errors: CHANGE_ERRORS,
        examples: &[
            Example {
                summary: "Preview taking someone out of a group",
                args: &[
                    "server",
                    "groups",
                    "members",
                    "remove",
                    "Family",
                    "noah@example.com",
                    "--dry-run",
                ],
            },
            Example {
                summary: "Take someone out of a group",
                args: &["server", "groups", "members", "remove", "Family", "noah@example.com"],
            },
        ],
        synonyms: &["revoke", "exclude", "kick", "leave", "delete"],
        output_schema: || schema_for!(GroupMembershipReceipt),
        run: remove,
    },
];

fn list(invocation: &Invocation) -> Result<Response, Failure> {
    let request = ServerGroupsRequest {
        server: invocation.string("server"),
        limit: invocation.integer("limit").unwrap_or(50),
        cursor: invocation.string("cursor"),
    };
    execute_server(invocation, |client, progress| client.server_groups(request, progress))
}

fn create(invocation: &Invocation) -> Result<Response, Failure> {
    let request = GroupCreateRequest {
        server: invocation.string("server"),
        name: invocation.string("name").unwrap_or_default(),
        description: invocation.string("description"),
        mode: invocation.mode(),
    };
    execute_server(invocation, |client, progress| client.server_group_create(request, progress))
}

fn rename(invocation: &Invocation) -> Result<Response, Failure> {
    let request = GroupRenameRequest {
        server: invocation.string("server"),
        group: invocation.string("group").unwrap_or_default(),
        name: invocation.string("new-name").unwrap_or_default(),
        description: invocation.string("description"),
        mode: invocation.mode(),
    };
    execute_server(invocation, |client, progress| client.server_group_rename(request, progress))
}

fn delete(invocation: &Invocation) -> Result<Response, Failure> {
    let request = GroupDeleteRequest {
        server: invocation.string("server"),
        group: invocation.string("group").unwrap_or_default(),
        mode: invocation.mode(),
    };
    execute_server(invocation, |client, progress| client.server_group_delete(request, progress))
}

fn members(invocation: &Invocation) -> Result<Response, Failure> {
    let request = GroupMembersRequest {
        server: invocation.string("server"),
        group: invocation.string("group").unwrap_or_default(),
        limit: invocation.integer("limit").unwrap_or(50),
        cursor: invocation.string("cursor"),
    };
    execute_server(invocation, |client, progress| client.server_group_members(request, progress))
}

fn membership(invocation: &Invocation) -> GroupMembershipRequest {
    GroupMembershipRequest {
        server: invocation.string("server"),
        group: invocation.string("group").unwrap_or_default(),
        emails: invocation.strings("email"),
        mode: invocation.mode(),
    }
}

fn add(invocation: &Invocation) -> Result<Response, Failure> {
    let request = membership(invocation);
    execute_server(invocation, |client, progress| {
        client.server_group_members_add(request, progress)
    })
}

fn remove(invocation: &Invocation) -> Result<Response, Failure> {
    let request = membership(invocation);
    execute_server(invocation, |client, progress| {
        client.server_group_members_remove(request, progress)
    })
}

/// Names as a person lists them: `Family`, `All members and Family`, `A, B and C`.
pub fn names(groups: &[GroupReference]) -> String {
    match groups {
        [] => String::new(),
        [only] => only.name.clone(),
        [rest @ .., last] => {
            let rest: Vec<&str> = rest.iter().map(|group| group.name.as_str()).collect();
            format!("{} and {}", rest.join(", "), last.name)
        }
    }
}

/// `1 address`, `3 apps`.
fn count(number: u64, one: &str, many: &str) -> String {
    format!("{number} {}", if number == 1 { one } else { many })
}

const DRY_RUN_LINE: &str = "Dry run: nothing was changed.\n";

impl RenderOutput for ServerGroups {
    fn render_text(&self) -> String {
        if self.items.is_empty() {
            return "No groups on this page.\n".into();
        }
        let rows: Vec<Vec<String>> = self
            .items
            .iter()
            .map(|group| {
                let description = if group.built_in {
                    "built in: every invited or active address".to_string()
                } else {
                    group.description.clone().unwrap_or_default()
                };
                vec![
                    group.name.clone(),
                    count(group.member_count, "address", "addresses"),
                    count(group.app_count, "app", "apps"),
                    description,
                ]
            })
            .collect();
        let mut text = table(&rows);
        if let Some(cursor) = &self.next_cursor {
            text.push_str(&format!("More groups: {NAME} server groups --cursor {cursor}\n"));
        }
        text
    }
}

impl RenderOutput for GroupCreateReceipt {
    fn render_text(&self) -> String {
        match (&self.status, &self.id) {
            (ReceiptStatus::Completed, Some(id)) => {
                format!("Created the group {} (ID {id}) on {}.\n", self.name, self.server)
            }
            _ => format!("Would create the group {}.\n{DRY_RUN_LINE}", self.name),
        }
    }
}

impl RenderOutput for GroupRenameReceipt {
    fn render_text(&self) -> String {
        let renamed = self.previous_name != self.name;
        let headline = match (self.status, renamed) {
            (ReceiptStatus::DryRun, true) => {
                format!("Would rename {} to {}.", self.previous_name, self.name)
            }
            (ReceiptStatus::DryRun, false) => format!("Would update {}.", self.name),
            (_, true) => format!("Renamed {} to {}.", self.previous_name, self.name),
            (_, false) => format!("Updated {}.", self.name),
        };
        match self.status {
            ReceiptStatus::DryRun => format!("{headline}\n{DRY_RUN_LINE}"),
            ReceiptStatus::Completed => format!("{headline}\n"),
        }
    }
}

impl RenderOutput for GroupDeleteReceipt {
    fn render_text(&self) -> String {
        let dry_run = self.status == ReceiptStatus::DryRun;
        let mut text = if dry_run {
            format!("Would delete the group {}.", self.group.name)
        } else {
            format!("Deleted the group {}.", self.group.name)
        };
        if self.apps.is_empty() {
            text.push_str(" No app named it.\n");
        } else {
            text.push_str(" Apps it could download:\n");
            let rows: Vec<Vec<String>> = self
                .apps
                .iter()
                .map(|app| {
                    let consequence = match (app.administrator_only, dry_run) {
                        (true, true) => "would be left to administrators only",
                        (true, false) => "now administrators only",
                        (false, true) => "would keep its other groups",
                        (false, false) => "keeps its other groups",
                    };
                    vec![app.name.clone(), consequence.to_string()]
                })
                .collect();
            text.push_str(&table(&rows));
        }
        if dry_run {
            text.push_str(DRY_RUN_LINE);
        }
        text
    }
}

impl RenderOutput for GroupMembers {
    fn render_text(&self) -> String {
        if self.items.is_empty() {
            return format!("{} has no addresses.\n", self.group.name);
        }
        let mut text = table(&member_rows(&self.items));
        if let Some(cursor) = &self.next_cursor {
            text.push_str(&format!(
                "More addresses: {NAME} server groups members {} --cursor {cursor}\n",
                self.group.id
            ));
        }
        text
    }
}

impl RenderOutput for GroupMembershipReceipt {
    fn render_text(&self) -> String {
        let group = &self.group.name;
        let dry_run = self.status == ReceiptStatus::DryRun;
        let mut text = String::new();
        for change in &self.addresses {
            let email = &change.email;
            let line = match (change.outcome.as_str(), dry_run) {
                ("added", true) => format!("Would add {email} to {group}."),
                ("added", false) => format!("Added {email} to {group}."),
                ("removed", true) => format!("Would take {email} out of {group}."),
                ("removed", false) => format!("Took {email} out of {group}."),
                ("already-in-group", true) => format!("{email} is already in {group}."),
                ("already-in-group", false) => format!("{email} was already in {group}."),
                ("not-in-group", true) => format!("{email} is not in {group}."),
                ("not-in-group", false) => format!("{email} was not in {group}."),
                (other, _) => format!("{email}: {other}."),
            };
            text.push_str(&line);
            text.push('\n');
        }
        if dry_run {
            text.push_str(DRY_RUN_LINE);
        }
        text
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn group_names_read_as_a_list() {
        let group =
            |name: &str| GroupReference { id: name.into(), name: name.into(), built_in: false };
        assert_eq!(names(&[]), "");
        assert_eq!(names(&[group("Family")]), "Family");
        assert_eq!(names(&[group("A"), group("B"), group("C")]), "A, B and C");
    }
}
