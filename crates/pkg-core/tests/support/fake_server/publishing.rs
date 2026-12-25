//! The server's publishing side: the read-only preflight, resumable uploads in parts, and
//! publication, which selects the new build as current only if the current build is still the
//! one the publisher saw.

use std::cmp::Ordering;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use super::catalog::{compare, newest};
use super::http::{Request, Response};
use super::oauth::Caller;
use super::{
    Artifact, DEVICE, PART_IN_PROGRESS_RETRY_AFTER, PART_SIZE, PUBLISHED_AT, State, Upload,
    no_entitlements,
};

const MAX_SIZE: u64 = 4 << 30;
const UPLOAD_EXPIRES_AT: &str = "2026-12-09T10:00:00Z";

/// The compatibility entitlements, as the server's fields name them and its changes call them.
const KINDS: [(&str, &str); 6] = [
    ("icloudContainers", "icloud-containers"),
    ("icloudEnvironment", "icloud-environment"),
    ("apsEnvironment", "aps-environment"),
    ("appGroups", "app-groups"),
    ("keychainAccessGroups", "keychain-access-groups"),
    ("associatedDomains", "associated-domains"),
];

impl State {
    pub(super) fn preflight(&mut self, request: &Request) -> Response {
        let caller = match self.publisher(request) {
            Ok(caller) => caller,
            Err(refusal) => return refusal,
        };
        let release = request.json();
        if ["teamId", "bundleId", "version", "build"]
            .iter()
            .any(|field| release[field].as_str().is_none_or(str::is_empty))
        {
            return Response::problem(422, "request.invalid", "a release needs its identity");
        }
        if let Some(sha256) = release["sha256"].as_str() {
            self.preflights.insert(sha256.to_string(), release.clone());
        }
        let verdict = self.verdict(&caller, &release);
        if let Some((version, build)) = self.faults.release_after_preflight.take()
            && let Some(app) = self.find_app(&release).map(|app| app.id.clone())
        {
            self.add_release(&app, &version, &build);
        }
        Response::json(200, &verdict)
    }

    /// The presence schemes a build of pkg declares: pkg's own, computed from the server's pkg
    /// app, and those of the apps whose current build registers one, in catalog order, each once.
    /// Only an administrator or a credential that may publish the pkg app may read them.
    pub(super) fn presence_schemes(&mut self, request: &Request) -> Response {
        if self.faults.presence_schemes_unsupported {
            return Response::problem(404, "resource.not-found", "The API has no such operation.");
        }
        let caller = match self.publisher(request) {
            Ok(caller) => caller,
            Err(refusal) => return refusal,
        };
        let Some((pkg_team, pkg_bundle)) = self.pkg_app.clone() else {
            return Response::problem(500, "fixture.no-pkg-app", "the test set no State::pkg_app");
        };
        let pkg_app = self
            .apps
            .iter()
            .find(|app| app.team_id == pkg_team && app.bundle_id == pkg_bundle)
            .map(|app| app.id.as_str());
        if !in_scope(&caller, pkg_app) {
            return Response::problem(
                403,
                "publication.app-not-in-scope",
                "this credential cannot",
            );
        }
        if let Some(answer) = &self.faults.presence_schemes_answer {
            return Response::json(200, answer);
        }
        let mut schemes: Vec<&str> = Vec::new();
        for app in &self.apps {
            let current = app.artifacts.iter().find(|a| Some(&a.id) == app.current.as_ref());
            if let Some(scheme) = current.and_then(|artifact| artifact.presence_scheme.as_deref())
                && !schemes.contains(&scheme)
            {
                schemes.push(scheme);
            }
        }
        let pkg_scheme = super::presence_scheme(&pkg_bundle);
        Response::json(200, &json!({ "pkgScheme": pkg_scheme, "schemes": schemes }))
    }

