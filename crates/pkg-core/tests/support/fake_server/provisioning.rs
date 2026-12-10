//! The server's device side: members' enrolled devices, the current builds that miss enabled ones,
//! downloading a build's IPA, fresh provisioning profiles, and replacing a build in place with a
//! re-signed upload.
//!
//! A device's member may download every app, and a build covers the UDIDs in `provisioned`. The
//! fake reads nothing from re-signed IPAs: a re-provisioned build covers the devices the profiles
//! generated for it last listed.

use std::collections::BTreeSet;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Value, json};

use super::catalog::{member_id, no_app, page};
use super::http::{Request, Response};
use super::oauth::Caller;
use super::publishing::{hex, in_scope, part_count};
use super::{App, Artifact, PROFILE_EXPIRES_AT, PUBLISHED_AT, State};

const REPROVISIONED_AT: &str = "2026-12-09T12:00:00Z";

/// A device enrolled to a member.
#[derive(Clone, Debug)]
pub(crate) struct Device {
    pub(crate) id: String,
    pub(crate) udid: String,
    pub(crate) label: String,
    /// The member's email.
    pub(crate) member: String,
    /// `manual`, `pending`, `processing`, `enabled`, or `failed`.
    pub(crate) registration: String,
    pub(crate) detail: Option<String>,
}

type Answer = Result<Response, Response>;

impl State {
    /// Enrolls a device with the UDID `udid` to `email`, registered with Apple as `registration`.
    pub(crate) fn add_device(
        &mut self,
        email: &str,
        udid: &str,
        label: &str,
        registration: &str,
    ) -> String {
        let id = self.id("device");
        self.devices.push(Device {
            id: id.clone(),
            udid: udid.into(),
            label: label.into(),
            member: email.into(),
            registration: registration.into(),
            detail: (registration == "failed").then(|| "Apple refused the device".into()),
        });
        id
    }

    /// Gives an artifact downloadable IPA bytes, which become its digest and size, and the app
    /// extensions in them.
    pub(crate) fn attach_ipa(&mut self, artifact: &str, bytes: Vec<u8>, extensions: &[&str]) {
        let artifact = self.artifact_mut(artifact).expect("a known artifact");
        artifact.sha256 = hex(&bytes);
        artifact.size = bytes.len() as u64;
        artifact.extensions = extensions.iter().map(|extension| (*extension).into()).collect();
        artifact.ipa = Some(bytes);
    }

    pub(crate) fn artifact(&self, id: &str) -> Option<(&App, &Artifact)> {
        self.apps.iter().find_map(|app| {
            app.artifacts.iter().find(|artifact| artifact.id == id).map(|artifact| (app, artifact))
        })
    }

    fn artifact_mut(&mut self, id: &str) -> Option<&mut Artifact> {
        self.apps.iter_mut().flat_map(|app| app.artifacts.iter_mut()).find(|a| a.id == id)
    }

    pub(super) fn provisioning(&mut self, request: &Request, words: &[&str]) -> Response {
        let answer = match (request.method.as_str(), words) {
            ("GET", ["devices"]) => self.list_devices(request),
            ("GET", ["provisioning", "pending"]) => self.pending(request),
            ("GET", ["apps", id, "provisioning"]) => self.app_provisioning(request, id),
            ("GET", ["artifacts", id, "ipa"]) => self.download(request, id),
            ("POST", ["artifacts", id, "provisioning-profiles"]) => self.profiles(request, id),
            _ => Err(Response::problem(404, "resource.not-found", "no such operation")),
        };
        answer.unwrap_or_else(|refusal| refusal)
    }

    fn list_devices(&self, request: &Request) -> Answer {
        self.administrator(request)?;
        let pending = request.param("pending") == Some("true");
        let items = self
            .devices
            .iter()
            .rev()
            .map(|device| (device, self.missing_apps(device)))
            .filter(|(_, missing)| !pending || !missing.is_empty())
            .map(|(device, missing)| self.device_json(device, &missing))
            .collect();
        page(items, request)
    }

