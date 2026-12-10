//! Re-signing one app's current build: download and check it, unpack it, sign it again with fresh
//! profiles, upload it, and have the server replace the build in place.

use std::fs::File;
use std::io::{self, BufReader, BufWriter, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

use sha2::{Digest, Sha256};

use super::archive::{self, unwritable, write_regular};
use super::bundles::{self, Bundle, Bundles};
use super::profiles;
use super::receipt::{MissingDevice, ResignApp, ResignArtifact, ResignedApp, SigningIdentity};
use super::signing::Signing;
use crate::server::api::{
    AppProvisioning, ProvisioningArtifact, ReprovisionReceipt, ReprovisionRequest,
};
use crate::server::ipa::{digest, hex};
use crate::server::publish::upload::{self, Payload};
use crate::server::session::Session;
use crate::{Error, ErrorDetails, ErrorKind, Progress, Recovery, ServerStep};

/// How long the IPA download may go without receiving anything before it fails.
const DOWNLOAD_IDLE: Duration = Duration::from_secs(60);

/// What every app of one run shares.
pub(super) struct Job<'a> {
    pub session: &'a Session,
    pub signing: &'a Signing<'a>,
    /// The identity the request named; `None` picks each build's own.
    pub identity: Option<&'a str>,
    pub dry_run: bool,
    /// Where each app gets a working directory of its own.
    pub work: PathBuf,
}

