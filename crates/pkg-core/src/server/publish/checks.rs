//! What the server's preflight says about a release, and the refusals pkg makes before uploading.

use std::path::Path;

use crate::server::api::{PreflightRequest, PreflightVerdict};
use crate::server::catalog::{Compatibility, CompatibilityChange};
use crate::server::ipa::Ipa;
use crate::server::session::Session;
use crate::{Error, ErrorDetails, ErrorKind, Recovery, Refusal};

use super::request::BuildNumberSource;

/// What pkg knows about a release before asking the server.
#[derive(Clone, Debug)]
pub(super) struct Candidate {
    pub team: String,
    pub bundle_id: String,
    pub version: String,
    pub build: String,
    pub sha256: Option<String>,
    pub compatibility: Option<Compatibility>,
}

impl Candidate {
    pub(super) fn of(ipa: &Ipa) -> Candidate {
        Candidate {
            team: ipa.app.team.clone(),
            bundle_id: ipa.app.bundle_id.clone(),
            version: ipa.app.version.to_string(),
            build: ipa.app.build.to_string(),
            sha256: Some(ipa.sha256.clone()),
            compatibility: Some(ipa.app.compatibility.clone()),
        }
    }

    fn release(&self) -> String {
        format!("{} {} ({})", self.bundle_id, self.version, self.build)
    }
}

/// The server's read-only verdict on a candidate.
pub(super) struct Verdict {
    pub inner: PreflightVerdict,
    pub candidate: Candidate,
}

impl Verdict {
    pub(super) fn changes(&self) -> Vec<CompatibilityChange> {
        self.inner.compatibility_changes.iter().cloned().map(CompatibilityChange::from).collect()
    }

    fn newest_text(&self) -> Option<String> {
        self.inner
            .newest_release
            .as_ref()
            .map(|newest| format!("{} ({})", newest.version, newest.build))
    }
}

pub(super) fn preflight(session: &Session, candidate: &Candidate) -> Result<Verdict, Error> {
    let request = PreflightRequest {
        team_id: candidate.team.clone(),
        bundle_id: candidate.bundle_id.clone(),
        version: candidate.version.clone(),
        build: candidate.build.clone(),
        sha256: candidate.sha256.clone(),
        compatibility: candidate.compatibility.clone().map(Into::into),
    };
    let inner =
        session.api().preflight_publication(&request).map_err(|error| session.error(error))?;
    Ok(Verdict { inner, candidate: candidate.clone() })
}

/// Every reason the server would refuse the release, as the error pkg reports before uploading
/// anything: the most important refusal's, carrying them all in `refusals`, with the recovery of
/// each.
pub(super) fn refusals(
    verdict: &Verdict,
    session: &Session,
    source: BuildNumberSource,
    allow_compatibility_changes: bool,
    notes: &str,
    ipa: Option<&Path>,
) -> Result<(), Error> {
    let candidate = &verdict.candidate;
    let details = |reason: &str| ErrorDetails {
        server: Some(session.origin().to_string()),
        reason: Some(reason.to_string()),
        version: Some(candidate.version.clone()),
        build: Some(candidate.build.clone()),
        newest: verdict.newest_text(),
        path: ipa.map(Path::to_path_buf),
        ..Default::default()
    };
    let mut found = Vec::new();
    let reused_bytes = verdict.inner.existing_artifact.as_ref().is_some_and(|existing| {
        candidate.sha256.as_ref().is_some_and(|sha256| *sha256 != existing.sha256)
    });
    let reused_code = verdict
        .inner
        .problems
        .iter()
        .find(|problem| problem.code.ends_with("version-build-reused"));
    if reused_bytes || reused_code.is_some() {
        let code =
            reused_code.map_or("release.version-build-reused", |problem| problem.code.as_str());
        found.push(
            Error::new(
                ErrorKind::Conflict,
                format!(
                    "{} is already published with other bytes; a version and build belong to one IPA for good",
                    candidate.release()
                ),
            )
            .with_details(details(code))
            .recover(newer(source, verdict)),
        );
    }
    for problem in &verdict.inner.problems {
        let code = problem.code.as_str();
        if code.ends_with("version-build-reused") || code.ends_with("compatibility-change") {
            continue;
        }
        found.push(if code.ends_with("not-newer") {
            let newest = verdict.newest_text().unwrap_or_default();
            Error::precondition(format!(
                "{} is not newer than {newest}, the newest release the server has published",
                candidate.release()
            ))
            .with_details(details(code))
            .recover(newer(source, verdict))
        } else if code.ends_with("app-not-allowed") || code.ends_with("app-not-in-scope") {
            Error::new(
                ErrorKind::PermissionDenied,
                format!("{}: {}", session.origin(), problem.detail),
            )
            .with_details(details(code))
        } else {
            Error::precondition(format!("{}: {}", session.origin(), problem.detail))
                .with_details(details(code))
        });
    }
    let changes = verdict.changes();
    let kinds: Vec<String> = changes.iter().map(|change| change.kind.clone()).collect();
    if !changes.is_empty() && !allow_compatibility_changes {
        found.push(
            Error::precondition(format!(
                "{} changes entitlements an installed copy depends on ({}) since the current build",
                candidate.release(),
                kinds.join(", ")
            ))
            .with_details(ErrorDetails {
                changes: Some(kinds),
                ..details("release.compatibility-change")
            })
            .recover(Recovery::AllowCompatibilityChanges),
        );
    } else if !changes.is_empty() && notes.trim().is_empty() {
        found.push(
            Error::invalid_argument(
                "a release that changes compatibility entitlements needs notes that explain the change",
            )
            .with_details(ErrorDetails {
                argument: Some("notes".into()),
                changes: Some(kinds),
                ..details("release.compatibility-notes-required")
            }),
        );
    }
    combine(found).map_or(Ok(()), Err)
}