    fn pending(&self, request: &Request) -> Answer {
        let caller = self.publisher(request)?;
        let items: Vec<Value> = self
            .apps
            .iter()
            .filter(|app| in_scope(&caller, Some(&app.id)))
            .filter_map(|app| self.provisioning_json(app).ok())
            .filter(|json| json["missingDevices"].as_array().is_some_and(|all| !all.is_empty()))
            .collect();
        Ok(Response::json(200, &json!({ "items": items })))
    }

    fn app_provisioning(&self, request: &Request, id: &str) -> Answer {
        let caller = self.publisher(request)?;
        let app = self.app(id).ok_or_else(|| no_app(id))?;
        scope(&caller, &app.id)?;
        Ok(Response::json(200, &self.provisioning_json(app)?))
    }

    fn download(&self, request: &Request, id: &str) -> Answer {
        let caller = self.publisher(request)?;
        let (app, artifact) = self.artifact(id).ok_or_else(|| no_artifact(id))?;
        scope(&caller, &app.id)?;
        let bytes = artifact.ipa.clone().ok_or_else(|| no_artifact(id))?;
        Ok(Response::bytes("application/octet-stream", bytes))
    }

    fn profiles(&mut self, request: &Request, id: &str) -> Answer {
        let caller = self.publisher(request)?;
        let (app, artifact) = self.artifact(id).ok_or_else(|| no_artifact(id))?;
        scope(&caller, &app.id)?;
        if self.faults.provisioning_unconfigured {
            return Err(Response::problem(
                409,
                "provisioning.unconfigured",
                "the server has no App Store Connect credentials",
            ));
        }
        current(app, artifact)?;
        let bundle_ids: Vec<String> = request.json()["bundleIds"]
            .as_array()
            .map(|ids| ids.iter().filter_map(Value::as_str).map(String::from).collect())
            .unwrap_or_default();
        let prefix = format!("{}.", app.bundle_id);
        if bundle_ids.is_empty()
            || bundle_ids.iter().any(|id| *id != app.bundle_id && !id.starts_with(&prefix))
        {
            return Err(Response::problem(422, "provisioning.bundle-id-invalid", "not the app's"));
        }
        let devices = self.profile_devices(artifact);
        let profiles: Vec<Value> = bundle_ids
            .iter()
            .map(|bundle_id| {
                json!({
                    "bundleId": bundle_id,
                    "content": STANDARD.encode(profile(bundle_id, &devices, &self.profile_certificates)),
                    "expiresAt": PROFILE_EXPIRES_AT,
                    "name": format!("pkg-managed development {bundle_id}"),
                    "uuid": format!("profile-{bundle_id}"),
                })
            })
            .collect();
        let artifact_id = artifact.id.clone();
        self.profiles.insert(artifact_id.clone(), devices.clone());
        Ok(Response::json(
            201,
            &json!({
                "artifactId": artifact_id,
                "devices": devices,
                "profiles": profiles,
                "signingMode": "development",
            }),
        ))
    }

    /// Replaces the current artifact's IPA with a complete upload, as `POST
    /// /api/uploads/{uploadId}/reprovisioning` does.
    pub(super) fn reprovision(&mut self, request: &Request, upload_id: &str) -> Response {
        self.replace(request, upload_id).unwrap_or_else(|refusal| refusal)
    }

