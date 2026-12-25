//! `pkg server publish`: build with Xcode, or take an IPA, and publish it to the server.

use std::path::PathBuf;

use pkg_core::ReceiptStatus;
use pkg_core::server::{
    BuildNumberSource, ExpectedCurrent, ExportMethod, ICloudEnvironment, PublishReceipt,
    PublishRequest, PublishSource, XcodeInputs,
};
use schemars::schema_for;
use serde_json::{Value, json};

use super::common::{execute_server, for_people, table};
use super::server::{SERVER, size};
use super::server_groups::{group_option, names};
use crate::failure::{ErrorCode, Failure};
use crate::invocation::Invocation;
use crate::registry::{
    ArgumentKind, ArgumentSpec, CommandSpec, DRY_RUN, Effect, Example, Requirement, ValueKind,
};
use crate::response::{RenderOutput, Response};

const fn text(name: &'static str, summary: &'static str) -> ArgumentSpec {
    ArgumentSpec {
        name,
        kind: ArgumentKind::Option,
        value: ValueKind::String,
        required: false,
        default: None,
        multiple: false,
        summary,
    }
}

const fn flag(name: &'static str, summary: &'static str) -> ArgumentSpec {
    ArgumentSpec {
        name,
        kind: ArgumentKind::Flag,
        value: ValueKind::Boolean,
        required: false,
        default: None,
        multiple: false,
        summary,
    }
}

/// The options that describe a build from Xcode, which `--ipa` cannot be combined with.
const BUILD_INPUTS: &[&str] = &[
    "workspace",
    "project",
    "scheme",
    "configuration",
    "team",
    "export-method",
    "icloud-environment",
    "build-number",
    "allow-provisioning-updates",
];

pub static COMMANDS: &[CommandSpec] = &[CommandSpec {
    id: "server.publish",
    path: &["server", "publish"],
    aliases: &[],
    summary: "Build an app with Xcode, or take an IPA, and publish it to the server",
    description: "Without --ipa, reads `pkg-server.toml` in the current directory (workspace or \
        project, scheme, configuration, team, export method, iCloud environment, catalog \
        description, preparation command), which the options override, runs the preparation \
        command, archives the scheme with `xcodebuild` at an automatic build number (the current \
        Unix time, or one more than the newest published build when that is larger) or \
        --build-number, stops if the archived Info.plist did not take it, and exports a \
        development or ad hoc IPA. With --ipa, publishes that IPA as it is, on any operating \
        system. Either way pkg checks the IPA's structure, profile, and entitlements, runs \
        `codesign` and `security` where they exist, and asks the server whether it would accept \
        the release before uploading: a version and build already published with other bytes is \
        CONFLICT; a release that is not newer, a change of iCloud, push, app group, keychain, or \
        associated-domain entitlements without --allow-compatibility-changes, or an iCloud app \
        without an iCloud environment is PRECONDITION_FAILED. It uploads in parts, resumes an \
        interrupted upload of the same IPA, sends the app icon as artwork, halved until it fits \
        the server's limit, and publishes the build as current only if the current build is \
        still the one it saw or --expect-current names; otherwise CONFLICT, and nothing is \
        published. A new app gets All members unless --group, repeatable, names the groups that \
        may download it instead; --group \"All members\" stands alone, and naming it together \
        with a custom group is INVALID_ARGUMENT. Before anything is built or uploaded, --group is \
        PRECONDITION_FAILED for an app the server already has, whose groups only `pkg server \
        apps access` changes, and PERMISSION_DENIED with an automation credential. When \
        `pkg-server.toml` sets `presence-schemes-from-server = true`, for building pkg itself, \
        pkg reads the server's presence schemes before the preparation command and passes it, \
        as PKG_PRESENCE_SCHEMES, pkg's own scheme first, then the server's without repeats, at \
        most 25; xcodebuild never receives them. The receipt names the app, \
        release, digest, artwork, outcome, current build, the groups a new app was given, the \
        presence schemes included and left out over the limit, and notification state, never \
        a download link. Only \
        --allow-provisioning-updates lets Xcode change provisioning profiles; pkg never \
        registers devices or edits project files. --dry-run reads the configuration, the build \
        settings or the IPA, the groups, the presence schemes, and the server's preflight, \
        reports the build number, artwork, and presence schemes it would use and what it cannot \
        know before building, and prepares, builds, uploads, and publishes nothing.",
    arguments: &[
        text("ipa", "Publish this built and signed IPA instead of building with Xcode"),
        text("workspace", "The Xcode workspace to archive, instead of pkg-server.toml's"),
        text("project", "The Xcode project to archive, instead of pkg-server.toml's"),
        text("scheme", "The scheme to archive"),
        text("configuration", "The build configuration; Release unless pkg-server.toml says"),
        text("team", "The Apple developer team ID that signs the app, such as ABCDE12345"),
        ArgumentSpec {
            name: "export-method",
            kind: ArgumentKind::Option,
            value: ValueKind::Choice(&["development", "ad-hoc"]),
            required: false,
            default: None,
            multiple: false,
            summary: "Development or ad hoc signing; development unless pkg-server.toml says",
        },
        ArgumentSpec {
            name: "icloud-environment",
            kind: ArgumentKind::Option,
            value: ValueKind::Choice(&["Development", "Production"]),
            required: false,
            default: None,
            multiple: false,
            summary: "The iCloud environment of an app that uses iCloud; pkg never picks one",
        },
        ArgumentSpec {
            name: "build-number",
            kind: ArgumentKind::Option,
            value: ValueKind::Integer { min: 1, max: None },
            required: false,
            default: None,
            multiple: false,
            summary: "Build with this build number instead of an automatic one; refused unless \
                      the release is newer than the newest published",
        },
        text("notes", "Release notes for members; they must explain a compatibility change"),
        text(
            "expect-current",
            "Publish only if this artifact ID, or `none`, is the app's current build; by \
             default the one the server reported when publishing began",
        ),
        flag(
            "allow-compatibility-changes",
            "Publish even though iCloud, push, app group, keychain, or associated-domain \
             entitlements changed since the current build; --notes must explain it",
        ),
        flag(
            "allow-provisioning-updates",
            "Let Xcode create or update provisioning profiles while it archives and exports",
        ),
        group_option(
            "Let this group, by ID or name, download the app instead of All members; repeat for \
             several custom groups. Only for an app the server does not have yet",
        ),
        SERVER,
        DRY_RUN,
    ],
    effect: Effect::Modifies("the server's catalog: a new build, made current, and notifications"),
    requires: &[Requirement::Server, Requirement::Xcode],
    dry_run: true,
    idempotent: false,
    errors: &[
        ErrorCode::InvalidArgument,
        ErrorCode::NotFound,
        ErrorCode::PreconditionFailed,
        ErrorCode::Unauthenticated,
        ErrorCode::PermissionDenied,
        ErrorCode::Conflict,
        ErrorCode::BuildFailed,
        ErrorCode::Unavailable,
    ],
    examples: &[
        Example {
            summary: "Preview publishing the project here",
            args: &["server", "publish", "--dry-run"],
        },
        Example {
            summary: "Build, sign, and publish the project here",
            args: &["server", "publish", "--notes", "Boxes can be shared from Photos."],
        },
        Example {
            summary: "Publish an IPA built elsewhere, such as in CI",
            args: &["server", "publish", "--ipa", "Boxie.ipa", "--notes", "Nightly build"],
        },
    ],
    synonyms: &[
        "upload", "release", "deploy", "ship", "build", "archive", "ipa", "xcode", "ios", "store",
    ],
    output_schema: || schema_for!(PublishReceipt),
    run: publish,
}];

