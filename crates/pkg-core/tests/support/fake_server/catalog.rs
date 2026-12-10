//! The server's reading side and its allow list: the signed-in member, apps and their releases,
//! and members, each list a page at a time.

use std::cmp::Ordering;

use serde_json::{Value, json};

use super::http::{Request, Response};
use super::{ALL_MEMBERS, App, Artifact, Member, PROFILE_EXPIRES_AT, PUBLISHED_AT, State};

const INVITATION_EXPIRES_AT: &str = "2026-12-15T10:00:00Z";

type Answer = Result<Response, Response>;

impl State {
    pub(super) fn catalog(&mut self, request: &Request, words: &[&str]) -> Response {
        let answer = match (request.method.as_str(), words) {
            ("GET", ["me"]) => self.me(request),
            ("GET", ["apps"]) => self.list_apps(request),
            ("GET", ["apps", id]) => self.get_app(request, id),
            ("GET", ["apps", id, "releases"]) => self.releases(request, id),
            ("PUT", ["apps", id, "groups"]) => self.set_app_groups(request, id),
            ("GET", ["members"]) => self.list_members(request),
            ("PUT", ["members", email]) => self.put_member(request, email),
            ("DELETE", ["members", email]) => self.remove_member(request, email),
            (_, ["groups", rest @ ..]) => self.groups(request, rest),
            _ => Err(Response::problem(404, "resource.not-found", "no such operation")),
        };
        answer.unwrap_or_else(|refusal| refusal)
    }

    fn me(&self, request: &Request) -> Answer {
        let member = self.signed_in(request)?;
        Ok(Response::json(
            200,
            &json!({
                "createdAt": PUBLISHED_AT,
                "email": member.email,
                "imageUrl": null,
                "initials": member.email[..1].to_ascii_uppercase(),
                "memberId": member_id(&member.email),
                "name": member.name,
                "role": member.role,
            }),
        ))
    }

    fn list_apps(&self, request: &Request) -> Answer {
        let administrator = self.signed_in(request)?.role == "administrator";
        let apps: Vec<Value> =
            self.apps.iter().map(|app| app_json(self, app, administrator)).collect();
        page(apps, request)
    }

    fn get_app(&self, request: &Request, id: &str) -> Answer {
        let administrator = self.signed_in(request)?.role == "administrator";
        let app = self.app(id).ok_or_else(|| no_app(id))?;
        Ok(Response::json(200, &app_json(self, app, administrator)))
    }

    fn releases(&self, request: &Request, id: &str) -> Answer {
        let administrator = self.signed_in(request)?.role == "administrator";
        let app = self.app(id).ok_or_else(|| no_app(id))?;
        let mut artifacts: Vec<&Artifact> = app.artifacts.iter().collect();
        artifacts.sort_by(|left, right| newer(right, left));
        let items =
            artifacts.into_iter().map(|artifact| artifact_json(app, artifact, administrator));
        page(items.collect(), request)
    }

    fn list_members(&self, request: &Request) -> Answer {
        self.administrator(request)?;
        page(self.members.iter().map(|member| self.member_json(member)).collect(), request)
    }