    fn verdict(&self, caller: &Caller, release: &Value) -> Value {
        let numbers = numbers(release);
        let app = self.find_app(release);
        let current = app.and_then(|app| {
            app.current.as_ref().and_then(|id| app.artifacts.iter().find(|a| a.id == *id))
        });
        let newest = app.and_then(newest);
        let existing = app.and_then(|app| {
            app.artifacts.iter().find(|artifact| {
                compare((&artifact.version, &artifact.build), numbers) == Ordering::Equal
            })
        });
        let sha256 = release["sha256"].as_str();
        let identical = existing.is_some_and(|existing| Some(existing.sha256.as_str()) == sha256);
        let mut problems = Vec::new();
        if existing.is_some_and(|existing| sha256.is_some_and(|sha256| existing.sha256 != sha256)) {
            problems.push(problem("publication.version-build-reused", "those numbers are taken"));
        }
        let not_newer = newest.is_some_and(|newest| {
            compare(numbers, (&newest.version, &newest.build)) != Ordering::Greater
        });
        if not_newer && !identical {
            problems.push(problem("publication.not-newer", "not newer than the newest release"));
        }
        let changes = match (current, release.get("compatibility")) {
            (Some(current), Some(compatibility)) if !compatibility.is_null() => {
                differences(&current.compatibility, compatibility)
            }
            _ => Vec::new(),
        };
        if !changes.is_empty() {
            problems.push(problem("publication.compatibility-change", "entitlements changed"));
        }
        if !in_scope(caller, app.map(|app| app.id.as_str())) {
            problems.push(problem("publication.app-not-in-scope", "this credential cannot"));
        }
        json!({
            "appId": app.map(|app| &app.id),
            "compatibilityChanges": changes,
            "currentArtifactId": current.map(|current| &current.id),
            "currentCompatibility": current.map(|current| &current.compatibility),
            "existingArtifact": existing.map(|e| json!({ "id": e.id, "sha256": e.sha256 })),
            "limits": {
                "maxArtworkSize": self.max_artwork_size,
                "maxSize": MAX_SIZE,
                "partSize": PART_SIZE,
                "uploadExpiresInSeconds": 86_400,
            },
            "newestRelease": newest.map(|n| json!({ "version": n.version, "build": n.build })),
            "problems": problems,
        })
    }

    fn find_app(&self, release: &Value) -> Option<&super::App> {
        self.apps.iter().find(|app| {
            release["teamId"] == app.team_id.as_str()
                && release["bundleId"] == app.bundle_id.as_str()
        })
    }

    pub(super) fn uploads(&mut self, request: &Request, words: &[&str]) -> Option<Response> {
        let caller = match self.publisher(request) {
            Ok(caller) => caller,
            Err(refusal) => return Some(refusal),
        };
        let answer = match (request.method.as_str(), words) {
            ("POST", []) => self.create_upload(request),
            ("GET", [id]) => {
                self.upload(id).map(|upload| Response::json(200, &upload_json(upload)))
            }
            ("PUT", [id, "parts", part]) => self.put_part(request, id, part),
            ("PUT", [id, "artwork"]) => self.put_artwork(request, id),
            ("POST", [id, "publication"]) => return self.publication(request, id, &caller),
            _ => Err(Response::problem(404, "resource.not-found", "no such operation")),
        };
        Some(answer.unwrap_or_else(|refusal| refusal))
    }

    fn upload(&self, id: &str) -> Result<&Upload, Response> {
        self.uploads
            .iter()
            .find(|upload| upload.id == id)
            .ok_or_else(|| Response::problem(404, "upload.not-found", "no such upload"))
    }

    fn upload_mut(&mut self, id: &str) -> Result<&mut Upload, Response> {
        self.uploads
            .iter_mut()
            .find(|upload| upload.id == id)
            .ok_or_else(|| Response::problem(404, "upload.not-found", "no such upload"))
    }

