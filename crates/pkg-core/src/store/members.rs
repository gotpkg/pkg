//! The store's allow list: who may join, and in what role.

use schemars::JsonSchema;
use serde::Serialize;

use crate::store::api::{self, MemberPut, MemberPutDelivery, RoleInput};
use crate::store::catalog::{MAX_PAGE, check_limit};
use crate::store::session::Session;
use crate::{
    Client, Error, ErrorDetails, ErrorKind, Mode, Outcome, Progress, ReceiptStatus, Recovery,
};

#[derive(Debug)]
pub struct StoreMembersRequest {
    pub store: Option<String>,
    /// 1 to 100.
    pub limit: u64,
    pub cursor: Option<String>,
}

#[derive(Debug)]
pub struct MemberAddRequest {
    pub store: Option<String>,
    pub email: String,
    /// Make the address an administrator.
    pub administrator: bool,
    /// Send no email and return the invitation link instead.
    pub print_link: bool,
    pub mode: Mode,
}

#[derive(Debug)]
pub struct MemberRemoveRequest {
    pub store: Option<String>,
    pub email: String,
    pub mode: Mode,
}

/// One page of the allow list.
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct StoreMembers {
    pub store: String,
    pub items: Vec<StoreMember>,
    pub has_more: bool,
    /// Pass as `--cursor` for the next page; null on the last one.
    pub next_cursor: Option<String>,
}

#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct StoreMember {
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
}

/// What adding an address did, or would do.
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct MemberAddReceipt {
    pub status: ReceiptStatus,
    pub store: String,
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
}

/// What removing an address did, or would do.
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct MemberRemoveReceipt {
    pub status: ReceiptStatus,
    pub store: String,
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
    /// [`Client::store_apps`].
    pub fn store_members(
        &mut self,
        request: StoreMembersRequest,
        _progress: &mut dyn FnMut(Progress<'_>),
    ) -> Result<Outcome<StoreMembers>, Error> {
        check_limit(request.limit)?;
        let session = Session::open(&self.settings, request.store.as_deref())?;
        let page = session
            .api()
            .list_members(Some(request.limit), request.cursor.as_deref())
            .map_err(|error| session.error(error))?;
        Ok(Outcome::new(StoreMembers {
            store: session.origin().to_string(),
            has_more: page.next_cursor.is_some(),
            next_cursor: page.next_cursor,
            items: page.items.into_iter().map(StoreMember::from).collect(),
        }))
    }

    /// Allow-lists an address and invites it, or invites a listed address again. A dry run reads
    /// the allow list and sends nothing.
    ///
    /// # Errors
    ///
    /// `InvalidArgument` for something that is not an email address; otherwise as
    /// [`Client::store_members`].
    pub fn store_member_add(
        &mut self,
        request: MemberAddRequest,
        _progress: &mut dyn FnMut(Progress<'_>),
    ) -> Result<Outcome<MemberAddReceipt>, Error> {
        let email = address(&request.email)?;
        let session = Session::open(&self.settings, request.store.as_deref())?;
        let delivery = if request.print_link { "link" } else { "email" };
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
            return Ok(Outcome::new(MemberAddReceipt {
                status: ReceiptStatus::DryRun,
                store: session.origin().to_string(),
                email,
                role,
                outcome: outcome.into(),
                delivery: delivery.into(),
                email_sent: false,
                email_failure: None,
                invitation_url: None,
            }));
        }
        let body = MemberPut {
            delivery: if request.print_link {
                MemberPutDelivery::Link
            } else {
                MemberPutDelivery::Email
            },
            role: request.administrator.then_some(RoleInput::Administrator),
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
                store: session.origin().to_string(),
                email: receipt.member.email,
                role: receipt.member.role,
                outcome: receipt.outcome,
                delivery: delivery.into(),
                email_sent: receipt.email_sent,
                email_failure: receipt.email_failure,
                invitation_url: if request.print_link { receipt.invitation_url } else { None },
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
    /// otherwise as [`Client::store_members`].
    pub fn store_member_remove(
        &mut self,
        request: MemberRemoveRequest,
        _progress: &mut dyn FnMut(Progress<'_>),
    ) -> Result<Outcome<MemberRemoveReceipt>, Error> {
        let email = address(&request.email)?;
        let session = Session::open(&self.settings, request.store.as_deref())?;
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
                    format!("{email} is the store's last administrator and cannot be removed"),
                )
                .with_details(ErrorDetails {
                    store: Some(session.origin().to_string()),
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
                store: session.origin().to_string(),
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
            store: session.origin().to_string(),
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

/// An email address as the store matches it: trimmed and lowercased.
fn address(email: &str) -> Result<String, Error> {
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

fn not_listed(session: &Session, email: &str) -> Error {
    Error::not_found(format!("{email} is not on {}'s allow list", session.origin()))
        .with_details(ErrorDetails {
            store: Some(session.origin().to_string()),
            ..Default::default()
        })
        .recover(Recovery::StoreMembers)
}

fn listed(session: &Session, email: &str) -> Result<Option<api::Member>, Error> {
    Ok(all_members(session)?.into_iter().find(|member| member.email == email))
}

fn all_members(session: &Session) -> Result<Vec<api::Member>, Error> {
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

impl From<api::Member> for StoreMember {
    fn from(member: api::Member) -> StoreMember {
        StoreMember {
            email: member.email,
            state: member.state,
            role: member.role,
            member_id: member.member_id,
            name: member.name,
            invitation_expires_at: member.invitation_expires_at,
            added_at: member.added_at,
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