    fn put_member(&mut self, request: &Request, email: &str) -> Answer {
        self.administrator(request)?;
        let email = address(email)?;
        let body = request.json();
        let role = body["role"].as_str().map(str::to_string);
        let link = match body["delivery"].as_str() {
            Some("link") => true,
            Some("email") => false,
            _ => return Err(Response::problem(422, "request.invalid", "delivery is required")),
        };
        let groups = match body.get("groupIds") {
            Some(ids) => self.known_groups(ids)?,
            None => Vec::new(),
        };
        if groups.iter().any(|id| id == ALL_MEMBERS) {
            return Err(Response::problem(409, "group.built-in", "All members cannot be changed"));
        }
        let outcome = match self.members.iter_mut().find(|member| member.email == email) {
            Some(member) if member.state == "active" => {
                member.role = role.unwrap_or_else(|| member.role.clone());
                "already-active"
            }
            Some(member) => {
                member.role = role.unwrap_or_else(|| member.role.clone());
                member.state = "invited".into();
                "invited-again"
            }
            None => {
                self.add_member(&email, role.as_deref().unwrap_or("member"), "invited");
                "added"
            }
        };
        for group in &groups {
            self.add_to_group(group, &email);
        }
        let invites = outcome != "already-active";
        let (email_sent, email_failure, invitation_url) = match (invites, link) {
            (false, _) => (false, None, None),
            (true, true) => {
                let token = self.secret("link");
                let link = format!("{}/invitations/{token}", self.origin);
                self.secrets.push(link.clone());
                (false, None, Some(link))
            }
            (true, false) => match self.faults.email_failure.clone() {
                Some(failure) => (false, Some(failure), None),
                None => {
                    self.emails.push(email.clone());
                    (true, None, None)
                }
            },
        };
        let member = self.member(&email).map(|member| self.member_json(member)).unwrap_or_default();
        Ok(Response::json(
            200,
            &json!({
                "emailFailure": email_failure,
                "emailSent": email_sent,
                "invitationUrl": invitation_url,
                "member": member,
                "outcome": outcome,
            }),
        ))
    }

    fn remove_member(&mut self, request: &Request, email: &str) -> Answer {
        self.administrator(request)?;
        let email = address(email)?;
        let member = self
            .member(&email)
            .cloned()
            .ok_or_else(|| Response::problem(404, "member.not-found", "not on the allow list"))?;
        let active_administrators = self
            .members
            .iter()
            .filter(|other| other.role == "administrator" && other.state == "active")
            .count();
        if member.role == "administrator" && member.state == "active" && active_administrators == 1
        {
            return Err(Response::problem(
                409,
                "member.last-administrator",
                "the server needs at least one administrator",
            ));
        }
        let mut revoked = json!({
            "grants": 0, "launchReports": 0, "oauthTokens": 0,
            "pushSubscriptions": 0, "sessions": 0, "updateCredentials": 0,
        });
        let outcome = match member.state.as_str() {
            "invited" => {
                self.members.retain(|other| other.email != email);
                "invitation-withdrawn"
            }
            "disabled" => "already-disabled",
            _ => {
                let mut tokens = 0;
                for grant in self.access.values_mut() {
                    if grant.email == email && !grant.revoked {
                        grant.revoked = true;
                        tokens += 1;
                    }
                }
                self.refresh.retain(|_, owner| *owner != email);
                if let Some(entry) = self.members.iter_mut().find(|other| other.email == email) {
                    entry.state = "disabled".into();
                }
                revoked["oauthTokens"] = json!(tokens);
                revoked["sessions"] = json!(1);
                revoked["pushSubscriptions"] = json!(1);
                "account-disabled"
            }
        };
        for group in &mut self.groups {
            group.members.retain(|other| *other != email);
        }
        Ok(Response::json(200, &json!({ "email": email, "outcome": outcome, "revoked": revoked })))
    }

    /// An allow-list entry, with the custom groups listing it.
    pub(super) fn member_json(&self, member: &Member) -> Value {
        let joined = member.state != "invited";
        json!({
            "addedAt": PUBLISHED_AT,
            "email": member.email,
            "groups": self.groups_of(&member.email),
            "imageUrl": null,
            "invitationExpiresAt": (!joined).then_some(INVITATION_EXPIRES_AT),
            "memberId": joined.then(|| member_id(&member.email)),
            "name": member.name,
            "role": member.role,
            "state": member.state,
        })
    }
}