    fn create_upload(&mut self, request: &Request) -> Result<Response, Response> {
        let body = request.json();
        let (Some(key), Some(sha256), Some(size)) =
            (body["idempotencyKey"].as_str(), body["sha256"].as_str(), body["size"].as_u64())
        else {
            return Err(Response::problem(422, "upload.invalid", "key, digest, and size"));
        };
        if size > MAX_SIZE {
            return Err(Response::problem(413, "upload.too-large", "too large"));
        }
        if let Some(upload) = self.uploads.iter().find(|upload| upload.key == key) {
            if upload.sha256 != sha256 || upload.size != size {
                return Err(Response::problem(409, "upload.idempotency-conflict", "other bytes"));
            }
            return Ok(Response::json(200, &upload_json(upload)));
        }
        let upload = Upload {
            id: self.id("upload"),
            key: key.into(),
            sha256: sha256.into(),
            size,
            parts: std::collections::BTreeMap::new(),
            artwork: None,
            receipt: None,
        };
        let answer = Response::json(201, &upload_json(&upload));
        self.uploads.push(upload);
        Ok(answer)
    }

    fn put_part(&mut self, request: &Request, id: &str, part: &str) -> Result<Response, Response> {
        let upload = self.upload(id)?;
        if upload.receipt.is_some() {
            return Err(Response::problem(409, "upload.closed", "already published"));
        }
        let number = part
            .parse::<u64>()
            .ok()
            .filter(|number| (1..=part_count(upload.size)).contains(number))
            .ok_or_else(|| Response::problem(422, "upload.part-out-of-range", "no such part"))?;
        let length = PART_SIZE.min(upload.size - (number - 1) * PART_SIZE);
        if let Some(failures) = self.faults.failing_parts.get_mut(&number)
            && *failures > 0
        {
            *failures -= 1;
            return Err(Response::problem(503, "server.unavailable", "try again")
                .with_header("Retry-After", "0"));
        }
        if let Some(writing) = self.faults.parts_in_progress.get_mut(&number)
            && *writing > 0
        {
            *writing -= 1;
            return Err(Response::problem(409, "upload.part-in-progress", "still writing")
                .with_header("Retry-After", PART_IN_PROGRESS_RETRY_AFTER));
        }
        if u64::try_from(request.body.len()).ok() != Some(length) {
            return Err(Response::problem(422, "upload.part-length-mismatch", "wrong length"));
        }
        let digest = format!("sha-256=:{}:", STANDARD.encode(Sha256::digest(&request.body)));
        if request.header("content-digest") != Some(digest.as_str()) {
            return Err(Response::problem(422, "upload.part-digest-mismatch", "wrong digest"));
        }
        let upload = self.upload_mut(id)?;
        if upload.parts.get(&number).is_some_and(|stored| *stored != request.body) {
            return Err(Response::problem(409, "upload.part-conflict", "other bytes"));
        }
        upload.parts.insert(number, request.body.clone());
        Ok(Response::json(
            200,
            &json!({ "partNumber": number, "sha256": hex(&request.body), "size": length }),
        ))
    }

    fn put_artwork(&mut self, request: &Request, id: &str) -> Result<Response, Response> {
        if request.header("content-type") != Some("image/png")
            || !request.body.starts_with(b"\x89PNG\r\n\x1a\n")
        {
            return Err(Response::problem(415, "request.unsupported-media-type", "a PNG"));
        }
        if request.body.len() as u64 > self.max_artwork_size {
            let detail = format!("Send at most {} bytes.", self.max_artwork_size);
            return Err(Response::problem(413, "image.too-large", &detail));
        }
        let upload = self.upload_mut(id)?;
        upload.artwork = Some(request.body.clone());
        Ok(Response::json(200, &upload_json(upload)))
    }

    /// Publishes a complete upload; `None` when the answer is to be lost.
    fn publication(&mut self, request: &Request, id: &str, caller: &Caller) -> Option<Response> {
        let answer = self.publish(request, id, caller);
        if answer.is_ok() && self.faults.lost_publications > 0 {
            self.faults.lost_publications -= 1;
            return None;
        }
        Some(answer.unwrap_or_else(|refusal| refusal))
    }

