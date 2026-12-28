//! `server_publish`: build with Xcode or take an IPA, check it, ask the server, upload, publish.

mod checks;
mod presence;
mod project;
mod request;
pub(super) mod upload;
pub(super) mod xcode;

use std::collections::BTreeMap;
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

pub use request::{
    AppleVerification, BuildNumberSource, CurrentBuild, ExpectedCurrent, ExportMethod,
    ICloudEnvironment, Notifications, PresenceSchemes, PublishReceipt, PublishRequest,
    PublishSource, PublishSourceKind, PublishedApp, PublishedArtifact, PublishedArtwork,
    PublishedRelease, XcodeInputs,
};

use self::checks::{Candidate, Verdict};
use self::project::Project;
use self::xcode::{Tools, Verification};
use crate::server::api::PublicationRequest;
use crate::server::catalog::ReleaseNumbers;
use crate::server::groups::{self, GroupReference};
use crate::server::ipa::{self, Artwork, Ipa};
use crate::server::oauth::now_seconds;
use crate::server::session::Session;
use crate::server::version::{Number, automatic_build};
use crate::{
    Client, Error, ErrorDetails, ErrorKind, Outcome, Progress, ReceiptStatus, Recovery, ServerStep,
    Settings,
};

impl Client {
    /// Publishes an app to the server: builds it with Xcode or takes a built IPA, checks it, asks
    /// the server's preflight, uploads it in parts, and publishes it as the app's current build.
    /// A dry run reads the configuration, the project's build settings or the IPA, and the
    /// preflight, and builds, uploads, and publishes nothing.
    ///
    /// # Errors
    ///
    /// `InvalidArgument` for malformed inputs, All members named together with a custom group, or
    /// an IPA the server would refuse; `NotFound` for a missing IPA or group; `PreconditionFailed`
    /// for a release that is not newer, a refused compatibility change, a missing iCloud
    /// environment, a build number Xcode did not use, groups for an app the server has, or a
    /// server too old to list the presence schemes `pkg-server.toml` asks for;
    /// `Conflict` for reused version/build numbers or a current build that changed; `BuildFailed`
    /// when a tool fails; `PermissionDenied`, `Unauthenticated`, and `Unavailable` from the server.
    pub fn server_publish(
        &mut self,
        request: PublishRequest,
        progress: &mut dyn FnMut(Progress<'_>),
    ) -> Result<Outcome<PublishReceipt>, Error> {
        let PublishRequest {
            server,
            source,
            notes,
            expect_current,
            allow_compatibility_changes,
            groups,
            mode,
        } = request;
        let tool_environment = tool_environment(&self.settings);
        let mut run = Run {
            settings: &self.settings,
            notes,
            expect_current,
            allow_compatibility_changes,
            requested_groups: groups,
            groups: None,
            dry_run: mode.is_dry_run(),
            warnings: Vec::new(),
            observed_current: None,
            presence_schemes: None,
            tool_environment: &tool_environment,
        };
        let receipt = match source {
            PublishSource::Ipa(path) => run.ipa(server.as_deref(), &path, progress)?,
            PublishSource::Xcode(inputs) => run.xcode(server.as_deref(), &inputs, progress)?,
        };
        Ok(Outcome::with_warnings(receipt, run.warnings, progress))
    }
}

/// One publication's inputs and the warnings it collects.
struct Run<'a> {
    settings: &'a Settings,
    notes: String,
    expect_current: Option<ExpectedCurrent>,
    allow_compatibility_changes: bool,
    /// The groups a new app is to get, by ID or name, as requested.
    requested_groups: Vec<String>,
    /// The groups a new app is to get, once read from the server; `None` without any.
    groups: Option<Vec<GroupReference>>,
    dry_run: bool,
    warnings: Vec<String>,
    /// The current build the server reported when publishing began, before any build: what
    /// publication is conditional on unless the request names another.
    observed_current: Option<String>,
    /// The presence schemes chosen for `prepare`, when the project asks for them.
    presence_schemes: Option<PresenceSchemes>,
    /// The environment every tool runs with: the child environment without
    /// `PKG_PRESENCE_SCHEMES`, which only `prepare` gets, and only as chosen.
    tool_environment: &'a BTreeMap<OsString, OsString>,
}

