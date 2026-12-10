//! `server_resign` and `server_resign_watch`: re-signing current builds on a Mac with fresh
//! provisioning profiles, so they install on the enabled devices they miss.

mod app;
mod archive;
mod bundles;
mod profiles;
mod receipt;
mod signing;
mod watch;
mod webhook;

use std::fs::File;
use std::path::Path;

pub use receipt::{
    MissingDevice, ResignApp, ResignArtifact, ResignReceipt, ResignRequest, ResignTrigger,
    ResignedApp, SigningIdentity,
};
pub use watch::{MIN_POLL, WatchRequest, parse_interval};

use self::app::Job;
use self::archive::unwritable;
use self::signing::Signing;
use crate::server::api::AppProvisioning;
use crate::server::catalog::find_app;
use crate::server::publish::xcode::Tools;
use crate::server::session::Session;
use crate::{Client, Error, ErrorKind, Outcome, Progress, ReceiptStatus, Settings};

impl Client {
    /// Re-signs, on macOS, the current build of every app the server lists as missing an enabled
    /// device, or of the one app the request names, and has the server replace each build in
    /// place. A dry run downloads and unpacks each build and reads its signing identity, and
    /// generates no profile, signs nothing, and uploads nothing.
    ///
    /// # Errors
    ///
    /// `PreconditionFailed` off macOS, without `codesign` or `security`, without a Keychain
    /// identity for a build's certificate, or for a server without App Store Connect
    /// credentials; `NotFound` for an app the server does not have or one without a current
    /// build; `Conflict` when a build changed on the server while pkg worked; `BuildFailed` when a
    /// tool fails; otherwise as [`Client::server_apps`]. When an app fails after others were
    /// re-signed, `ErrorDetails::completed` lists their bundle identifiers.
    pub fn server_resign(
        &mut self,
        request: ResignRequest,
        progress: &mut dyn FnMut(Progress<'_>),
    ) -> Result<Outcome<ResignReceipt>, Error> {
        run(&self.settings, &request, ResignTrigger::Command, progress)
    }
}

/// One run: every pending app, or the one the request names, one at a time under the lock.
fn run(
    settings: &Settings,
    request: &ResignRequest,
    trigger: ResignTrigger,
    progress: &mut dyn FnMut(Progress<'_>),
) -> Result<Outcome<ResignReceipt>, Error> {
    let signing = signing(settings)?;
    let _lock = lock(&settings.cache_dir)?;
    let session = Session::open(settings, request.server.as_deref())?;
    let apps = match &request.app {
        Some(app) => vec![provisioning_of(&session, app)?],
        None => {
            session.api().list_pending_reprovisions().map_err(|error| session.error(error))?.items
        }
    };
    let job = Job {
        session: &session,
        signing: &signing,
        identity: request.identity.as_deref(),
        dry_run: request.mode.is_dry_run(),
        work: settings.cache_dir.join("server/resign"),
    };
    let mut warnings = Vec::new();
    let mut done = Vec::new();
    for provisioning in apps {
        match job.resign(provisioning, &mut warnings, progress) {
            Ok(app) => done.push(app),
            Err(mut error) => {
                if !done.is_empty() {
                    let finished = done.iter().map(|app: &ResignedApp| app.app.bundle_id.clone());
                    error.details.completed = Some(finished.collect());
                }
                for warning in &warnings {
                    progress(Progress::Warning(warning));
                }
                return Err(error);
            }
        }
    }
    let receipt = ResignReceipt {
        status: if job.dry_run { ReceiptStatus::DryRun } else { ReceiptStatus::Completed },
        server: session.origin().to_string(),
        trigger,
        identity: request.identity.clone(),
        apps: done,
    };
    Ok(Outcome::with_warnings(receipt, warnings, progress))
}

/// Apple's signing tools, on a Mac.
fn signing(settings: &Settings) -> Result<Signing<'_>, Error> {
    if !cfg!(target_os = "macos") {
        return Err(Error::precondition(
            "re-signing needs macOS, its codesign and security tools, and the signing identity \
             in the Keychain",
        ));
    }
    Signing::find(Tools::new(&settings.child_env))
}

/// An exclusive lock on `resign.lock` in the cache, waiting for any other run to finish first.
fn lock(cache_dir: &Path) -> Result<File, Error> {
    let directory = cache_dir.join("server");
    std::fs::create_dir_all(&directory).map_err(|error| unwritable(&directory, &error))?;
    let path = directory.join("resign.lock");
    let file = File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(&path)
        .map_err(|error| unwritable(&path, &error))?;
    file.lock().map_err(|error| unwritable(&path, &error))?;
    Ok(file)
}

/// The app `name` means and its current build, missing devices or not.
fn provisioning_of(session: &Session, name: &str) -> Result<AppProvisioning, Error> {
    let app = find_app(session, name)?;
    session.api().get_app_provisioning(&app.id).map_err(|error| {
        let error = session.error(error);
        if error.kind == ErrorKind::NotFound {
            Error { message: format!("{} has no current build to re-sign", app.name), ..error }
        } else {
            error
        }
    })
}