    fn publish(
        &mut self,
        request: &Request,
        id: &str,
        caller: &Caller,
    ) -> Result<Response, Response> {
        let body = request.json();
        let upload = self.upload(id)?.clone();
        if let Some(receipt) = &upload.receipt {
            return Ok(Response::json(200, &self.existing(receipt)));
        }
        if u64::try_from(upload.parts.len()).ok() != Some(part_count(upload.size)) {
            return Err(Response::problem(409, "upload.parts-missing", "parts are missing"));
        }
        let bytes: Vec<u8> = upload.parts.values().flatten().copied().collect();
        if hex(&bytes) != upload.sha256 {
            return Err(Response::problem(422, "upload.digest-mismatch", "the digest differs"));
        }
        let release = self
            .preflights
            .get(&upload.sha256)
            .cloned()
            .ok_or_else(|| Response::problem(422, "ipa.metadata-invalid", "unreadable IPA"))?;
        let concurrent = self.faults.concurrent_release.take();
        let groups = match body.get("groupIds") {
            Some(ids) => Some(self.publication_groups(caller, &release, ids)?),
            None => None,
        };
        let app_id = match self.find_app(&release) {
            Some(app) => app.id.clone(),
            None => {
                let bundle_id = release["bundleId"].as_str().unwrap_or_default().to_string();
                let team = release["teamId"].as_str().unwrap_or_default().to_string();
                let id = self.add_app(&team, &bundle_id, &bundle_id);
                if let Some(groups) = groups {
                    self.apps.iter_mut().find(|app| app.id == id).expect("the app").groups = groups;
                }
                id
            }
        };
        if let Some((version, build)) = concurrent {
            self.add_release(&app_id, &version, &build);
        }
        if !in_scope(caller, Some(&app_id)) {
            return Err(Response::problem(403, "publication.app-not-in-scope", "not this app"));
        }
        let numbers = numbers(&release);
        let app = self.app(&app_id).expect("the app").clone();
        if let Some(existing) = app.artifacts.iter().find(|artifact| {
            compare((&artifact.version, &artifact.build), numbers) == Ordering::Equal
        }) {
            if existing.sha256 != upload.sha256 {
                return Err(Response::problem(409, "publication.version-build-reused", "taken"));
            }
            let receipt = self.receipt(&app_id, existing, "existing", false, 0);
            return Ok(Response::json(200, &receipt));
        }
        if newest(&app).is_some_and(|newest| {
            compare(numbers, (&newest.version, &newest.build)) != Ordering::Greater
        }) {
            return Err(Response::problem(409, "publication.not-newer", "not newer"));
        }
        let compatibility = release.get("compatibility").filter(|value| !value.is_null()).cloned();
        let compatibility = compatibility.unwrap_or_else(no_entitlements);
        let current =
            app.current.as_ref().and_then(|id| app.artifacts.iter().find(|a| a.id == *id));
        let changes = current
            .map(|current| differences(&current.compatibility, &compatibility))
            .unwrap_or_default();
        let notes = body["notes"].as_str().unwrap_or_default().to_string();
        let allowed = body["allowCompatibilityChanges"] == true;
        if !changes.is_empty() && !allowed {
            return Err(Response::problem(409, "publication.compatibility-change", "refused"));
        }
        if !changes.is_empty() && notes.trim().is_empty() {
            return Err(Response::problem(
                422,
                "publication.compatibility-notes-required",
                "explain the change",
            ));
        }
        if body["expectedCurrentArtifactId"].as_str() != app.current.as_deref() {
            return Err(Response::problem(
                409,
                "publication.current-changed",
                "the current build changed",
            ));
        }
        let artifact = Artifact {
            id: self.id("artifact"),
            version: release["version"].as_str().unwrap_or_default().into(),
            build: release["build"].as_str().unwrap_or_default().into(),
            sha256: upload.sha256.clone(),
            size: upload.size,
            notes,
            compatibility,
            changes: Value::Array(changes),
            provisioned: vec![DEVICE.into()],
            extensions: Vec::new(),
            ipa: Some(bytes),
            presence_scheme: None,
        };
        let recipients = self.subscribers;
        if recipients > 0 {
            self.notifications.push((artifact.id.clone(), recipients));
        }
        let receipt = self.receipt(&app_id, &artifact, "published", true, recipients);
        let app = self.apps.iter_mut().find(|app| app.id == app_id).expect("the app");
        app.current = Some(artifact.id.clone());
        if let Some(description) = body["description"].as_str() {
            app.description = Some(description.into());
        }
        app.artifacts.push(artifact);
        self.upload_mut(id)?.receipt = Some(receipt.clone());
        Ok(Response::json(200, &receipt))
    }