/// One page of `items`, as `?limit` and `?cursor` ask.
pub(super) fn page(items: Vec<Value>, request: &Request) -> Answer {
    let limit = match request.param("limit").map(str::parse::<usize>) {
        None => 50,
        Some(Ok(limit)) if (1..=100).contains(&limit) => limit,
        Some(_) => return Err(Response::problem(422, "request.invalid", "limit is 1 to 100")),
    };
    let start = match request.param("cursor").map(str::parse::<usize>) {
        None => 0,
        Some(Ok(start)) if start <= items.len() => start,
        Some(_) => return Err(Response::problem(400, "pagination.invalid-cursor", "bad cursor")),
    };
    let end = (start + limit).min(items.len());
    let next = (end < items.len()).then(|| end.to_string());
    Ok(Response::json(200, &json!({ "items": items[start..end], "nextCursor": next })))
}

pub(super) fn no_app(id: &str) -> Response {
    Response::problem(404, "app.not-found", &format!("no app {id}"))
}

pub(super) fn address(email: &str) -> Result<String, Response> {
    let email = email.trim().to_lowercase();
    if email
        .split_once('@')
        .is_some_and(|(local, domain)| !local.is_empty() && domain.contains('.'))
    {
        Ok(email)
    } else {
        Err(Response::problem(422, "member.invalid-email", "not an email address"))
    }
}

pub(super) fn member_id(email: &str) -> String {
    format!("member-{}", email.split('@').next().unwrap_or(email))
}

/// Version, then build, each compared part by part as numbers with missing parts zero.
pub(super) fn compare(left: (&str, &str), right: (&str, &str)) -> Ordering {
    let parts = |text: &str| {
        let mut parts = [0u64; 3];
        for (slot, part) in parts.iter_mut().zip(text.split('.')) {
            *slot = part.parse().unwrap_or(0);
        }
        parts
    };
    (parts(left.0), parts(left.1)).cmp(&(parts(right.0), parts(right.1)))
}

fn newer(left: &Artifact, right: &Artifact) -> Ordering {
    compare((&left.version, &left.build), (&right.version, &right.build))
}

/// The newest release an app has published.
pub(super) fn newest(app: &App) -> Option<&Artifact> {
    app.artifacts.iter().max_by(|left, right| newer(left, right))
}

pub(super) fn app_json(state: &State, app: &App, administrator: bool) -> Value {
    let current = app
        .current
        .as_ref()
        .and_then(|id| app.artifacts.iter().find(|artifact| artifact.id == *id))
        .map(|artifact| artifact_json(app, artifact, administrator));
    let newest_release =
        newest(app).map(|newest| json!({ "version": newest.version, "build": newest.build }));
    json!({
        "artworkUrl": null,
        "bundleId": app.bundle_id,
        "caller": { "lastReport": null, "lastRequest": null, "updateAvailable": false },
        "current": current,
        "description": app.description,
        "groups": administrator.then(|| {
            let mut groups: Vec<Value> =
                app.groups.iter().filter_map(|id| state.group_reference(id)).collect();
            groups.sort_by_key(|group| {
                (group["builtIn"] != true, group["name"].as_str().map(str::to_lowercase))
            });
            groups
        }),
        "id": app.id,
        "name": app.name,
        "newestRelease": newest_release,
        "teamId": app.team_id,
        "updatedAt": PUBLISHED_AT,
    })
}

fn artifact_json(app: &App, artifact: &Artifact, administrator: bool) -> Value {
    json!({
        "appId": app.id,
        "build": artifact.build,
        "compatibility": artifact.compatibility,
        "compatibilityChanges": artifact.changes,
        "current": app.current.as_deref() == Some(artifact.id.as_str()),
        "id": artifact.id,
        "minimumOS": "17.0",
        "notes": artifact.notes,
        "profileExpiresAt": PROFILE_EXPIRES_AT,
        "provisionedDevices": administrator.then_some(&artifact.provisioned),
        "publishedAt": PUBLISHED_AT,
        "sha256": artifact.sha256,
        "signingMode": "development",
        "size": artifact.size,
        "state": "available",
        "supportedDevices": ["iphone"],
        "version": artifact.version,
        "withdrawnAt": null,
    })
}
