use std::net::SocketAddr;
use std::time::Duration;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OutputStream {
    Stdout,
    Stderr,
}

/// Borrowed for the callback only; retain an owned copy if the host needs a log.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Progress<'a> {
    /// Text mise wrote, in mise's own wording, which any mise release can change.
    Output {
        stream: OutputStream,
        text: &'a str,
    },
    Warning(&'a str),
    /// A stretch of the operation's own work begins. It lasts until the next step begins or the
    /// method returns, so every event delivered in between belongs to it.
    Step(Step<'a>),
    /// The items mise is about to install or uninstall in the current step, delivered right
    /// after the step begins.
    Plan(&'a [PlannedItem]),
    /// A stretch of a server operation's work begins; see [`ServerStep`].
    Server(ServerStep<'a>),
}

/// What `server_login`, `server_publish`, and the re-signing operations are doing, for a person
/// watching. Each step lasts until the next one or until the method returns.
///
/// - `server_login`: `SignIn`, once the browser is asked to open the server's sign-in page.
/// - `server_publish`: `Prepare` (only with a configured preparation command), `Archive`,
///   `Export`, `Verify`, `Preflight`, then for an upload `Upload` per part sent (with `Retry`
///   before a part is sent again), `Artwork` when the app has an icon, and `Publish`. A dry run
///   reports only `Preflight`; an IPA the server already has reports no upload steps.
/// - `server_resign`: for each app, `Download`, then, unless it is a dry run, `Profiles`, `Sign`
///   per bundle (extensions first), `Verify`, `Upload` per part sent (with `Retry`), and
///   `Reprovision`.
/// - `server_resign_watch`: `Watch` once it listens or polls, then each run's steps.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ServerStep<'a> {
    /// Waiting for the person to sign in at `url`, which holds no credential, in a browser.
    SignIn { url: &'a str },
    /// Running the project's preparation command.
    Prepare,
    /// Archiving the scheme with Xcode at this build number.
    Archive { scheme: &'a str, build: &'a str },
    /// Exporting the signed IPA.
    Export,
    /// Checking the IPA, and Apple's signature where the tools exist.
    Verify,
    /// Asking the server whether it would accept the release.
    Preflight,
    /// Sending one part of the IPA, counting from 1.
    Upload { part: u64, parts: u64 },
    /// Sending a part again after a failure.
    Retry { part: u64, attempt: u32, problem: &'a str },
    /// Sending the app's icon as its catalog artwork.
    Artwork,
    /// Asking the server to publish the upload.
    Publish,
    /// Downloading an app's current build to re-sign it.
    Download { app: &'a str, version: &'a str, build: &'a str },
    /// Asking the server for fresh provisioning profiles.
    Profiles,
    /// Signing one bundle, named by its file name, such as `BoxieWidget.appex`.
    Sign { bundle: &'a str },
    /// Asking the server to replace the build in place with the re-signed upload.
    Reprovision,
    /// Waiting for webhook deliveries on `address`, checking the server every `poll`, or both.
    Watch { address: Option<SocketAddr>, poll: Option<Duration> },
}

/// A stretch of an operation's own work, reported as [`Progress::Step`] by `install`, `update`,
/// `sync`, `remove`, and `prune`, and by no other operation. Their steps, in order:
///
/// - `install`: `ReadInstalled`; for each package that needs work, `PlanInstall` and `Install`;
///   `ReadResult`.
/// - `update`: `UpdateMise`, `ReadInstalled`, `UpdatePackages`, `UpdateTools`, `ReadResult`.
/// - `sync`: `ReadInstalled`, `InstallMissingPackages`, `InstallMissingTools`, `ReadResult`.
/// - `remove`: `CheckPrune`, `Undeclare`, then for each Homebrew manager of the packages named,
///   `PlanPrune` and `Uninstall`.
/// - `prune`: for each Homebrew manager, `PlanPrune` and `Uninstall`.
///
/// A step whose work is not needed is not reported: `install` reports no step for a package that
/// is installed already, and `PlanInstall` only for a bootstrap package when
/// [`InstallRequest::report_plans`](crate::InstallRequest::report_plans) is set; `update` reports
/// `UpdateMise` only when no package is named, and `UpdatePackages` or `UpdateTools` only when
/// the request covers them; `sync` installs only what is missing; `Uninstall` follows only a
/// non-empty prune plan. A dry run reports only the steps that change nothing, and an `install`
/// dry run reports `PlanInstall` for every package that needs work, since asking mise for the
/// plan is the dry run itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Step<'a> {
    /// `mise self-update`.
    UpdateMise,
    /// Reading the configuration and what is installed, before anything changes.
    ReadInstalled,
    /// Asking mise what installing one package involves.
    PlanInstall(PackageStep<'a>),
    /// Installing one package.
    Install(PackageStep<'a>),
    /// Upgrading bootstrap packages.
    UpdatePackages,
    /// Upgrading global tools.
    UpdateTools,
    /// Installing the bootstrap packages that are declared and missing.
    InstallMissingPackages,
    /// Installing the global tools that are declared and missing.
    InstallMissingTools,
    /// Reading the configuration and checking that a prune would uninstall nothing besides the
    /// packages named.
    CheckPrune,
    /// Taking the declarations out of the configuration.
    Undeclare,
    /// Asking mise what a prune of one manager's packages would uninstall.
    PlanPrune { manager: &'a str },
    /// Uninstalling one manager's packages that no configuration declares.
    Uninstall { manager: &'a str },
    /// Reading what is installed after the changes.
    ReadResult,
}

/// The package a step works on, and its place among the request's distinct packages.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PackageStep<'a> {
    /// The package as mise keys it, such as `brew:wget` or `ripgrep`.
    pub package: &'a str,
    /// Counting from 1, in the order the request names them.
    pub position: usize,
    pub count: usize,
}

/// One item of mise's plan: a formula, cask, or package, requested or a dependency.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PlannedItem {
    /// `manager:name`, such as `brew:openssl@3` or `brew-cask:iina`.
    pub name: String,
    /// The version, when the plan states one.
    pub version: Option<String>,
    pub action: PlannedAction,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PlannedAction {
    /// Installed because the request names it.
    Install,
    /// Installed because an item being installed needs it.
    InstallDependency,
    Uninstall,
}

#[derive(Debug)]
pub struct Outcome<T> {
    pub result: T,
    pub warnings: Vec<String>,
}

impl<T> Outcome<T> {
    pub(crate) fn new(result: T) -> Self {
        Self { result, warnings: Vec::new() }
    }

    pub(crate) fn with_warnings(
        result: T,
        warnings: Vec<String>,
        progress: &mut dyn FnMut(Progress<'_>),
    ) -> Self {
        for warning in &warnings {
            progress(Progress::Warning(warning));
        }
        Self { result, warnings }
    }
}