    fn replace(&mut self, request: &Request, upload_id: &str) -> Answer {
        let caller = self.publisher(request)?;
        let upload = self
            .uploads
            .iter()
            .find(|upload| upload.id == upload_id)
            .cloned()
            .ok_or_else(|| Response::problem(404, "upload.not-found", "no such upload"))?;
        if let Some(receipt) = &upload.receipt {
            let mut receipt = receipt.clone();
            receipt["outcome"] = json!("existing");
            return Ok(Response::json(200, &receipt));
        }
        if u64::try_from(upload.parts.len()).ok() != Some(part_count(upload.size)) {
            return Err(Response::problem(409, "upload.parts-missing", "parts are missing"));
        }
        let bytes: Vec<u8> = upload.parts.values().flatten().copied().collect();
        if hex(&bytes) != upload.sha256 {
            return Err(Response::problem(422, "upload.digest-mismatch", "the digest differs"));
        }
        if std::mem::take(&mut self.faults.reprovision_conflict) {
            return Err(not_current());
        }
        let id = request.json()["artifactId"].as_str().unwrap_or_default().to_string();
        let (app, artifact) = self.artifact(&id).ok_or_else(|| no_artifact(&id))?;
        scope(&caller, &app.id)?;
        current(app, artifact)?;
        let devices = self.profiles.get(&id).cloned().ok_or_else(|| {
            Response::problem(422, "reprovision.devices-inconsistent", "no profiles were made")
        })?;
        let receipt = self.reprovision_receipt(app, artifact, &upload.sha256, &devices);
        let artifact = self.artifact_mut(&id).expect("the artifact");
        artifact.sha256 = upload.sha256.clone();
        artifact.size = upload.size;
        artifact.provisioned = devices;
        artifact.ipa = Some(bytes);
        let stored = self.uploads.iter_mut().find(|upload| upload.id == upload_id);
        stored.expect("the upload").receipt = Some(receipt.clone());
        Ok(Response::json(200, &receipt))
    }

    fn reprovision_receipt(
        &self,
        app: &App,
        artifact: &Artifact,
        sha256: &str,
        devices: &[String],
    ) -> Value {
        let before: BTreeSet<&String> = artifact.provisioned.iter().collect();
        let after: BTreeSet<&String> = devices.iter().collect();
        let added: Vec<&String> = after.difference(&before).copied().collect();
        let removed: Vec<&String> = before.difference(&after).copied().collect();
        let emailed: BTreeSet<&str> = self
            .devices
            .iter()
            .filter(|device| added.contains(&&device.udid))
            .map(|device| device.member.as_str())
            .collect();
        json!({
            "app": app_reference(app),
            "artifact": {
                "build": artifact.build,
                "id": artifact.id,
                "previousSha256": artifact.sha256,
                "profileExpiresAt": PROFILE_EXPIRES_AT,
                "reprovisionedAt": REPROVISIONED_AT,
                "sha256": sha256,
                "size": artifact.size,
                "version": artifact.version,
            },
            "devices": { "added": added, "removed": removed },
            "membersEmailed": emailed.len(),
            "outcome": "reprovisioned",
        })
    }

    /// Every enabled device of an active member, and every device the build already covers.
    fn profile_devices(&self, artifact: &Artifact) -> Vec<String> {
        let enabled = self.enabled_devices().map(|device| device.udid.clone());
        let devices: BTreeSet<String> =
            artifact.provisioned.iter().cloned().chain(enabled).collect();
        devices.into_iter().collect()
    }

    fn enabled_devices(&self) -> impl Iterator<Item = &Device> {
        self.devices.iter().filter(|device| {
            device.registration == "enabled"
                && self.member(&device.member).is_some_and(|member| member.state == "active")
        })
    }