impl Run<'_> {
    fn ipa(
        &mut self,
        server: Option<&str>,
        path: &Path,
        progress: &mut dyn FnMut(Progress<'_>),
    ) -> Result<PublishReceipt, Error> {
        progress(Progress::Server(ServerStep::Verify));
        let ipa = ipa::inspect(path, SystemTime::now())?;
        let verification = self.verify(&ipa, progress)?;
        checks::icloud_environment_present(&ipa)?;
        let session = Session::open(self.settings, server)?;
        self.choose_groups(&session)?;
        progress(Progress::Server(ServerStep::Preflight));
        let verdict = checks::preflight(&session, &Candidate::of(&ipa))?;
        self.observed_current = verdict.inner.current_artifact_id.clone();
        self.refuse_groups_for_existing_app(&verdict, &session)?;
        self.refuse(&verdict, &session, BuildNumberSource::Ipa, Some(&ipa.path))?;
        if self.dry_run {
            return Ok(self.dry_receipt(
                &session,
                PublishSourceKind::Ipa,
                BuildNumberSource::Ipa,
                Some(&ipa),
                &Candidate::of(&ipa),
                &verdict,
                &verification,
                false,
            ));
        }
        self.publish(
            &session,
            &ipa,
            PublishSourceKind::Ipa,
            BuildNumberSource::Ipa,
            &verdict,
            &verification,
            false,
            None,
            progress,
        )
    }

    fn xcode(
        &mut self,
        server: Option<&str>,
        inputs: &XcodeInputs,
        progress: &mut dyn FnMut(Progress<'_>),
    ) -> Result<PublishReceipt, Error> {
        let project = project::resolve(inputs)?;
        let tools = Tools::new(self.tool_environment);
        let xcodebuild = tools.xcodebuild()?;
        let session = Session::open(self.settings, server)?;
        self.choose_groups(&session)?;
        if project.presence_schemes_from_server {
            self.presence_schemes = Some(presence::read(&session)?);
        }
        if !self.dry_run
            && let Some(prepare) = &project.prepare
        {
            progress(Progress::Server(ServerStep::Prepare));
            run_prepare(
                self.tool_environment,
                &project,
                prepare,
                self.presence_schemes.as_ref(),
                progress,
            )?;
        }
        // A workspace that `prepare` generates does not exist before a dry run would run it.
        let settings =
            if self.dry_run && project.prepare.is_some() && !xcode::exists(&project.container) {
                None
            } else {
                Some(xcode::build_settings(&tools, &xcodebuild, &project)?)
            };
        if settings.as_ref().is_some_and(|settings| settings.uses_icloud)
            && project.icloud_environment.is_none()
        {
            return Err(checks::missing_icloud_environment());
        }
        let bundle_id = settings.as_ref().and_then(|settings| settings.bundle_id.clone());
        let version = settings.as_ref().and_then(|settings| settings.version.clone());
        let source = if inputs.build_number.is_some() {
            BuildNumberSource::Explicit
        } else {
            BuildNumberSource::Automatic
        };
        progress(Progress::Server(ServerStep::Preflight));
        let Some(bundle_id) = bundle_id else {
            return self.unknown_app_dry_run(&session, &project, inputs, source);
        };
        let mut candidate = Candidate {
            team: project.team.clone(),
            bundle_id,
            version: version.clone().unwrap_or_else(|| "0".into()),
            build: inputs.build_number.unwrap_or_else(now_seconds).to_string(),
            sha256: None,
            compatibility: None,
        };
        let mut verdict = checks::preflight(&session, &candidate)?;
        if inputs.build_number.is_none() {
            let newest = verdict.newest_build();
            let build = automatic_build(now_seconds(), newest.as_ref()).to_string();
            if build != candidate.build {
                candidate.build = build;
                verdict = checks::preflight(&session, &candidate)?;
            }
        }
        self.observed_current = verdict.inner.current_artifact_id.clone();
        self.refuse_groups_for_existing_app(&verdict, &session)?;
        if version.is_some() {
            self.refuse(&verdict, &session, source, None)?;
        }
        if self.dry_run {
            let candidate = Candidate { version: version.unwrap_or_default(), ..candidate };
            return Ok(self.dry_receipt(
                &session,
                PublishSourceKind::Xcode,
                source,
                None,
                &candidate,
                &verdict,
                &Verification::NotRun("nothing is built in a dry run".into()),
                inputs.allow_provisioning_updates,
            ));
        }
        let ipa = self.build(
            &tools,
            &xcodebuild,
            &project,
            &candidate.build,
            inputs.allow_provisioning_updates,
            progress,
        )?;
        progress(Progress::Server(ServerStep::Verify));
        let ipa = ipa::inspect(&ipa, SystemTime::now())?;
        let verification = self.verify(&ipa, progress)?;
        progress(Progress::Server(ServerStep::Preflight));
        let verdict = checks::preflight(&session, &Candidate::of(&ipa))?;
        self.refuse_groups_for_existing_app(&verdict, &session)?;
        self.refuse(&verdict, &session, source, Some(&ipa.path))?;
        self.publish(
            &session,
            &ipa,
            PublishSourceKind::Xcode,
            source,
            &verdict,
            &verification,
            inputs.allow_provisioning_updates,
            project.description.clone(),
            progress,
        )
    }

    /// Archives and exports at `build`, stopping when the archive did not take the number.
    fn build(
        &self,
        tools: &Tools<'_>,
        xcodebuild: &Path,
        project: &Project,
        build: &str,
        allow_provisioning_updates: bool,
        progress: &mut dyn FnMut(Progress<'_>),
    ) -> Result<PathBuf, Error> {
        let directory = self
            .settings
            .cache_dir
            .join("server/builds")
            .join(format!("{}-{build}", project.scheme));
        if directory.exists() {
            std::fs::remove_dir_all(&directory).map_err(|error| unwritable(&directory, &error))?;
        }
        std::fs::create_dir_all(&directory).map_err(|error| unwritable(&directory, &error))?;
        let archive = directory.join(format!("{}.xcarchive", project.scheme));
        progress(Progress::Server(ServerStep::Archive { scheme: &project.scheme, build }));
        xcode::archive(
            tools,
            xcodebuild,
            project,
            build,
            &archive,
            allow_provisioning_updates,
            progress,
        )?;
        let app = xcode::archived_app(&archive)?;
        let archived = xcode::archived_build(&app)?;
        if archived.as_deref() != Some(build) {
            return Err(Error::precondition(format!(
                "the archived app's CFBundleVersion is {}, not the build number {build} pkg passed as CURRENT_PROJECT_VERSION; the target sets it some other way",
                archived.as_deref().unwrap_or("missing")
            ))
            .with_details(ErrorDetails { build: Some(build.to_string()), path: Some(app.join("Info.plist")), reason: Some("build-number-ignored".into()), ..Default::default() })
            .recover(Recovery::UseCurrentProjectVersion));
        }
        let uses_icloud = ipa::bundle_uses_icloud(&app)?;
        if uses_icloud && project.icloud_environment.is_none() {
            return Err(checks::missing_icloud_environment());
        }
        let options = directory.join("ExportOptions.plist");
        xcode::export_options(project, uses_icloud, &options)?;
        progress(Progress::Server(ServerStep::Export));
        let export = directory.join("export");
        xcode::export(
            tools,
            xcodebuild,
            project,
            &archive,
            &options,
            &export,
            allow_provisioning_updates,
            progress,
        )
    }

    /// Apple's verification of the IPA, on a copy of its app extracted into the cache.
    fn verify(
        &mut self,
        ipa: &Ipa,
        progress: &mut dyn FnMut(Progress<'_>),
    ) -> Result<Verification, Error> {
        let tools = Tools::new(self.tool_environment);
        if tools.find("codesign").is_none() || tools.find("security").is_none() {
            return Ok(Verification::NotRun(
                "codesign and security are not available on this machine".into(),
            ));
        }
        let scratch = self.settings.cache_dir.join(format!("server/verify-{}", std::process::id()));
        let app = ipa::extract_app(ipa, &scratch)?;
        let verified = xcode::verify(&tools, &app, &scratch, progress);
        if let Err(error) = std::fs::remove_dir_all(&scratch) {
            self.warnings.push(format!("cannot remove {}: {error}", scratch.display()));
        }
        verified
    }

    /// Stops before uploading anything the server would refuse.
    fn refuse(
        &self,
        verdict: &Verdict,
        session: &Session,
        source: BuildNumberSource,
        ipa: Option<&Path>,
    ) -> Result<(), Error> {
        checks::refusals(
            verdict,
            session,
            source,
            self.allow_compatibility_changes,
            &self.notes,
            ipa,
        )
    }

    /// Reads the server's groups for the ones the request names. Only an administrator's login
    /// may choose them: an automation credential is refused before anything is read or built.
    fn choose_groups(&mut self, session: &Session) -> Result<(), Error> {
        if self.requested_groups.is_empty() {
            return Ok(());
        }
        if self.settings.server_token.is_some() {
            return Err(Error::new(
                ErrorKind::PermissionDenied,
                "an automation credential cannot choose which groups may download a new app; only \
                 an administrator's login can",
            )
            .with_details(ErrorDetails {
                server: Some(session.origin().to_string()),
                argument: Some("group".into()),
                reason: Some("auth.forbidden".into()),
                ..Default::default()
            }));
        }
        let all = groups::all_groups(session)?;
        let found = groups::find_all(session, &all, &self.requested_groups)?;
        groups::refuse_combined(session, &found)?;
        self.groups = Some(found);
        Ok(())
    }

    /// Refuses to choose groups for an app the server already has: publishing never changes who
    /// can download an app.
    fn refuse_groups_for_existing_app(
        &self,
        verdict: &Verdict,
        session: &Session,
    ) -> Result<(), Error> {
        let (Some(_), Some(app)) = (&self.groups, &verdict.inner.app_id) else {
            return Ok(());
        };
        let bundle_id = &verdict.candidate.bundle_id;
        Err(Error::precondition(format!(
            "{} already has {bundle_id}, and publishing never changes which groups may download an \
             app",
            session.origin()
        ))
        .with_details(ErrorDetails {
            server: Some(session.origin().to_string()),
            reason: Some("publication.existing-app-groups".into()),
            apps: Some(vec![app.clone()]),
            ..Default::default()
        })
        .recover(Recovery::ServerAppAccess(bundle_id.clone())))
    }

    fn expected_current(&self) -> Option<String> {
        match &self.expect_current {
            Some(ExpectedCurrent::Nothing) => None,
            Some(ExpectedCurrent::Artifact(id)) => Some(id.clone()),
            None => self.observed_current.clone(),
        }
    }

    #[expect(clippy::too_many_arguments, reason = "the receipt reports every one of them")]
    fn publish(
        &mut self,
        session: &Session,
        ipa: &Ipa,
        kind: PublishSourceKind,
        source: BuildNumberSource,
        verdict: &Verdict,
        verification: &Verification,
        provisioning_updates: bool,
        description: Option<String>,
        progress: &mut dyn FnMut(Progress<'_>),
    ) -> Result<PublishReceipt, Error> {
        let staged = upload::send(session, &upload::Payload::of(ipa), progress)?;
        let mut artwork = None;
        if staged.state == "staged"
            && let Some(fitted) = self.artwork(ipa, verdict)
        {
            match upload::send_artwork(session, &staged, &fitted.png, progress) {
                Ok(()) => artwork = Some(published_artwork(&fitted)),
                Err(warning) => self.warnings.push(warning),
            }
        }
        let expected = self.expected_current();
        let publication = PublicationRequest {
            notes: self.notes.clone(),
            description: description.map(Some),
            expected_current_artifact_id: expected.clone(),
            allow_compatibility_changes: self.allow_compatibility_changes,
            group_ids: self
                .groups
                .as_ref()
                .map(|groups| groups.iter().map(|group| group.id.clone()).collect()),
        };
        let published =
            upload::publish(session, &staged, &publication, progress).map_err(|error| {
                checks::explain_conflict(groups::explain_combined(session, error), session, ipa)
            })?;
        let receipt = published.receipt;
        let notifications = if published.recovered {
            self.warnings.push(
                "the server's answer to the publication was lost; it published the build, but pkg cannot tell whether notifications were queued".into(),
            );
            Notifications { state: "unknown".into(), recipients: 0 }
        } else {
            Notifications {
                state: receipt.notifications.state.clone(),
                recipients: receipt.notifications.recipients,
            }
        };
        Ok(PublishReceipt {
            status: ReceiptStatus::Completed,
            server: session.origin().to_string(),
            source: kind,
            ipa: Some(ipa.path.clone()),
            app: PublishedApp {
                id: Some(receipt.app.id),
                name: Some(receipt.app.name),
                team_id: Some(receipt.app.team_id),
                bundle_id: Some(receipt.app.bundle_id),
            },
            release: PublishedRelease {
                version: Some(receipt.release.version),
                build: Some(receipt.release.build),
                notes: receipt.release.notes,
            },
            build_number: source,
            newest_published: verdict.newest(),
            artifact: Some(PublishedArtifact {
                id: Some(receipt.artifact.id),
                sha256: receipt.artifact.sha256,
                size: ipa.size,
            }),
            artwork,
            outcome: Some(if published.recovered { "published".into() } else { receipt.outcome }),
            current: CurrentBuild {
                expected,
                selected: Some(receipt.current.selected || published.recovered),
                artifact_id: receipt.current.artifact_id,
            },
            notifications: Some(notifications),
            apple_verification: apple_verification(verification),
            provisioning_updates,
            compatibility_changes: verdict.changes(),
            groups: self.groups.clone(),
            presence_schemes: self.presence_schemes.take(),
            unknown: Vec::new(),
        })
    }

    #[expect(clippy::too_many_arguments, reason = "the receipt reports every one of them")]
    fn dry_receipt(
        &mut self,
        session: &Session,
        kind: PublishSourceKind,
        source: BuildNumberSource,
        ipa: Option<&Ipa>,
        candidate: &Candidate,
        verdict: &Verdict,
        verification: &Verification,
        provisioning_updates: bool,
    ) -> PublishReceipt {
        let mut unknown = Vec::new();
        if ipa.is_none() {
            unknown.extend(["sha256", "size", "artwork"].map(String::from));
        }
        // The server already has these bytes: the real run finds their upload published and
        // sends no artwork.
        let existing = ipa.and_then(|ipa| {
            let existing = verdict.inner.existing_artifact.as_ref();
            existing.filter(|existing| existing.sha256 == ipa.sha256).map(|e| e.id.clone())
        });
        let artwork = match ipa {
            Some(ipa) if existing.is_none() => self.artwork(ipa, verdict),
            _ => None,
        };
        if candidate.version.is_empty() {
            unknown.push("version".into());
        }
        PublishReceipt {
            status: ReceiptStatus::DryRun,
            server: session.origin().to_string(),
            source: kind,
            ipa: ipa.map(|ipa| ipa.path.clone()),
            app: PublishedApp {
                id: verdict.inner.app_id.clone(),
                name: ipa.map(|ipa| ipa.app.name.clone()),
                team_id: Some(candidate.team.clone()),
                bundle_id: Some(candidate.bundle_id.clone()),
            },
            release: PublishedRelease {
                version: (!candidate.version.is_empty()).then(|| candidate.version.clone()),
                build: Some(candidate.build.clone()),
                notes: self.notes.clone(),
            },
            build_number: source,
            newest_published: verdict.newest(),
            artifact: ipa.map(|ipa| PublishedArtifact {
                id: existing,
                sha256: ipa.sha256.clone(),
                size: ipa.size,
            }),
            artwork: artwork.as_ref().map(published_artwork),
            outcome: None,
            current: CurrentBuild {
                expected: self.expected_current(),
                selected: None,
                artifact_id: None,
            },
            notifications: None,
            apple_verification: apple_verification(verification),
            provisioning_updates,
            compatibility_changes: verdict.changes(),
            groups: self.groups.clone(),
            presence_schemes: self.presence_schemes.take(),
            unknown,
        }
    }

    /// A dry run that cannot read the app's identity because `prepare` has not generated the
    /// project yet.
    fn unknown_app_dry_run(
        &mut self,
        session: &Session,
        project: &Project,
        inputs: &XcodeInputs,
        source: BuildNumberSource,
    ) -> Result<PublishReceipt, Error> {
        if !self.dry_run {
            return Err(Error::new(
                ErrorKind::BuildFailed,
                format!(
                    "xcodebuild names no app target with a bundle identifier in scheme {}",
                    project.scheme
                ),
            )
            .recover(Recovery::RunAgain));
        }
        let mut unknown: Vec<String> =
            ["app", "version", "sha256", "size", "artwork"].map(String::from).to_vec();
        if inputs.build_number.is_none() {
            unknown.push("build".into());
        }
        Ok(PublishReceipt {
            status: ReceiptStatus::DryRun,
            server: session.origin().to_string(),
            source: PublishSourceKind::Xcode,
            ipa: None,
            app: PublishedApp {
                id: None,
                name: None,
                team_id: Some(project.team.clone()),
                bundle_id: None,
            },
            release: PublishedRelease {
                version: None,
                build: inputs.build_number.map(|build| build.to_string()),
                notes: self.notes.clone(),
            },
            build_number: source,
            newest_published: None,
            artifact: None,
            artwork: None,
            outcome: None,
            current: CurrentBuild { expected: None, selected: None, artifact_id: None },
            notifications: None,
            apple_verification: apple_verification(&Verification::NotRun(
                "nothing is built in a dry run".into(),
            )),
            provisioning_updates: inputs.allow_provisioning_updates,
            compatibility_changes: Vec::new(),
            groups: self.groups.clone(),
            presence_schemes: self.presence_schemes.take(),
            unknown,
        })
    }

    /// The app's icon as artwork that fits the server's limit; a warning instead when no size of
    /// it fits.
    fn artwork(&mut self, ipa: &Ipa, verdict: &Verdict) -> Option<Artwork> {
        let icon = ipa.app.icon.as_ref()?;
        let limit = u64::try_from(verdict.inner.limits.max_artwork_size).unwrap_or(0);
        match icon.artwork(limit) {
            Ok(artwork) => Some(artwork),
            Err(smallest) => {
                let used = if self.dry_run { "would not be" } else { "was not" };
                self.warnings.push(format!(
                    "the app icon {used} used as artwork: even at {}×{} pixels it is {} bytes, \
                     and the server accepts at most {limit}",
                    smallest.width,
                    smallest.height,
                    smallest.png.len()
                ));
                None
            }
        }
    }
}

fn published_artwork(artwork: &Artwork) -> PublishedArtwork {
    PublishedArtwork {
        width: artwork.width,
        height: artwork.height,
        size: artwork.png.len() as u64,
    }
}

fn tool_environment(settings: &Settings) -> BTreeMap<OsString, OsString> {
    let mut environment = settings.child_env.clone();
    environment.remove(OsStr::new(presence::VARIABLE));
    environment
}

/// Runs `prepare` with the tool environment, plus `PKG_PRESENCE_SCHEMES` holding the chosen
/// schemes when there are any.
fn run_prepare(
    tool_environment: &BTreeMap<OsString, OsString>,
    project: &Project,
    prepare: &[String],
    presence_schemes: Option<&PresenceSchemes>,
    progress: &mut dyn FnMut(Progress<'_>),
) -> Result<(), Error> {
    let environment = presence_schemes.map(|schemes| {
        let mut environment = tool_environment.clone();
        environment.insert(presence::VARIABLE.into(), schemes.included.join(",").into());
        environment
    });
    let tools = Tools::new(environment.as_ref().unwrap_or(tool_environment));
    let (program, arguments) =
        prepare.split_first().ok_or_else(|| Error::invalid_argument("prepare names no program"))?;
    let path = Path::new(program);
    let executable = if path.components().count() > 1 {
        project.directory.join(path)
    } else {
        tools.find(program).ok_or_else(|| {
            Error::new(
                ErrorKind::BuildFailed,
                format!("{program}, which `prepare` runs, is not on PATH"),
            )
            .with_details(ErrorDetails { command: Some(program.clone()), ..Default::default() })
        })?
    };
    let arguments: Vec<std::ffi::OsString> = arguments.iter().map(Into::into).collect();
    tools.check(&executable, &arguments, &project.directory, progress)
}

fn apple_verification(verification: &Verification) -> AppleVerification {
    match verification {
        Verification::Verified => AppleVerification { ran: true, reason: None },
        Verification::NotRun(reason) => {
            AppleVerification { ran: false, reason: Some(reason.clone()) }
        }
    }
}

fn unwritable(path: &Path, error: &std::io::Error) -> Error {
    Error::precondition(format!("cannot prepare {}: {error}", path.display()))
        .with_details(ErrorDetails { path: Some(path.to_path_buf()), ..Default::default() })
}

impl Verdict {
    fn newest(&self) -> Option<ReleaseNumbers> {
        self.inner.newest_release.as_ref().map(|newest| ReleaseNumbers {
            version: newest.version.clone(),
            build: newest.build.clone(),
        })
    }

    fn newest_build(&self) -> Option<Number> {
        self.inner.newest_release.as_ref().and_then(|newest| Number::parse(&newest.build))
    }
}