    fn receipt(
        &self,
        app_id: &str,
        artifact: &Artifact,
        outcome: &str,
        selected: bool,
        recipients: u64,
    ) -> Value {
        let app = self.app(app_id).expect("the app");
        let current = if selected { Some(artifact.id.as_str()) } else { app.current.as_deref() };
        json!({
            "app": { "bundleId": app.bundle_id, "id": app.id, "name": app.name, "teamId": app.team_id },
            "artifact": { "id": artifact.id, "sha256": artifact.sha256, "size": artifact.size },
            "current": { "artifactId": current, "selected": selected },
            "notifications": {
                "recipients": recipients,
                "state": if recipients > 0 { "queued" } else { "none" },
            },
            "outcome": outcome,
            "release": {
                "build": artifact.build,
                "notes": artifact.notes,
                "publishedAt": PUBLISHED_AT,
                "version": artifact.version,
            },
        })
    }

    /// A repeated publication's receipt: the same artifact, changing and notifying nothing.
    fn existing(&self, receipt: &Value) -> Value {
        let mut receipt = receipt.clone();
        let app = receipt["app"]["id"].as_str().and_then(|id| self.app(id));
        receipt["outcome"] = json!("existing");
        receipt["current"] =
            json!({ "artifactId": app.and_then(|app| app.current.clone()), "selected": false });
        receipt["notifications"] = json!({ "recipients": 0, "state": "none" });
        receipt
    }
}

fn numbers(release: &Value) -> (&str, &str) {
    (release["version"].as_str().unwrap_or_default(), release["build"].as_str().unwrap_or_default())
}

pub(super) fn in_scope(caller: &Caller, app: Option<&str>) -> bool {
    match caller {
        Caller::Automation(Some(apps)) => app.is_some_and(|app| apps.iter().any(|id| id == app)),
        _ => true,
    }
}

fn problem(code: &str, detail: &str) -> Value {
    json!({ "code": code, "detail": detail })
}

pub(super) fn part_count(size: u64) -> u64 {
    size.div_ceil(PART_SIZE).max(1)
}

fn upload_json(upload: &Upload) -> Value {
    let received: Vec<u64> = upload.parts.keys().copied().collect();
    json!({
        "artifactId": upload.receipt.as_ref().map(|receipt| &receipt["artifact"]["id"]),
        "artwork": upload.artwork.is_some(),
        "expiresAt": UPLOAD_EXPIRES_AT,
        "id": upload.id,
        "maxSize": MAX_SIZE,
        "partCount": part_count(upload.size),
        "partSize": PART_SIZE,
        "receivedParts": received,
        "sha256": upload.sha256,
        "size": upload.size,
        "state": if upload.receipt.is_some() { "published" } else { "staged" },
    })
}

/// How `current` differs from `previous`, entitlement by entitlement.
fn differences(previous: &Value, current: &Value) -> Vec<Value> {
    let values = |value: &Value| -> Vec<String> {
        let mut values: Vec<String> = match value {
            Value::Array(items) => {
                items.iter().filter_map(Value::as_str).map(String::from).collect()
            }
            Value::String(text) => vec![text.clone()],
            _ => Vec::new(),
        };
        values.sort();
        values
    };
    KINDS
        .iter()
        .filter_map(|(field, kind)| {
            let (before, after) = (values(&previous[field]), values(&current[field]));
            (before != after).then(|| json!({ "kind": kind, "previous": before, "current": after }))
        })
        .collect()
}

pub(super) fn hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|byte| format!("{byte:02x}")).collect()
}
