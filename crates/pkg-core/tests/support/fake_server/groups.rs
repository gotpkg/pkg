//! The server's groups: All members, custom groups of invited or active addresses, and the groups
//! each app names.

use serde_json::{Value, json};

use super::catalog::{address, page};
use super::http::{Request, Response};
use super::oauth::{Caller, forbidden};
use super::{ALL_MEMBERS, Group, Member, State};

type Answer = Result<Response, Response>;

impl State {
    pub(super) fn groups(&mut self, request: &Request, words: &[&str]) -> Answer {
        self.administrator(request)?;
        match (request.method.as_str(), words) {
            ("GET", []) => {
                let mut items = vec![self.group_json(ALL_MEMBERS).expect("All members")];
                let mut custom: Vec<&Group> = self.groups.iter().collect();
                custom.sort_by_key(|group| group.name.to_lowercase());
                items.extend(custom.iter().filter_map(|group| self.group_json(&group.id)));
                page(items, request)
            }
            ("POST", []) => self.create_group(request),
            ("GET", [id]) => {
                let mut details = self.group_json(id).ok_or_else(|| no_group(id))?;
                details["apps"] = json!(self.group_apps(id));
                Ok(Response::json(200, &details))
            }
            ("PATCH", [id]) => self.update_group(request, id),
            ("DELETE", [id]) => self.delete_group(id),
            ("GET", [id, "members"]) => {
                self.group_json(id).ok_or_else(|| no_group(id))?;
                let members: Vec<Value> = self
                    .members
                    .iter()
                    .filter(|member| self.in_group(member, id))
                    .map(|member| self.member_json(member))
                    .collect();
                page(members, request)
            }
            ("PUT" | "DELETE", [id, "members", email]) => {
                self.change_group_member(request.method == "PUT", id, email)
            }
            _ => Err(Response::problem(404, "resource.not-found", "no such operation")),
        }
    }

    /// Adds a custom group and returns its ID.
    pub(crate) fn add_group(&mut self, name: &str, description: Option<&str>) -> String {
        let id = self.id("group");
        self.groups.push(Group {
            id: id.clone(),
            name: name.into(),
            description: description.map(str::to_string),
            members: Vec::new(),
        });
        id
    }

    /// Puts `email` in the custom group `id`.
    pub(crate) fn add_to_group(&mut self, id: &str, email: &str) {
        let group = self.groups.iter_mut().find(|group| group.id == id).expect("a known group");
        if !group.members.iter().any(|member| member == email) {
            group.members.push(email.into());
        }
    }

    /// The custom group named `name`, compared as the server compares names.
    pub(crate) fn group_named(&self, name: &str) -> Option<&Group> {
        self.groups.iter().find(|group| same_name(&group.name, name))
    }

    /// Whether `member` belongs to the group `id`.
    fn in_group(&self, member: &Member, id: &str) -> bool {
        if member.state == "disabled" {
            return false;
        }
        id == ALL_MEMBERS
            || self
                .groups
                .iter()
                .any(|group| group.id == id && group.members.contains(&member.email))
    }

    /// The custom groups listing `email`, by name.
    pub(super) fn groups_of(&self, email: &str) -> Vec<Value> {
        let mut groups: Vec<&Group> = self
            .groups
            .iter()
            .filter(|group| group.members.iter().any(|member| member == email))
            .collect();
        groups.sort_by_key(|group| group.name.to_lowercase());
        groups.iter().map(|group| reference(&group.id, &group.name)).collect()
    }

    /// A group's reference, or `None` for an ID the server does not know.
    pub(super) fn group_reference(&self, id: &str) -> Option<Value> {
        if id == ALL_MEMBERS {
            return Some(reference(ALL_MEMBERS, "All members"));
        }
        self.groups.iter().find(|group| group.id == id).map(|group| reference(id, &group.name))
    }

