//! Fresh provisioning profiles for re-signing a build: one per bundle, each checked to allow the
//! identity that is about to sign with it.

use base64::Engine;
use base64::engine::general_purpose::STANDARD;

use super::app::changed_while_working;
use super::bundles::{Bundle, Bundles};
use super::receipt::SigningIdentity;
use super::signing::sha1;
use crate::server::api::{ProvisioningProfileRequest, ProvisioningProfiles};
use crate::server::http::ApiError;
use crate::server::ipa::profile_certificates;
use crate::server::session::Session;
use crate::{Error, ErrorDetails, ErrorKind, Recovery};

/// A profile the server generated, as written into a bundle.
pub(super) struct Profile {
    /// Its name in the developer account, such as `pkg-managed development com.example.boxie`.
    pub name: String,
    pub bytes: Vec<u8>,
}

/// Asks the server for a profile for the app and each extension, and checks that each one allows
/// `identity`'s certificate, so nothing is signed with an identity no profile accepts.
pub(super) fn fresh<'b>(
    session: &Session,
    artifact_id: &str,
    bundles: &'b Bundles,
    identity: &SigningIdentity,
) -> Result<Vec<(&'b Bundle, Profile)>, Error> {
    let request = ProvisioningProfileRequest { bundle_ids: bundles.bundle_ids() };
    let answer = session
        .api()
        .create_provisioning_profiles(artifact_id, &request)
        .map_err(|error| provisioning_error(session, error))?;
    let mut profiles = Vec::new();
    for bundle in std::iter::once(&bundles.app).chain(&bundles.extensions) {
        let profile = decoded(session, bundle, &answer)?;
        allows(&profile, bundle, identity)?;
        profiles.push((bundle, profile));
    }
    Ok(profiles)
}

fn decoded(
    session: &Session,
    bundle: &Bundle,
    answer: &ProvisioningProfiles,
) -> Result<Profile, Error> {
    let malformed = |problem: String| {
        Error::unavailable(format!("{} answered, but {problem}", session.origin())).with_details(
            ErrorDetails { server: Some(session.origin().to_string()), ..Default::default() },
        )
    };
    let profile = answer
        .profiles
        .iter()
        .find(|profile| profile.bundle_id == bundle.bundle_id)
        .ok_or_else(|| malformed(format!("it sent no profile for {}", bundle.bundle_id)))?;
    let bytes = STANDARD.decode(&profile.content).map_err(|error| {
        malformed(format!("the profile for {} is not base64: {error}", bundle.bundle_id))
    })?;
    Ok(Profile { name: profile.name.clone(), bytes })
}

/// Whether `profile` lists `identity`'s certificate among those it lets sign.
fn allows(profile: &Profile, bundle: &Bundle, identity: &SigningIdentity) -> Result<(), Error> {
    let certificates = profile_certificates(&profile.bytes).ok_or_else(|| {
        Error::unavailable(format!(
            "the profile {} for {} lists no certificates pkg can read",
            profile.name, bundle.bundle_id
        ))
    })?;
    if certificates.iter().any(|certificate| sha1(certificate).eq_ignore_ascii_case(&identity.id)) {
        return Ok(());
    }
    Err(Error::precondition(format!(
        "the profile {} for {} does not allow signing with {} ({}); sign with an identity whose \
         certificate it lists",
        profile.name, bundle.bundle_id, identity.name, identity.id
    ))
    .with_details(ErrorDetails {
        value: Some(identity.id.clone()),
        reason: Some("profile.certificate-not-allowed".into()),
        ..Default::default()
    })
    .recover(Recovery::SigningIdentity))
}

/// A refusal to generate profiles. Those that need the operator to fix the server or the Apple
/// developer account, such as missing App Store Connect credentials, are preconditions.
fn provisioning_error(session: &Session, error: ApiError) -> Error {
    let operator_must_fix = error
        .problem()
        .is_some_and(|problem| problem.code.starts_with("provisioning.") && problem.status != 503);
    let error = session.error(error);
    if operator_must_fix {
        Error { kind: ErrorKind::PreconditionFailed, ..error }
    } else {
        changed_while_working(error)
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use plist::{Dictionary, Value};

    use super::*;
    use crate::server::ipa::fixture::cms;

    fn profile(certificates: &[&[u8]]) -> Profile {
        let mut plist = Dictionary::new();
        let listed = certificates.iter().map(|der| Value::Data(der.to_vec())).collect();
        plist.insert("DeveloperCertificates".into(), Value::Array(listed));
        let mut xml = Vec::new();
        Value::Dictionary(plist).to_writer_xml(&mut xml).unwrap();
        Profile { name: "pkg-managed development com.example.boxie".into(), bytes: cms(&xml) }
    }

    #[test]
    fn only_an_identity_whose_certificate_the_profile_lists_may_sign() {
        let bundle =
            Bundle { path: PathBuf::from("Boxie.app"), bundle_id: "com.example.boxie".into() };
        let identity = |certificate: &[u8]| SigningIdentity {
            id: sha1(certificate).to_uppercase(),
            name: "Apple Development: Mark Example (ABCDE12345)".into(),
        };
        let listed = profile(&[b"other certificate", b"mark's certificate"]);
        assert!(allows(&listed, &bundle, &identity(b"mark's certificate")).is_ok());
        let error = allows(&listed, &bundle, &identity(b"sam's certificate")).unwrap_err();
        assert_eq!(error.kind, ErrorKind::PreconditionFailed);
        assert!(error.message.contains("pkg-managed development com.example.boxie"), "{error}");
        assert!(error.message.contains("Apple Development: Mark Example"), "{error}");
        let unreadable = Profile { name: "broken".into(), bytes: b"not a profile".to_vec() };
        assert_eq!(
            allows(&unreadable, &bundle, &identity(b"x")).unwrap_err().kind,
            ErrorKind::Unavailable
        );
    }
}
