//! The server's allow list: who may join, and in what role.

use schemars::JsonSchema;
use serde::Serialize;

use crate::server::api::{self, MemberPut, MemberPutDelivery, RoleInput};
use crate::server::catalog::{MAX_PAGE, check_limit};
use crate::server::groups::{self, GroupReference};
use crate::server::session::Session;
use crate::{
    Client, Error, ErrorDetails, ErrorKind, Mode, Outcome, Progress, ReceiptStatus, Recovery,
};

#[derive(Debug)]
pub struct ServerMembersRequest {
    pub server: Option<String>,
    /// 1 to 100.
    pub limit: u64,
    pub cursor: Option<String>,
}

#[derive(Debug)]
pub struct MemberAddRequest {
    pub server: Option<String>,
    pub email: String,
    /// Make the address an administrator.
    pub administrator: bool,
    /// Send no email and return the invitation link instead.
    pub print_link: bool,
    /// Custom groups to add the address to, by ID or name; it keeps those it already belongs to.
    pub groups: Vec<String>,
    pub mode: Mode,
}

#[derive(Debug)]
pub struct MemberRemoveRequest {
    pub server: Option<String>,
    pub email: String,
    pub mode: Mode,
}

/// One page of the allow list.
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ServerMembers {
    pub server: String,
    pub items: Vec<ServerMember>,
    pub has_more: bool,
    /// Pass as `--cursor` for the next page; null on the last one.
    pub next_cursor: Option<String>,
}

#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ServerMember {
    pub email: String,
    /// `invited`, `active`, or `disabled`; other values may appear.
    pub state: String,
    /// `member` or `administrator`; other values may appear.
    pub role: String,
    /// The account's stable ID once the address has joined.
    pub member_id: Option<String>,
    /// The account's display name once the address has joined.
    pub name: Option<String>,
    /// When the newest invitation link stops working; null when none is outstanding.
    pub invitation_expires_at: Option<String>,
    pub added_at: String,
    /// The custom groups listing the address; every invited or active address also belongs to
    /// All members, which is not listed.
    pub groups: Vec<GroupReference>,
}

/// What adding an address did, or would do.
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct MemberAddReceipt {
    pub status: ReceiptStatus,
    pub server: String,
    pub email: String,
    /// The address's role afterwards.
    pub role: String,
    /// `added` (newly invited), `invited-again` (a new invitation replaced the old one), or
    /// `already-active` (an account exists; no invitation); other values may appear.
    pub outcome: String,
    /// `email` or `link`.
    pub delivery: String,
    /// Whether the invitation email was accepted for delivery; false in a dry run.
    pub email_sent: bool,
    /// Why the requested email could not be sent.
    pub email_failure: Option<String>,
    /// The invitation link, only with `print_link` and not in a dry run. Anyone holding it can
    /// join as this address until it is used, expires, or is replaced.
    pub invitation_url: Option<String>,
    /// The custom groups listing the address afterwards.
    pub groups: Vec<GroupReference>,
}

/// What removing an address did, or would do.
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct MemberRemoveReceipt {
    pub status: ReceiptStatus,
    pub server: String,
    pub email: String,
    /// `invitation-withdrawn`, `account-disabled`, or `already-disabled`; other values may
    /// appear.
    pub outcome: String,
    /// What the removal revoked; null in a dry run.
    pub revoked: Option<Revoked>,
}

#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Revoked {
    pub sessions: u64,
    pub oauth_tokens: u64,
    pub update_credentials: u64,
    pub grants: u64,
    pub push_subscriptions: u64,
    pub launch_reports: u64,
}