    /// Checks a request's `groupIds`: every one must be a group the server has.
    pub(super) fn known_groups(&self, ids: &Value) -> Result<Vec<String>, Response> {
        let ids: Vec<String> = ids
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(String::from)
            .collect();
        if ids.iter().any(|id| self.group_reference(id).is_none()) {
            return Err(Response::problem(422, "group.unknown", "no such group"));
        }
        Ok(ids)
    }

    /// Checks the `groupIds` an app is given, in the server's order: All members alone or not at
    /// all, then groups the server has.
    fn app_groups(&self, ids: &Value) -> Result<Vec<String>, Response> {
        let named = |wanted: bool| {
            ids.as_array().into_iter().flatten().any(|id| (id == ALL_MEMBERS) == wanted)
        };
        if named(true) && named(false) {
            return Err(Response::problem(
                422,
                "app.all-members-combined",
                "All members can't be combined with other groups",
            ));
        }
        self.known_groups(ids)
    }

    fn group_json(&self, id: &str) -> Option<Value> {
        let (name, description) = if id == ALL_MEMBERS {
            ("All members".to_string(), None)
        } else {
            let group = self.groups.iter().find(|group| group.id == id)?;
            (group.name.clone(), group.description.clone())
        };
        let members = self.members.iter().filter(|member| self.in_group(member, id)).count();
        let apps = self.apps.iter().filter(|app| app.groups.iter().any(|group| group == id));
        Some(json!({
            "appCount": apps.count(),
            "builtIn": id == ALL_MEMBERS && !self.faults.all_members_listed_as_custom,
            "description": description,
            "id": id,
            "memberCount": members,
            "name": name,
        }))
    }

    fn group_apps(&self, id: &str) -> Vec<Value> {
        self.apps
            .iter()
            .filter(|app| app.groups.iter().any(|group| group == id))
            .map(
                |app| json!({ "id": app.id, "name": app.name, "soleGroup": app.groups.len() == 1 }),
            )
            .collect()
    }

    fn create_group(&mut self, request: &Request) -> Answer {
        let body = request.json();
        let name = self.free_name(&body["name"], None)?;
        let description = description(&body["description"])?;
        let id = self.add_group(&name, description.as_deref());
        Ok(Response::json(201, &self.group_json(&id).expect("the new group")))
    }

    fn update_group(&mut self, request: &Request, id: &str) -> Answer {
        if request.header("content-type") != Some("application/merge-patch+json") {
            return Err(Response::problem(415, "request.unsupported-media-type", "merge patch"));
        }
        self.group_json(id).ok_or_else(|| no_group(id))?;
        if id == ALL_MEMBERS {
            return Err(built_in());
        }
        let body = request.json();
        let name = match body.get("name") {
            Some(name) => Some(self.free_name(name, Some(id))?),
            None => None,
        };
        let description = match body.get("description") {
            Some(text) => Some(description(text)?),
            None => None,
        };
        let group = self.groups.iter_mut().find(|group| group.id == id).expect("the group");
        if let Some(name) = name {
            group.name = name;
        }
        if let Some(description) = description {
            group.description = description;
        }
        Ok(Response::json(200, &self.group_json(id).expect("the group")))
    }

    fn delete_group(&mut self, id: &str) -> Answer {
        let group = self.group_reference(id).ok_or_else(|| no_group(id))?;
        if id == ALL_MEMBERS {
            return Err(built_in());
        }
        let apps = self.group_apps(id);
        self.groups.retain(|group| group.id != id);
        for app in &mut self.apps {
            app.groups.retain(|group| group != id);
        }
        Ok(Response::json(200, &json!({ "apps": apps, "group": group })))
    }

    fn change_group_member(&mut self, add: bool, id: &str, email: &str) -> Answer {
        self.group_json(id).ok_or_else(|| no_group(id))?;
        let email = address(email)?;
        let member = self
            .member(&email)
            .cloned()
            .ok_or_else(|| Response::problem(404, "member.not-found", "not on the allow list"))?;
        if id == ALL_MEMBERS {
            return Err(built_in());
        }
        if add && member.state == "disabled" {
            return Err(Response::problem(409, "member.disabled", "the account is disabled"));
        }
        if add {
            self.add_to_group(id, &email);
        } else if let Some(group) = self.groups.iter_mut().find(|group| group.id == id) {
            group.members.retain(|other| *other != email);
        }
        Ok(Response::json(200, &self.member_json(&member)))
    }