fn publish(invocation: &Invocation) -> Result<Response, Failure> {
    let directory = std::env::current_dir().map_err(|error| {
        Failure::precondition(format!("cannot read the current directory: {error}"))
    })?;
    let source = match invocation.string("ipa") {
        Some(ipa) => {
            let given: Vec<String> = BUILD_INPUTS
                .iter()
                .filter(|name| invocation.given(name))
                .map(|name| format!("--{name}"))
                .collect();
            if !given.is_empty() {
                return Err(Failure::invalid_argument(format!(
                    "--ipa publishes an IPA as it was built, so it cannot be combined with {}",
                    given.join(", ")
                ))
                .with_details(json!({ "argument": "ipa", "conflicts": given })));
            }
            PublishSource::Ipa(directory.join(ipa))
        }
        None => PublishSource::Xcode(XcodeInputs {
            workspace: invocation.string("workspace").map(PathBuf::from),
            project: invocation.string("project").map(PathBuf::from),
            scheme: invocation.string("scheme"),
            configuration: invocation.string("configuration"),
            team: invocation.string("team"),
            export_method: invocation.string("export-method").map(|method| {
                if method == "ad-hoc" { ExportMethod::AdHoc } else { ExportMethod::Development }
            }),
            icloud_environment: invocation.string("icloud-environment").map(|environment| {
                if environment == "Production" {
                    ICloudEnvironment::Production
                } else {
                    ICloudEnvironment::Development
                }
            }),
            build_number: invocation.integer("build-number"),
            allow_provisioning_updates: invocation.flag("allow-provisioning-updates"),
            directory,
        }),
    };
    let request = PublishRequest {
        server: invocation.string("server"),
        source,
        notes: invocation.string("notes").unwrap_or_default(),
        expect_current: invocation.string("expect-current").map(|current| {
            if current == "none" {
                ExpectedCurrent::Nothing
            } else {
                ExpectedCurrent::Artifact(current)
            }
        }),
        allow_compatibility_changes: invocation.flag("allow-compatibility-changes"),
        groups: invocation.strings("group"),
        mode: invocation.mode(),
    };
    execute_server(invocation, |client, progress| client.server_publish(request, progress))
}