    fn current_artifact<'a>(&self, app: &'a App) -> Option<&'a Artifact> {
        let id = app.current.as_ref()?;
        app.artifacts.iter().find(|artifact| artifact.id == *id)
    }

    /// The apps whose current build does not cover an enabled device.
    fn missing_apps(&self, device: &Device) -> Vec<Value> {
        if !self.enabled_devices().any(|enabled| enabled.id == device.id) {
            return Vec::new();
        }
        self.apps
            .iter()
            .filter_map(|app| Some((app, self.current_artifact(app)?)))
            .filter(|(_, artifact)| !artifact.provisioned.contains(&device.udid))
            .map(|(app, artifact)| {
                json!({
                    "appId": app.id,
                    "artifactId": artifact.id,
                    "build": artifact.build,
                    "bundleId": app.bundle_id,
                    "name": app.name,
                    "version": artifact.version,
                })
            })
            .collect()
    }

    fn device_json(&self, device: &Device, missing: &[Value]) -> Value {
        let status = match device.registration.as_str() {
            "enabled" if missing.is_empty() => "ready",
            "enabled" => "waiting-for-build",
            "pending" => "registering",
            "processing" => "processing",
            _ => "action-needed",
        };
        json!({
            "enrolledAt": PUBLISHED_AT,
            "id": device.id,
            "label": device.label,
            "member": self.member_reference(&device.member),
            "missingApps": missing,
            "model": "iPhone17,1",
            "name": device.label,
            "osBuild": "24A335",
            "pkgStatus": status,
            "registration": {
                "detail": device.detail,
                "state": device.registration,
                "updatedAt": PUBLISHED_AT,
            },
            "udid": device.udid,
            "updatedAt": PUBLISHED_AT,
        })
    }

    fn member_reference(&self, email: &str) -> Value {
        let name = self.member(email).and_then(|member| member.name.clone()).unwrap_or_default();
        json!({ "email": email, "memberId": member_id(email), "name": name })
    }

    fn provisioning_json(&self, app: &App) -> Result<Value, Response> {
        let artifact = self
            .current_artifact(app)
            .ok_or_else(|| Response::problem(404, "artifact.not-found", "no current build"))?;
        let missing: Vec<Value> = self
            .enabled_devices()
            .filter(|device| !artifact.provisioned.contains(&device.udid))
            .map(|device| {
                json!({
                    "id": device.id,
                    "label": device.label,
                    "member": self.member_reference(&device.member),
                    "udid": device.udid,
                })
            })
            .collect();
        Ok(json!({
            "app": app_reference(app),
            "artifact": {
                "build": artifact.build,
                "extensions": artifact.extensions,
                "id": artifact.id,
                "profileExpiresAt": PROFILE_EXPIRES_AT,
                "sha256": artifact.sha256,
                "signingMode": "development",
                "size": artifact.size,
                "version": artifact.version,
            },
            "missingDevices": missing,
        }))
    }
}

fn app_reference(app: &App) -> Value {
    json!({ "bundleId": app.bundle_id, "id": app.id, "name": app.name, "teamId": app.team_id })
}

/// A profile for `bundle_id` listing `devices` and letting `certificates` (DER) sign, wrapped like
/// Apple's but signed by nobody; pkg writes it into the bundle as it is.
pub(crate) fn profile(bundle_id: &str, devices: &[String], certificates: &[Vec<u8>]) -> Vec<u8> {
    use plist::Value as Plist;
    let mut profile = plist::Dictionary::new();
    profile.insert("Name".into(), Plist::String(format!("pkg-managed development {bundle_id}")));
    let listed = devices.iter().cloned().map(Plist::String).collect();
    profile.insert("ProvisionedDevices".into(), Plist::Array(listed));
    let allowed = certificates.iter().cloned().map(Plist::Data).collect();
    profile.insert("DeveloperCertificates".into(), Plist::Array(allowed));
    let mut xml = Vec::new();
    Plist::Dictionary(profile).to_writer_xml(&mut xml).expect("XML");
    crate::ipa_fixture::cms(&xml)
}

fn scope(caller: &Caller, app: &str) -> Result<(), Response> {
    if in_scope(caller, Some(app)) {
        Ok(())
    } else {
        Err(Response::problem(403, "publication.app-not-in-scope", "not this app"))
    }
}

fn current(app: &App, artifact: &Artifact) -> Result<(), Response> {
    if app.current.as_deref() == Some(artifact.id.as_str()) { Ok(()) } else { Err(not_current()) }
}

fn not_current() -> Response {
    Response::problem(409, "artifact.not-current", "the app's current build changed")
}

fn no_artifact(id: &str) -> Response {
    Response::problem(404, "artifact.not-found", &format!("no artifact {id}"))
}