    /// A trimmed name no other group has.
    fn free_name(&self, name: &Value, except: Option<&str>) -> Result<String, Response> {
        let name = name.as_str().map(str::trim).unwrap_or_default();
        if name.is_empty() || name.chars().count() > 100 {
            return Err(Response::problem(422, "request.invalid", "a name of 1 to 100 characters"));
        }
        let taken = same_name("All members", name)
            || self
                .groups
                .iter()
                .any(|group| Some(group.id.as_str()) != except && same_name(&group.name, name));
        if taken {
            return Err(Response::problem(409, "group.name-taken", "another group has that name"));
        }
        Ok(name.to_string())
    }

    /// Replaces the groups of app `id`.
    pub(super) fn set_app_groups(&mut self, request: &Request, id: &str) -> Answer {
        self.administrator(request)?;
        let app = self.app(id).ok_or_else(|| super::catalog::no_app(id))?;
        let ids = self.app_groups(&request.json()["groupIds"])?;
        if self.is_pkg(&app.team_id, &app.bundle_id) && !ids.iter().any(|id| id == ALL_MEMBERS) {
            return Err(all_members_required());
        }
        let app = self.apps.iter_mut().find(|app| app.id == id).expect("the app");
        app.groups = ids;
        let app = self.app(id).expect("the app");
        Ok(Response::json(200, &super::catalog::app_json(self, app, true)))
    }

    /// The groups a publication's `groupIds` give a new app: only an administrator chooses them,
    /// and only for an app the server does not have yet.
    pub(super) fn publication_groups(
        &self,
        caller: &Caller,
        release: &Value,
        ids: &Value,
    ) -> Result<Vec<String>, Response> {
        if matches!(caller, Caller::Automation(_)) {
            return Err(forbidden());
        }
        let team = release["teamId"].as_str().unwrap_or_default();
        let bundle_id = release["bundleId"].as_str().unwrap_or_default();
        if self.apps.iter().any(|app| app.team_id == team && app.bundle_id == bundle_id) {
            return Err(Response::problem(
                409,
                "publication.existing-app-groups",
                "publishing never changes an existing app's groups",
            ));
        }
        let ids = self.app_groups(ids)?;
        if self.is_pkg(team, bundle_id) && !ids.iter().any(|id| id == ALL_MEMBERS) {
            return Err(all_members_required());
        }
        Ok(ids)
    }

    /// Whether the app with `team` and `bundle_id` is the server's pkg app.
    pub(super) fn is_pkg(&self, team: &str, bundle_id: &str) -> bool {
        self.pkg_app.as_ref().is_some_and(|(pkg_team, pkg)| pkg_team == team && pkg == bundle_id)
    }
}

pub(super) fn all_members_required() -> Response {
    Response::problem(409, "app.all-members-required", "pkg must keep All members")
}

fn reference(id: &str, name: &str) -> Value {
    json!({ "builtIn": id == ALL_MEMBERS, "id": id, "name": name })
}

fn same_name(left: &str, right: &str) -> bool {
    left.trim().to_lowercase() == right.trim().to_lowercase()
}

fn description(value: &Value) -> Result<Option<String>, Response> {
    match value {
        Value::Null => Ok(None),
        Value::String(text) if text.chars().count() <= 500 => {
            let text = text.trim();
            Ok((!text.is_empty()).then(|| text.to_string()))
        }
        _ => Err(Response::problem(422, "request.invalid", "a description of at most 500")),
    }
}

fn no_group(id: &str) -> Response {
    Response::problem(404, "group.not-found", &format!("no group {id}"))
}

fn built_in() -> Response {
    Response::problem(409, "group.built-in", "All members cannot be changed")
}