impl RenderOutput for PublishReceipt {
    fn render_text(&self) -> String {
        let release = format!(
            "{} {} ({})",
            self.app.name.as_deref().or(self.app.bundle_id.as_deref()).unwrap_or("the app"),
            self.release.version.as_deref().unwrap_or("?"),
            self.release.build.as_deref().unwrap_or("?"),
        );
        let headline = match (self.status, self.outcome.as_deref()) {
            (ReceiptStatus::DryRun, _) => format!("Would publish {release} to {}.", self.server),
            (_, Some("existing")) => format!(
                "{} already had {release}; nothing changed and no one was notified again.",
                self.server
            ),
            _ if self.current.selected == Some(true) => {
                format!("Published {release} to {} as the current build.", self.server)
            }
            _ => format!("Published {release} to {}.", self.server),
        };
        let mut rows: Vec<Vec<String>> = Vec::new();
        let mut row = |label: &str, value: String| rows.push(vec![label.to_string(), value]);
        let identity = [
            self.app.bundle_id.clone(),
            self.app.team_id.as_ref().map(|team| format!("team {team}")),
            self.app.id.as_ref().map(|id| format!("app ID {id}")),
        ];
        let identity: Vec<String> = identity.into_iter().flatten().collect();
        if !identity.is_empty() {
            row("app", identity.join(", "));
        }
        let newest = self
            .newest_published
            .as_ref()
            .map(|newest| format!("; newest published {} ({})", newest.version, newest.build))
            .unwrap_or_default();
        let source = match self.build_number {
            BuildNumberSource::Automatic => "automatic",
            BuildNumberSource::Explicit => "chosen",
            BuildNumberSource::Ipa => "the IPA's own",
        };
        match &self.release.build {
            Some(build) => row("build number", format!("{build}, {source}{newest}")),
            None => row("build number", format!("unknown until the project is prepared{newest}")),
        }
        match (&self.ipa, &self.artifact) {
            (Some(ipa), Some(artifact)) => {
                row("IPA", format!("{}, {}", for_people(ipa), size(artifact.size)));
                row("sha256", artifact.sha256.clone());
            }
            _ => row("IPA", "not built yet, so its digest, size and artwork are unknown".into()),
        }
        if let Some(artwork) = &self.artwork {
            let pixels = format!("{}×{} pixels", artwork.width, artwork.height);
            row("artwork", format!("{pixels}, {}", size(artwork.size)));
        }
        let current = match (self.status, &self.current.expected) {
            (ReceiptStatus::DryRun, Some(expected)) => format!("would replace {expected}"),
            (ReceiptStatus::DryRun, None) => "would become the app's first current build".into(),
            _ => match &self.current.artifact_id {
                Some(id) => id.clone(),
                None => "none".into(),
            },
        };
        row("current build", current);
        for change in &self.compatibility_changes {
            row(
                "changes",
                format!(
                    "{}: {} -> {}",
                    change.kind,
                    change.previous.join(", "),
                    change.current.join(", ")
                ),
            );
        }
        if let Some(groups) = &self.groups {
            row("groups", names(groups));
        }
        if let Some(schemes) = &self.presence_schemes {
            for scheme in &schemes.included {
                row("presence scheme", scheme.clone());
            }
            for scheme in &schemes.omitted {
                row("over the limit", scheme.clone());
            }
        }
        if let Some(notifications) = &self.notifications {
            let state = match notifications.state.as_str() {
                "queued" => format!(
                    "queued for {} {}, not yet delivered",
                    notifications.recipients,
                    if notifications.recipients == 1 { "member" } else { "members" }
                ),
                "none" => "none queued".into(),
                "unknown" => "unknown: the server's answer was lost".into(),
                other => other.to_string(),
            };
            row("notifications", state);
        }
        if self.provisioning_updates {
            row("provisioning", "Xcode may create or update provisioning profiles".into());
        }
        row(
            "verification",
            match &self.apple_verification.reason {
                None => "codesign and security accepted the signature and profile".into(),
                Some(reason) => format!("Apple's tools did not run: {reason}"),
            },
        );
        let mut text = format!("{headline}\n{}", table(&rows));
        if self.status == ReceiptStatus::DryRun {
            text.push_str("Dry run: nothing was built, uploaded, or published.\n");
        }
        text
    }

    fn render_json(&self) -> Value {
        json!({
            "status": self.status,
            "server": self.server,
            "source": self.source,
            "ipa": self.ipa.as_ref().map(|ipa| ipa.to_string_lossy()),
            "app": self.app,
            "release": self.release,
            "buildNumber": self.build_number,
            "newestPublished": self.newest_published,
            "artifact": self.artifact,
            "artwork": self.artwork,
            "outcome": self.outcome,
            "current": self.current,
            "notifications": self.notifications,
            "appleVerification": self.apple_verification,
            "provisioningUpdates": self.provisioning_updates,
            "compatibilityChanges": self.compatibility_changes,
            "groups": self.groups,
            "presenceSchemes": self.presence_schemes,
            "unknown": self.unknown,
        })
    }
}