impl Client {
    /// Reads one page of the allow list. Administrators only.
    ///
    /// # Errors
    ///
    /// `PermissionDenied` for a member who is not an administrator; otherwise as
    /// [`Client::server_apps`].
    pub fn server_members(
        &mut self,
        request: ServerMembersRequest,
        _progress: &mut dyn FnMut(Progress<'_>),
    ) -> Result<Outcome<ServerMembers>, Error> {
        check_limit(request.limit)?;
        let session = Session::open(&self.settings, request.server.as_deref())?;
        let page = session
            .api()
            .list_members(Some(request.limit), request.cursor.as_deref())
            .map_err(|error| session.error(error))?;
        Ok(Outcome::new(ServerMembers {
            server: session.origin().to_string(),
            has_more: page.next_cursor.is_some(),
            next_cursor: page.next_cursor,
            items: page.items.into_iter().map(ServerMember::from).collect(),
        }))
    }

    /// Allow-lists an address and invites it, or invites a listed address again, adding it to
    /// the request's custom groups in the same write. A dry run reads the allow list, and the
    /// groups when there are any, and sends nothing.
    ///
    /// # Errors
    ///
    /// `InvalidArgument` for something that is not an email address; `NotFound` for a group the
    /// server does not have; `Conflict` for All members, which cannot be joined; otherwise as
    /// [`Client::server_members`].
    pub fn server_member_add(
        &mut self,
        request: MemberAddRequest,
        _progress: &mut dyn FnMut(Progress<'_>),
    ) -> Result<Outcome<MemberAddReceipt>, Error> {
        let email = address(&request.email)?;
        let session = Session::open(&self.settings, request.server.as_deref())?;
        let delivery = if request.print_link { "link" } else { "email" };
        let groups = custom_groups(&session, &request.groups)?;
        if request.mode.is_dry_run() {
            let listed = listed(&session, &email)?;
            let (outcome, role) = match &listed {
                None => ("added", None),
                Some(member) if member.state == "active" => {
                    ("already-active", Some(member.role.clone()))
                }
                Some(member) => ("invited-again", Some(member.role.clone())),
            };
            let role = if request.administrator {
                "administrator".to_string()
            } else {
                role.unwrap_or_else(|| "member".into())
            };
            let mut afterwards: Vec<GroupReference> = listed
                .map(|member| member.groups.into_iter().map(GroupReference::from).collect())
                .unwrap_or_default();
            for group in groups {
                if !afterwards.contains(&group) {
                    afterwards.push(group);
                }
            }
            groups::sort(&mut afterwards);
            return Ok(Outcome::new(MemberAddReceipt {
                status: ReceiptStatus::DryRun,
                server: session.origin().to_string(),
                email,
                role,
                outcome: outcome.into(),
                delivery: delivery.into(),
                email_sent: false,
                email_failure: None,
                invitation_url: None,
                groups: afterwards,
            }));
        }
        let body = MemberPut {
            delivery: if request.print_link {
                MemberPutDelivery::Link
            } else {
                MemberPutDelivery::Email
            },
            role: request.administrator.then_some(RoleInput::Administrator),
            group_ids: (!groups.is_empty())
                .then(|| groups.into_iter().map(|group| group.id).collect()),
        };
        let receipt =
            session.api().put_member(&email, &body).map_err(|error| session.error(error))?;
        let mut warnings = Vec::new();
        if let Some(failure) = &receipt.email_failure {
            warnings.push(format!("the invitation email to {email} was not sent: {failure}"));
        }
        Ok(Outcome {
            result: MemberAddReceipt {
                status: ReceiptStatus::Completed,
                server: session.origin().to_string(),
                email: receipt.member.email,
                role: receipt.member.role,
                outcome: receipt.outcome,
                delivery: delivery.into(),
                email_sent: receipt.email_sent,
                email_failure: receipt.email_failure,
                invitation_url: if request.print_link { receipt.invitation_url } else { None },
                groups: receipt.member.groups.into_iter().map(GroupReference::from).collect(),
            },
            warnings,
        })
    }

    /// Removes an address: withdraws its invitation, or disables its account and revokes what
    /// it holds. A dry run reads the allow list and changes nothing.
    ///
    /// # Errors
    ///
    /// `NotFound` for an address that is not listed; `Conflict` for the last administrator;
    /// otherwise as [`Client::server_members`].
    pub fn server_member_remove(
        &mut self,
        request: MemberRemoveRequest,
        _progress: &mut dyn FnMut(Progress<'_>),
    ) -> Result<Outcome<MemberRemoveReceipt>, Error> {
        let email = address(&request.email)?;
        let session = Session::open(&self.settings, request.server.as_deref())?;
        if request.mode.is_dry_run() {
            let members = all_members(&session)?;
            let member = members
                .iter()
                .find(|member| member.email == email)
                .ok_or_else(|| not_listed(&session, &email))?;
            let administrators = members
                .iter()
                .filter(|other| other.role == "administrator" && other.state == "active")
                .count();
            if member.role == "administrator" && member.state == "active" && administrators == 1 {
                return Err(Error::new(
                    ErrorKind::Conflict,
                    format!("{email} is the server's last administrator and cannot be removed"),
                )
                .with_details(ErrorDetails {
                    server: Some(session.origin().to_string()),
                    reason: Some("member.last-administrator".into()),
                    ..Default::default()
                }));
            }
            let outcome = match member.state.as_str() {
                "invited" => "invitation-withdrawn",
                "disabled" => "already-disabled",
                _ => "account-disabled",
            };
            return Ok(Outcome::new(MemberRemoveReceipt {
                status: ReceiptStatus::DryRun,
                server: session.origin().to_string(),
                email,
                outcome: outcome.into(),
                revoked: None,
            }));
        }
        let receipt = session.api().remove_member(&email).map_err(|error| {
            if error.problem().is_some_and(|problem| problem.status == 404) {
                not_listed(&session, &email)
            } else {
                session.error(error)
            }
        })?;
        let revoked = receipt.revoked;
        Ok(Outcome::new(MemberRemoveReceipt {
            status: ReceiptStatus::Completed,
            server: session.origin().to_string(),
            email: receipt.email,
            outcome: receipt.outcome,
            revoked: Some(Revoked {
                sessions: revoked.sessions,
                oauth_tokens: revoked.oauth_tokens,
                update_credentials: revoked.update_credentials,
                grants: revoked.grants,
                push_subscriptions: revoked.push_subscriptions,
                launch_reports: revoked.launch_reports,
            }),
        }))
    }
}

/// An email address as the server matches it: trimmed and lowercased.
pub(crate) fn address(email: &str) -> Result<String, Error> {
    let email = email.trim().to_lowercase();
    let well_formed = email.split_once('@').is_some_and(|(local, domain)| {
        !local.is_empty()
            && domain.contains('.')
            && !domain.starts_with('.')
            && !domain.ends_with('.')
    }) && !email.contains(char::is_whitespace)
        && email.matches('@').count() == 1;
    if well_formed {
        Ok(email)
    } else {
        Err(Error::invalid_argument(format!("{email} is not an email address")).with_details(
            ErrorDetails {
                argument: Some("email".into()),
                value: Some(email),
                ..Default::default()
            },
        ))
    }
}

pub(crate) fn not_listed(session: &Session, email: &str) -> Error {
    Error::not_found(format!("{email} is not on {}'s allow list", session.origin()))
        .with_details(ErrorDetails {
            server: Some(session.origin().to_string()),
            value: Some(email.to_string()),
            ..Default::default()
        })
        .recover(Recovery::ServerMembers)
}

/// The custom groups `names` mean; All members is refused, since every invited or active address
/// already belongs to it.
fn custom_groups(session: &Session, names: &[String]) -> Result<Vec<GroupReference>, Error> {
    if names.is_empty() {
        return Ok(Vec::new());
    }
    let all = groups::all_groups(session)?;
    let found = groups::find_all(session, &all, names)?;
    for group in all.iter().filter(|group| found.iter().any(|other| other.id == group.id)) {
        groups::refuse_built_in(session, group, "changed")?;
    }
    Ok(found)
}

fn listed(session: &Session, email: &str) -> Result<Option<api::Member>, Error> {
    Ok(all_members(session)?.into_iter().find(|member| member.email == email))
}

pub(crate) fn all_members(session: &Session) -> Result<Vec<api::Member>, Error> {
    let mut members = Vec::new();
    let mut cursor: Option<String> = None;
    loop {
        let page = session
            .api()
            .list_members(Some(MAX_PAGE), cursor.as_deref())
            .map_err(|error| session.error(error))?;
        members.extend(page.items);
        match page.next_cursor {
            Some(next) => cursor = Some(next),
            None => return Ok(members),
        }
    }
}

impl From<api::Member> for ServerMember {
    fn from(member: api::Member) -> ServerMember {
        ServerMember {
            email: member.email,
            state: member.state,
            role: member.role,
            member_id: member.member_id,
            name: member.name,
            invitation_expires_at: member.invitation_expires_at,
            added_at: member.added_at,
            groups: member.groups.into_iter().map(GroupReference::from).collect(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses_are_matched_trimmed_and_lowercased() {
        assert_eq!(address("  Sam@Example.COM ").unwrap(), "sam@example.com");
        for refused in
            ["sam", "sam@", "@example.com", "sam@example", "s am@example.com", "a@b@c.com"]
        {
            assert!(address(refused).is_err(), "{refused}");
        }
    }
}