/// The first refusal, listing every refusal and offering every recovery.
fn combine(found: Vec<Error>) -> Option<Error> {
    let refusals: Vec<Refusal> = found
        .iter()
        .map(|error| Refusal {
            reason: error.details.reason.clone().unwrap_or_default(),
            message: error.message.clone(),
        })
        .collect();
    let mut found = found.into_iter();
    let mut first = found.next()?;
    for other in found {
        first.details.changes = first.details.changes.take().or(other.details.changes);
        for recovery in other.recovery {
            if !first.recovery.contains(&recovery) {
                first.recovery.push(recovery);
            }
        }
    }
    first.details.refusals = Some(refusals);
    Some(first)
}

fn newer(source: BuildNumberSource, verdict: &Verdict) -> Recovery {
    let newest = verdict.newest_text().unwrap_or_default();
    match source {
        BuildNumberSource::Explicit => Recovery::NewerBuildNumber(newest),
        BuildNumberSource::Ipa | BuildNumberSource::Automatic => Recovery::NewerRelease(newest),
    }
}

/// Refuses an IPA whose app uses iCloud containers without saying which environment.
pub(super) fn icloud_environment_present(ipa: &Ipa) -> Result<(), Error> {
    if ipa.app.uses_icloud() && ipa.app.compatibility.icloud_environment.is_none() {
        return Err(Error::precondition(format!(
            "{} uses iCloud, but its entitlements name no iCloud environment",
            ipa.path.display()
        ))
        .with_details(ErrorDetails {
            path: Some(ipa.path.clone()),
            reason: Some("icloud-environment-missing".into()),
            ..Default::default()
        }));
    }
    Ok(())
}

pub(super) fn missing_icloud_environment() -> Error {
    Error::precondition(
        "the app uses iCloud, so pkg needs its iCloud environment, Development or Production; pkg never picks one",
    )
    .with_details(ErrorDetails { reason: Some("icloud-environment-missing".into()), ..Default::default() })
    .recover(Recovery::SetICloudEnvironment)
}

/// A refused compare-and-set, with the new current build and the IPA to publish against it.
pub(super) fn explain_conflict(error: Error, session: &Session, ipa: &Ipa) -> Error {
    let current_changed = error.kind == ErrorKind::Conflict
        && error.details.reason.as_deref().is_some_and(|reason| reason.contains("current"));
    if !current_changed {
        return error;
    }
    let current = preflight(session, &Candidate::of(ipa))
        .ok()
        .map(|verdict| verdict.inner.current_artifact_id);
    Error::new(
        ErrorKind::Conflict,
        format!(
            "the current build of {} changed while publishing; nothing was published and the upload stays staged",
            ipa.app.bundle_id
        ),
    )
    .with_details(ErrorDetails {
        server: Some(session.origin().to_string()),
        reason: error.details.reason.clone(),
        current_artifact: current.clone(),
        path: Some(ipa.path.clone()),
        ..Default::default()
    })
    .recover(Recovery::PublishIpa { ipa: ipa.path.clone(), expect_current: current.flatten() })
}