impl Job<'_> {
    /// Re-signs one app, or reports what it would do in a dry run, in a fresh working directory
    /// that is removed afterwards.
    pub(super) fn resign(
        &self,
        provisioning: AppProvisioning,
        warnings: &mut Vec<String>,
        progress: &mut dyn FnMut(Progress<'_>),
    ) -> Result<ResignedApp, Error> {
        let work = self.work.join(work_name(&provisioning.artifact.id));
        fresh(&work)?;
        let result = self.resign_in(provisioning, &work, progress);
        if let Err(error) = std::fs::remove_dir_all(&work) {
            warnings.push(format!("cannot remove {}: {error}", work.display()));
        }
        result
    }

    fn resign_in(
        &self,
        provisioning: AppProvisioning,
        work: &Path,
        progress: &mut dyn FnMut(Progress<'_>),
    ) -> Result<ResignedApp, Error> {
        let AppProvisioning { app, artifact, missing_devices } = provisioning;
        progress(Progress::Server(ServerStep::Download {
            app: &app.name,
            version: &artifact.version,
            build: &artifact.build,
        }));
        let downloaded = work.join("current.ipa");
        self.download(&artifact, &downloaded)?;
        let unpacked = work.join("unpacked");
        archive::unpack(&downloaded, &unpacked)?;
        let bundles = bundles::find(&unpacked)?;
        let identity = match self.identity {
            Some(requested) => self.signing.named(requested, work)?,
            None => self.signing.identity_of(&bundles.app.path, work)?,
        };
        let mut resigned = ResignedApp {
            app: ResignApp { id: app.id, name: app.name, bundle_id: app.bundle_id },
            artifact: ResignArtifact {
                id: artifact.id.clone(),
                version: artifact.version.clone(),
                build: artifact.build.clone(),
            },
            outcome: "would-reprovision".into(),
            identity,
            extensions: bundles.extensions.iter().map(|bundle| bundle.bundle_id.clone()).collect(),
            missing_devices: missing_devices.into_iter().map(MissingDevice::from).collect(),
            devices_added: None,
            sha256: None,
            members_emailed: None,
        };
        if self.dry_run {
            return Ok(resigned);
        }
        self.sign(&bundles, &resigned.identity, &artifact, work, progress)?;
        let receipt = self.replace(&artifact, &unpacked, work, progress)?;
        resigned.outcome = receipt.outcome;
        resigned.devices_added = Some(receipt.devices.added);
        resigned.sha256 = Some(receipt.artifact.sha256);
        resigned.members_emailed = Some(receipt.members_emailed);
        Ok(resigned)
    }

    /// Downloads the build's IPA to `path`, checking its size and digest on the way.
    fn download(&self, artifact: &ProvisioningArtifact, path: &Path) -> Result<(), Error> {
        let file = File::create(path).map_err(|error| unwritable(path, &error))?;
        let mut sink = Digesting { inner: BufWriter::new(file), hasher: Sha256::new(), size: 0 };
        let route = format!("/api/artifacts/{}/ipa", crate::server::http::segment(&artifact.id));
        let downloaded = self.session.http.download(&route, &mut sink, DOWNLOAD_IDLE);
        downloaded.map_err(|error| self.session.error(error))?;
        sink.inner.flush().map_err(|error| unwritable(path, &error))?;
        let sha256 = hex(&sink.hasher.finalize());
        if sha256 == artifact.sha256 && sink.size == artifact.size {
            return Ok(());
        }
        Err(Error::new(
            ErrorKind::Conflict,
            format!(
                "{} sent an IPA for build {} that is not the one it lists (SHA-256 {sha256}); the \
                 build may have changed",
                self.session.origin(),
                artifact.id
            ),
        )
        .with_details(ErrorDetails {
            server: Some(self.session.origin().to_string()),
            reason: Some("ipa.digest-mismatch".into()),
            ..Default::default()
        })
        .recover(Recovery::RunAgain))
    }

    /// Writes fresh profiles into every bundle and signs each extension, then the app, keeping the
    /// entitlements each one was signed with.
    fn sign(
        &self,
        bundles: &Bundles,
        identity: &SigningIdentity,
        artifact: &ProvisioningArtifact,
        work: &Path,
        progress: &mut dyn FnMut(Progress<'_>),
    ) -> Result<(), Error> {
        let order: Vec<&Bundle> =
            bundles.extensions.iter().chain(std::iter::once(&bundles.app)).collect();
        let mut entitlements = Vec::new();
        for (index, bundle) in order.iter().enumerate() {
            let path = work.join(format!("entitlements-{index}.plist"));
            let signed = self.signing.entitlements(&bundle.path, work)?;
            if let Some(xml) = signed {
                std::fs::write(&path, xml).map_err(|error| unwritable(&path, &error))?;
            }
            entitlements.push(path.exists().then_some(path));
        }
        progress(Progress::Server(ServerStep::Profiles));
        let profiles = profiles::fresh(self.session, &artifact.id, bundles, identity)?;
        for (bundle, profile) in profiles {
            write_regular(&bundle.path.join("embedded.mobileprovision"), &profile.bytes)?;
        }
        for (bundle, entitlements) in order.iter().zip(&entitlements) {
            progress(Progress::Server(ServerStep::Sign { bundle: &bundle.file_name() }));
            let entitlements = entitlements.as_deref();
            self.signing.sign(&identity.id, &bundle.path, entitlements, work, progress)?;
        }
        progress(Progress::Server(ServerStep::Verify));
        self.signing.verify(&bundles.app.path, work, progress)
    }

    /// Packs the signed app, uploads it, and asks the server to replace the build with it.
    fn replace(
        &self,
        artifact: &ProvisioningArtifact,
        unpacked: &Path,
        work: &Path,
        progress: &mut dyn FnMut(Progress<'_>),
    ) -> Result<ReprovisionReceipt, Error> {
        let ipa = work.join("resigned.ipa");
        archive::pack(unpacked, &ipa)?;
        let file = File::open(&ipa).map_err(|error| unwritable(&ipa, &error))?;
        let (size, sha256) =
            digest(&mut BufReader::new(file)).map_err(|error| unwritable(&ipa, &error))?;
        let staged =
            upload::send(self.session, &Payload { path: &ipa, size, sha256: &sha256 }, progress)?;
        progress(Progress::Server(ServerStep::Reprovision));
        let request = ReprovisionRequest { artifact_id: artifact.id.clone() };
        let api = self.session.api();
        upload::retrying(self.session, 0, progress, |_| {
            api.reprovision_artifact(&staged.id, &request)
        })
        .map_err(changed_while_working)
    }
}

/// An empty directory at `path`, whatever was there before.
fn fresh(path: &Path) -> Result<(), Error> {
    if path.exists() {
        std::fs::remove_dir_all(path).map_err(|error| unwritable(path, &error))?;
    }
    std::fs::create_dir_all(path).map_err(|error| unwritable(path, &error))
}

/// The working directory's name for an artifact: a digest of the server's ID, which is opaque
/// and so may hold anything, `/` and `..` included.
fn work_name(artifact_id: &str) -> String {
    hex(&Sha256::digest(artifact_id.as_bytes()))
}

/// A conflict means the app's current build changed on the server while pkg worked.
pub(super) fn changed_while_working(error: Error) -> Error {
    if error.kind == ErrorKind::Conflict { error.recover(Recovery::RunAgain) } else { error }
}

/// A writer that hashes and counts what passes through it.
struct Digesting<W> {
    inner: W,
    hasher: Sha256,
    size: u64,
}

impl<W: Write> Write for Digesting<W> {
    fn write(&mut self, buffer: &[u8]) -> io::Result<usize> {
        let written = self.inner.write(buffer)?;
        self.hasher.update(&buffer[..written]);
        self.size += written as u64;
        Ok(written)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.inner.flush()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_artifact_id_names_one_directory_inside_the_work_directory() {
        let work = Path::new("/cache/pkg/server/resign");
        for id in ["artifact-1", "..", "../..", "/etc", "a/../../b", ""] {
            let directory = work.join(work_name(id));
            assert_eq!(directory.parent(), Some(work), "{id}");
            assert_eq!(work_name(id).len(), 64, "{id}");
        }
        assert_ne!(work_name("a"), work_name("b"));
    }
}
