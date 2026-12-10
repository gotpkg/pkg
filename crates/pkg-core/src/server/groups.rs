//! The server's groups: the built-in All members, and the custom groups of allow-listed addresses
//! administrators make. Each app names the groups that may download it.

use schemars::JsonSchema;
use serde::Serialize;

use crate::server::api::{self, GroupCreate};
use crate::server::catalog::{MAX_PAGE, check_limit};
use crate::server::members::{ServerMember, address, all_members, not_listed};
use crate::server::session::Session;
use crate::{
    Client, Error, ErrorDetails, ErrorKind, Mode, Outcome, Progress, ReceiptStatus, Recovery,
};

/// The longest group name and description the server accepts, in characters.
const MAX_NAME: usize = 100;
const MAX_DESCRIPTION: usize = 500;

#[derive(Debug)]
pub struct ServerGroupsRequest {
    pub server: Option<String>,
    /// 1 to 100.
    pub limit: u64,
    pub cursor: Option<String>,
}

#[derive(Debug)]
pub struct GroupCreateRequest {
    pub server: Option<String>,
    /// Trimmed; unique among the server's groups, All members included, without regard to case.
    pub name: String,
    /// Trimmed; `None` or empty for none.
    pub description: Option<String>,
    pub mode: Mode,
}

#[derive(Debug)]
pub struct GroupRenameRequest {
    pub server: Option<String>,
    /// The custom group: its ID, or its name without regard to case or surrounding spaces.
    pub group: String,
    /// The new name, trimmed.
    pub name: String,
    /// Replaces the description; empty removes it, and `None` keeps it.
    pub description: Option<String>,
    pub mode: Mode,
}

#[derive(Debug)]
pub struct GroupDeleteRequest {
    pub server: Option<String>,
    /// The custom group: its ID or its name.
    pub group: String,
    pub mode: Mode,
}

#[derive(Debug)]
pub struct GroupMembersRequest {
    pub server: Option<String>,
    /// The group: its ID or its name.
    pub group: String,
    /// 1 to 100.
    pub limit: u64,
    pub cursor: Option<String>,
}

/// Addresses to add to or take out of a custom group.
#[derive(Debug)]
pub struct GroupMembershipRequest {
    pub server: Option<String>,
    /// The custom group: its ID or its name.
    pub group: String,
    /// At least one allow-listed address, matched without regard to case or surrounding spaces.
    pub emails: Vec<String>,
    pub mode: Mode,
}

/// A group, named.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct GroupReference {
    pub id: String,
    pub name: String,
    /// Whether this is All members, the built-in group of every invited or active address.
    pub built_in: bool,
}

/// One page of the server's groups: All members first, then custom groups by name.
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ServerGroups {
    pub server: String,
    pub items: Vec<ServerGroup>,
    pub has_more: bool,
    /// Pass as `--cursor` for the next page; null on the last one.
    pub next_cursor: Option<String>,
}

#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ServerGroup {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    /// Whether this is All members, which cannot be renamed, deleted, or changed.
    pub built_in: bool,
    /// The invited or active addresses in the group.
    pub member_count: u64,
    /// The apps the group may download.
    pub app_count: u64,
}

/// What creating a group did, or would do.
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct GroupCreateReceipt {
    pub status: ReceiptStatus,
    pub server: String,
    /// The new group's ID; null in a dry run.
    pub id: Option<String>,
    pub name: String,
    pub description: Option<String>,
}

/// What renaming a group did, or would do.
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct GroupRenameReceipt {
    pub status: ReceiptStatus,
    pub server: String,
    pub id: String,
    pub previous_name: String,
    pub name: String,
    /// The description afterwards; null for none.
    pub description: Option<String>,
}

/// What deleting a group did, or would do.
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct GroupDeleteReceipt {
    pub status: ReceiptStatus,
    pub server: String,
    pub group: GroupReference,
    /// Every app the group could download, by name.
    pub apps: Vec<GroupApp>,
}

/// An app a deleted group could download.
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct GroupApp {
    pub id: String,
    pub name: String,
    /// Whether the group was the app's only group, so that only administrators can see and
    /// download it now (in a dry run: would be able to).
    pub administrator_only: bool,
}

/// One page of a group's addresses.
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct GroupMembers {
    pub server: String,
    pub group: GroupReference,
    pub items: Vec<ServerMember>,
    pub has_more: bool,
    /// Pass as `--cursor` for the next page; null on the last one.
    pub next_cursor: Option<String>,
}

/// What adding addresses to a group, or taking them out, did or would do.
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct GroupMembershipReceipt {
    pub status: ReceiptStatus,
    pub server: String,
    pub group: GroupReference,
    /// One entry per address, in the order given.
    pub addresses: Vec<MembershipChange>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, JsonSchema)]
pub struct MembershipChange {
    pub email: String,
    /// `added` or `already-in-group` when adding; `removed` or `not-in-group` when taking out.
    pub outcome: String,
}

/// A JSON Merge Patch of a custom group's name and description.
#[derive(Serialize)]
struct GroupPatch<'a> {
    name: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<&'a str>,
}

impl Client {
    /// Reads one page of the server's groups, All members first. Administrators only.
    ///
    /// # Errors
    ///
    /// `PermissionDenied` for anyone but an administrator; otherwise as [`Client::server_apps`].
    pub fn server_groups(
        &mut self,
        request: ServerGroupsRequest,
        _progress: &mut dyn FnMut(Progress<'_>),
    ) -> Result<Outcome<ServerGroups>, Error> {
        check_limit(request.limit)?;
        let session = Session::open(&self.settings, request.server.as_deref())?;
        let page = session
            .api()
            .list_groups(Some(request.limit), request.cursor.as_deref())
            .map_err(|error| session.error(error))?;
        Ok(Outcome::new(ServerGroups {
            server: session.origin().to_string(),
            has_more: page.next_cursor.is_some(),
            next_cursor: page.next_cursor,
            items: page.items.into_iter().map(ServerGroup::from).collect(),
        }))
    }

    /// Creates a custom group with no addresses and no apps. A dry run reads the server's groups
    /// and creates nothing.
    ///
    /// # Errors
    ///
    /// `InvalidArgument` for an empty or overlong name or description; `Conflict` for a name
    /// another group has; otherwise as [`Client::server_groups`].
    pub fn server_group_create(
        &mut self,
        request: GroupCreateRequest,
        _progress: &mut dyn FnMut(Progress<'_>),
    ) -> Result<Outcome<GroupCreateReceipt>, Error> {
        let name = group_name(&request.name)?;
        let description = request.description.as_deref().map(group_description).transpose()?;
        let description = description.filter(|text| !text.is_empty()).map(str::to_string);
        let session = Session::open(&self.settings, request.server.as_deref())?;
        let receipt = |status, id, name, description| GroupCreateReceipt {
            status,
            server: session.origin().to_string(),
            id,
            name,
            description,
        };
        if request.mode.is_dry_run() {
            if let Some(taken) = all_groups(&session)?.iter().find(|group| same(&group.name, name))
            {
                return Err(name_taken(&session, &taken.name));
            }
            return Ok(Outcome::new(receipt(
                ReceiptStatus::DryRun,
                None,
                name.to_string(),
                description,
            )));
        }
        let body = GroupCreate { name: name.to_string(), description: description.map(Some) };
        let group = session.api().create_group(&body).map_err(|error| session.error(error))?;
        Ok(Outcome::new(receipt(
            ReceiptStatus::Completed,
            Some(group.id),
            group.name,
            group.description,
        )))
    }

    /// Renames a custom group and optionally replaces its description. A dry run reads the
    /// server's groups and changes nothing.
    ///
    /// # Errors
    ///
    /// `NotFound` for a group the server does not have; `Conflict` for All members or a name
    /// another group has; otherwise as [`Client::server_group_create`].
    pub fn server_group_rename(
        &mut self,
        request: GroupRenameRequest,
        _progress: &mut dyn FnMut(Progress<'_>),
    ) -> Result<Outcome<GroupRenameReceipt>, Error> {
        let name = group_name(&request.name)?;
        let description = request.description.as_deref().map(group_description).transpose()?;
        let session = Session::open(&self.settings, request.server.as_deref())?;
        let groups = all_groups(&session)?;
        let group = find(&session, &groups, &request.group)?;
        refuse_built_in(&session, group, "renamed")?;
        if request.mode.is_dry_run() {
            let taken = groups.iter().find(|other| other.id != group.id && same(&other.name, name));
            if let Some(taken) = taken {
                return Err(name_taken(&session, &taken.name));
            }
            let description = match description {
                Some(text) => (!text.is_empty()).then(|| text.to_string()),
                None => group.description.clone(),
            };
            return Ok(Outcome::new(GroupRenameReceipt {
                status: ReceiptStatus::DryRun,
                server: session.origin().to_string(),
                id: group.id.clone(),
                previous_name: group.name.clone(),
                name: name.to_string(),
                description,
            }));
        }
        let patch = serde_json::to_vec(&GroupPatch { name, description })
            .map_err(|error| Error::internal(format!("cannot encode the change: {error}")))?;
        let length = u64::try_from(patch.len())
            .map_err(|_| Error::internal("the change is too large to send"))?;
        let renamed = session
            .api()
            .update_group(&group.id, &mut patch.as_slice(), length)
            .map_err(|error| session.error(error))?;
        Ok(Outcome::new(GroupRenameReceipt {
            status: ReceiptStatus::Completed,
            server: session.origin().to_string(),
            id: renamed.id,
            previous_name: group.name.clone(),
            name: renamed.name,
            description: renamed.description,
        }))
    }

    /// Deletes a custom group. It loses its addresses and every app stops naming it; an app it
    /// was the only group of is left to administrators only. A dry run reads the group and names
    /// the same apps.
    ///
    /// # Errors
    ///
    /// `NotFound` for a group the server does not have; `Conflict` for All members; otherwise as
    /// [`Client::server_groups`].
    pub fn server_group_delete(
        &mut self,
        request: GroupDeleteRequest,
        _progress: &mut dyn FnMut(Progress<'_>),
    ) -> Result<Outcome<GroupDeleteReceipt>, Error> {
        let session = Session::open(&self.settings, request.server.as_deref())?;
        let groups = all_groups(&session)?;
        let group = find(&session, &groups, &request.group)?;
        refuse_built_in(&session, group, "deleted")?;
        let api = session.api();
        let (status, reference, apps) = if request.mode.is_dry_run() {
            let details = api.get_group(&group.id).map_err(|error| session.error(error))?;
            (ReceiptStatus::DryRun, GroupReference::from(group), details.apps)
        } else {
            let receipt = api.delete_group(&group.id).map_err(|error| session.error(error))?;
            (ReceiptStatus::Completed, GroupReference::from(receipt.group), receipt.apps)
        };
        Ok(Outcome::new(GroupDeleteReceipt {
            status,
            server: session.origin().to_string(),
            group: reference,
            apps: apps.into_iter().map(GroupApp::from).collect(),
        }))
    }

    /// Reads one page of a group's addresses; for All members, every invited or active address.
    ///
    /// # Errors
    ///
    /// `NotFound` for a group the server does not have; otherwise as [`Client::server_groups`].
    pub fn server_group_members(
        &mut self,
        request: GroupMembersRequest,
        _progress: &mut dyn FnMut(Progress<'_>),
    ) -> Result<Outcome<GroupMembers>, Error> {
        check_limit(request.limit)?;
        let session = Session::open(&self.settings, request.server.as_deref())?;
        let groups = all_groups(&session)?;
        let group = find(&session, &groups, &request.group)?;
        let page = session
            .api()
            .list_group_members(&group.id, Some(request.limit), request.cursor.as_deref())
            .map_err(|error| session.error(error))?;
        Ok(Outcome::new(GroupMembers {
            server: session.origin().to_string(),
            group: GroupReference::from(group),
            has_more: page.next_cursor.is_some(),
            next_cursor: page.next_cursor,
            items: page.items.into_iter().map(ServerMember::from).collect(),
        }))
    }

    /// Adds invited or active addresses to a custom group. It reads the allow list first and
    /// changes nothing when any address is unlisted or disabled. A dry run changes nothing.
    ///
    /// # Errors
    ///
    /// `InvalidArgument` without addresses or for something that is not one; `NotFound` for a
    /// group the server does not have or an address not on the allow list; `Conflict` for All
    /// members or a disabled address; otherwise as [`Client::server_groups`]. An error after the
    /// first change lists the addresses already added in `ErrorDetails::completed`.
    pub fn server_group_members_add(
        &mut self,
        request: GroupMembershipRequest,
        _progress: &mut dyn FnMut(Progress<'_>),
    ) -> Result<Outcome<GroupMembershipReceipt>, Error> {
        change_membership(&self.settings, request, true)
    }

    /// Takes addresses out of a custom group. It reads the allow list first and changes nothing
    /// when any address is unlisted. A dry run changes nothing.
    ///
    /// # Errors
    ///
    /// As [`Client::server_group_members_add`], but a disabled address is no refusal: it belongs
    /// to no group.
    pub fn server_group_members_remove(
        &mut self,
        request: GroupMembershipRequest,
        _progress: &mut dyn FnMut(Progress<'_>),
    ) -> Result<Outcome<GroupMembershipReceipt>, Error> {
        change_membership(&self.settings, request, false)
    }
}

fn change_membership(
    settings: &crate::Settings,
    request: GroupMembershipRequest,
    add: bool,
) -> Result<Outcome<GroupMembershipReceipt>, Error> {
    if request.emails.is_empty() {
        return Err(Error::invalid_argument("name at least one address")
            .with_details(ErrorDetails { argument: Some("email".into()), ..Default::default() }));
    }
    let mut emails: Vec<String> = Vec::new();
    for email in &request.emails {
        let email = address(email)?;
        if !emails.contains(&email) {
            emails.push(email);
        }
    }
    let session = Session::open(settings, request.server.as_deref())?;
    let groups = all_groups(&session)?;
    let group = find(&session, &groups, &request.group)?;
    refuse_built_in(&session, group, "changed")?;
    let members = all_members(&session)?;
    let mut addresses = Vec::new();
    for email in &emails {
        let member = members
            .iter()
            .find(|member| member.email == *email)
            .ok_or_else(|| not_listed(&session, email))?;
        if add && member.state == "disabled" {
            return Err(Error::new(
                ErrorKind::Conflict,
                format!("{email} is disabled; only invited or active addresses join groups"),
            )
            .with_details(ErrorDetails {
                server: Some(session.origin().to_string()),
                reason: Some("member.disabled".into()),
                value: Some(email.clone()),
                ..Default::default()
            }));
        }
        let listed = member.groups.iter().any(|other| other.id == group.id);
        let outcome = match (add, listed) {
            (true, true) => "already-in-group",
            (true, false) => "added",
            (false, true) => "removed",
            (false, false) => "not-in-group",
        };
        addresses.push(MembershipChange { email: email.clone(), outcome: outcome.into() });
    }
    let status = if request.mode.is_dry_run() {
        ReceiptStatus::DryRun
    } else {
        let api = session.api();
        let mut completed = Vec::new();
        for email in &emails {
            let changed = if add {
                api.add_group_member(&group.id, email)
            } else {
                api.remove_group_member(&group.id, email)
            };
            if let Err(error) = changed {
                let mut error = session.error(error);
                if !completed.is_empty() {
                    error.details.completed = Some(completed);
                }
                return Err(error);
            }
            completed.push(email.clone());
        }
        ReceiptStatus::Completed
    };
    Ok(Outcome::new(GroupMembershipReceipt {
        status,
        server: session.origin().to_string(),
        group: GroupReference::from(group),
        addresses,
    }))
}

/// Every group the server has, All members first.
pub(crate) fn all_groups(session: &Session) -> Result<Vec<api::Group>, Error> {
    let mut groups = Vec::new();
    let mut cursor: Option<String> = None;
    loop {
        let page = session
            .api()
            .list_groups(Some(MAX_PAGE), cursor.as_deref())
            .map_err(|error| session.error(error))?;
        groups.extend(page.items);
        match page.next_cursor {
            Some(next) => cursor = Some(next),
            None => return Ok(groups),
        }
    }
}

/// The group `name` means: an ID, else a name compared without regard to case or surrounding
/// spaces.
pub(crate) fn find<'a>(
    session: &Session,
    groups: &'a [api::Group],
    name: &str,
) -> Result<&'a api::Group, Error> {
    groups
        .iter()
        .find(|group| group.id == name)
        .or_else(|| groups.iter().find(|group| same(&group.name, name)))
        .ok_or_else(|| {
            Error::not_found(format!("{} has no group {}", session.origin(), name.trim()))
                .with_details(ErrorDetails {
                    server: Some(session.origin().to_string()),
                    argument: Some("group".into()),
                    value: Some(name.to_string()),
                    ..Default::default()
                })
                .recover(Recovery::ServerGroups)
        })
}

/// The groups `names` mean, each once, in the order first named.
pub(crate) fn find_all(
    session: &Session,
    groups: &[api::Group],
    names: &[String],
) -> Result<Vec<GroupReference>, Error> {
    let mut found: Vec<GroupReference> = Vec::new();
    for name in names {
        let group = GroupReference::from(find(session, groups, name)?);
        if !found.contains(&group) {
            found.push(group);
        }
    }
    Ok(found)
}

/// All members first, then by name: the order the server lists groups in.
pub(crate) fn sort(groups: &mut [GroupReference]) {
    groups.sort_by_key(|group| (!group.built_in, group.name.to_lowercase()));
}

/// The server's code for All members named together with a custom group.
const ALL_MEMBERS_COMBINED: &str = "app.all-members-combined";

/// Refuses the groups an app is to have when they name All members together with a custom group:
/// All members already holds everyone a custom group can, so an app has it alone or not at all.
pub(crate) fn refuse_combined(session: &Session, groups: &[GroupReference]) -> Result<(), Error> {
    if groups.iter().any(|group| group.built_in) && groups.iter().any(|group| !group.built_in) {
        return Err(all_members_combined(session));
    }
    Ok(())
}

/// The server's refusal of All members named together with a custom group, worded as pkg's own.
pub(crate) fn explain_combined(session: &Session, error: Error) -> Error {
    if error.details.reason.as_deref() == Some(ALL_MEMBERS_COMBINED) {
        all_members_combined(session)
    } else {
        error
    }
}

fn all_members_combined(session: &Session) -> Error {
    Error::invalid_argument(
        "All members already includes everyone a custom group can, so it is never combined with a \
         custom group",
    )
    .with_details(ErrorDetails {
        server: Some(session.origin().to_string()),
        argument: Some("group".into()),
        reason: Some(ALL_MEMBERS_COMBINED.into()),
        ..Default::default()
    })
    .recover(Recovery::AllMembersAlone)
}

/// Refuses to change All members.
pub(crate) fn refuse_built_in(
    session: &Session,
    group: &api::Group,
    change: &str,
) -> Result<(), Error> {
    if !group.built_in {
        return Ok(());
    }
    Err(Error::new(
        ErrorKind::Conflict,
        format!(
            "{} always holds every invited or active address and cannot be {change}",
            group.name
        ),
    )
    .with_details(ErrorDetails {
        server: Some(session.origin().to_string()),
        reason: Some("group.built-in".into()),
        value: Some(group.id.clone()),
        ..Default::default()
    }))
}

fn name_taken(session: &Session, existing: &str) -> Error {
    Error::new(
        ErrorKind::Conflict,
        format!("{} already has a group named {existing}", session.origin()),
    )
    .with_details(ErrorDetails {
        server: Some(session.origin().to_string()),
        reason: Some("group.name-taken".into()),
        value: Some(existing.to_string()),
        ..Default::default()
    })
    .recover(Recovery::ServerGroups)
}

/// Whether two names are the same group's, as the server compares them.
fn same(left: &str, right: &str) -> bool {
    left.trim().to_lowercase() == right.trim().to_lowercase()
}

fn group_name(name: &str) -> Result<&str, Error> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > MAX_NAME {
        return Err(Error::invalid_argument(format!(
            "a group's name has 1 to {MAX_NAME} characters besides surrounding spaces"
        ))
        .with_details(ErrorDetails {
            argument: Some("name".into()),
            value: Some(name.to_string()),
            ..Default::default()
        }));
    }
    Ok(name)
}

fn group_description(description: &str) -> Result<&str, Error> {
    let description = description.trim();
    if description.chars().count() > MAX_DESCRIPTION {
        return Err(Error::invalid_argument(format!(
            "a group's description has at most {MAX_DESCRIPTION} characters"
        ))
        .with_details(ErrorDetails {
            argument: Some("description".into()),
            ..Default::default()
        }));
    }
    Ok(description)
}

impl From<api::Group> for ServerGroup {
    fn from(group: api::Group) -> ServerGroup {
        ServerGroup {
            id: group.id,
            name: group.name,
            description: group.description,
            built_in: group.built_in,
            member_count: group.member_count,
            app_count: group.app_count,
        }
    }
}

impl From<&api::Group> for GroupReference {
    fn from(group: &api::Group) -> GroupReference {
        GroupReference { id: group.id.clone(), name: group.name.clone(), built_in: group.built_in }
    }
}

impl From<api::GroupReference> for GroupReference {
    fn from(group: api::GroupReference) -> GroupReference {
        GroupReference { id: group.id, name: group.name, built_in: group.built_in }
    }
}

impl From<api::GroupApp> for GroupApp {
    fn from(app: api::GroupApp) -> GroupApp {
        GroupApp { id: app.id, name: app.name, administrator_only: app.sole_group }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_match_without_regard_to_case_or_surrounding_spaces() {
        assert!(same("Beta Testers", "  beta TESTERS "));
        assert!(!same("Beta Testers", "Beta-Testers"));
    }

    #[test]
    fn groups_sort_all_members_first_then_by_name() {
        let group = |id: &str, name: &str| GroupReference {
            id: id.into(),
            name: name.into(),
            built_in: id == "all-members",
        };
        let mut groups =
            vec![group("g2", "family"), group("all-members", "All members"), group("g1", "Beta")];
        sort(&mut groups);
        let names: Vec<&str> = groups.iter().map(|group| group.name.as_str()).collect();
        assert_eq!(names, ["All members", "Beta", "family"]);
    }
}
