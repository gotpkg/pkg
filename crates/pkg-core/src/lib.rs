//! Typed, blocking package operations backed by mise and the Homebrew/App Store catalogs.
//!
//! # Context and effects
//!
//! Construct a `Client` from `Settings`: absolute home, global configuration and cache paths,
//! a mise executable, catalog URLs, and an explicit child-environment snapshot. Construction
//! validates settings without running mise. Each operation reads current declarations and
//! installation state; the client is not an inventory snapshot. Child processes receive only
//! that snapshot plus the explicit home/configuration selection, with stdin closed, except that
//! `bootstrap` with `terminal: true` lets mise read the caller's stdin and write to its stderr.
//! `bootstrap` with `terminal: false` starts mise in a session of its own with no controlling
//! terminal, so nothing it runs can wait at `/dev/tty`. The host's environment, current
//! directory, signal policy, and standard streams are never changed.
//!
//! Installed state comes from mise, except for Homebrew casks. mise checks a cask against its
//! current definition, which it fetches over the network, so on macOS and Linux, when the
//! configuration declares a `brew-cask:` package, the status query runs with
//! `MISE_SYSTEM_PACKAGES_MANAGERS` naming every other manager it may need, and each cask's state
//! is read from Homebrew's Caskroom: installed when `<prefix>/Caskroom/<token>/` holds exactly one
//! version directory. The prefix is `MISE_SYSTEM_BREW_PREFIX` from the child environment, else
//! `/opt/homebrew` on macOS and `/home/linuxbrew/.linuxbrew` on Linux; a host that isolates a
//! client from the machine's Homebrew sets it. mise answers for casks itself when its own
//! `system_packages.managers` leaves them out or its `system_packages.prefer` names `brew-cask`.
//!
//! The caller supplies credentials through the child environment, which is omitted from Debug
//! output. This is process isolation, not a sandbox: mise and the selected packages still run
//! with the caller's permissions. Mutations of the same configuration must be serialized across
//! clients and processes. A client can move to a worker thread; its methods require mutable
//! access and block until their subprocesses have been reaped.
//!
//! Catalog proxy selection uses the supplied environment snapshot too, including `NO_PROXY`;
//! it never implicitly selects the host process's proxy for a different context.
//!
//! # Operations
//!
//! `Client` exposes `install`, `remove`, `list`, `search`, `info`, `outdated`, `update`, `sync`,
//! `prune`, `locate`, `tap_list`, `tap_add`, `tap_remove`, `context`, `setup`, and `bootstrap`,
//! and the server operations described under [Server operations](#server-operations).
//! Requests are typed and validated before I/O: package names use mise syntax; install/remove
//! need at least one name; pagination limits must be positive; search accepts the four catalog
//! source variants and at most 50 results. Empty update selection means every declared
//! package/tool. Construct search requests with `SearchRequest::new`, which validates and
//! tokenizes the query before context resolution. Package/tap operands cannot begin with an
//! option prefix.
//!
//! `setup` and `bootstrap` get a machine ready rather than changing packages: they may download
//! and run mise's installer script (`Settings::mise_installer`) with `sh`, edit or move aside
//! pkg's block of `PATH` lines in shell startup files, and replace `~/.local/bin/pkg` with a link
//! to mise's shim. `bootstrap` runs `mise bootstrap`, which applies whatever the configuration
//! declares and is not a transaction. Both support macOS and Linux only.
//!
//! Mutation requests choose `Mode::Apply` or `Mode::DryRun` explicitly. A preview uses the same
//! decisions and refusals as apply without installing, uninstalling, or writing configuration.
//! No saved plan can be executed later without rereading state. Reads may update only the
//! documented catalog search cache. Package routing, write-target ownership, install rollback,
//! prune protection, ordering, and pagination retain the CLI's existing package contract.
//!
//! Each operation returns `Result<Outcome<T>, Error>`. `Outcome` contains the typed result and
//! retained warnings, so ignoring progress loses no outcome information. Results describe
//! observed actions rather than echoing requests; progress does not certify completion.
//! Recoverable failures expose `ErrorKind`, typed `ErrorDetails`, and semantic `Recovery`
//! actions, not CLI command hints or a JSON value. Partial-install errors identify the failed
//! package and preceding completed packages; configuration refusals identify the conflicting
//! files. Native paths remain paths until the frontend formats them.
//!
//! # Progress
//!
//! Each operation borrows a progress callback for that call only. `Progress::Output` identifies
//! stdout or stderr and borrows the text mise, or a tool a server operation runs, wrote, in its own
//! wording, which the library does not interpret and any release of that tool can change;
//! `Progress::Warning` borrows a warning.
//!
//! `install`, `update`, `sync`, `remove`, and `prune` also report their own work, on every call,
//! dry runs included; no other operation does. `Progress::Step` says which stretch of the work
//! begins (`Step` lists each operation's steps). A step lasts until the next one begins or the
//! method returns, so every event delivered in between belongs to it. A step about one package
//! carries the package, its position, and the number of packages; a step that uninstalls carries
//! the manager. `Progress::Plan` lists the items mise is about to install or uninstall in the
//! current step, right after it begins: `remove` and `prune` report the plan of each prune they
//! run, and `install` reports each bootstrap package's plan only when
//! `InstallRequest::report_plans` asks for it. That request costs one read-only mise query per
//! bootstrap package; a query that fails or yields no item is ignored and reports nothing. A
//! plan serves the caller's display: the operation decides nothing from it, and results do not
//! include it.
//!
//! Calls are serialized on the operation's calling thread, preserve each stream's order, and end
//! before the method returns. There is no ordering promise between separate streams. Internal
//! pipe readers use a bounded handoff; the library does not keep a second progress history.
//! Callbacks must return promptly, must not reenter the same client, and must not panic. A
//! callback that ignores steps and plans loses nothing: results, warnings, and errors never
//! depend on them.
//!
//! The API supplies no cancellation or rollback-on-drop guarantee. A failed mutation may have
//! completed earlier work, reported in its error. It never exits the host process or prompts.
//!
//! # Server operations
//!
//! `server_login`, `server_logout`, `server_apps`, `server_app`, `server_members`,
//! `server_member_add`, `server_member_remove`, `server_groups`, `server_group_create`,
//! `server_group_rename`, `server_group_delete`, `server_group_members`,
//! `server_group_members_add`, `server_group_members_remove`, `server_app_access`,
//! `server_devices`, `server_publish`, `server_resign`, and `server_resign_watch` work with a pkg
//! server through server protocol 1, the HTTP API that `services/api/openapi.canonical.json`
//! describes and from which this crate's client is generated. They never run mise and never read
//! or write mise's configuration; `server_login`, `server_publish`, and the re-signing operations
//! report `Progress::Server` steps, and `server_publish` and the re-signing operations also
//! deliver the output of the tools they run as `Progress::Output` on stderr.
//!
//! A server is named by its origin: `https://host[:port]`, or `http://` only for a loopback host
//! (`localhost`, `127.0.0.1`, `[::1]`). Each request names its server explicitly or not at all;
//! without one, `Settings::server_url` applies, then the connection `server_login` saved last.
//! Naming another server never changes the saved default. With neither, operations fail with
//! `PreconditionFailed` and `Recovery::ChooseServer`.
//!
//! Credentials: `Settings::server_token`, an automation credential, when set; otherwise the
//! tokens `server_login` saved for that origin in `Settings::secrets`, the platform credential
//! store (macOS Keychain, Windows Credential Manager, the Linux Secret Service) unless the host
//! supplies another [`server::SecretStore`]. Nonsecret connection details (origin, account email
//! and role, the default) are in `servers.json` under `Settings::config_home`. There is no
//! plaintext fallback: an unusable credential store fails with `PreconditionFailed` and
//! `Recovery::ServerToken`. Expired access tokens are refreshed with the saved refresh token; a
//! server that refuses it fails the operation with `Unauthenticated`. No result, error, progress
//! event, or warning contains a token or an authorization code, and only
//! `MemberAddRequest::print_link` puts an invitation link in a result. Neither the automation
//! credential nor any saved token reaches a child process.
//!
//! `server_login` reads the server's discovery document, requires protocol version 1, and runs the
//! OAuth authorization code flow with PKCE (S256) and `state` for the server's `pkg-cli` client:
//! it listens on `http://127.0.0.1:<port>/callback`, opens the authorization URL with the program
//! `BROWSER` names in the child environment, else the platform opener, waits up to five minutes,
//! refuses a mismatched `state` or issuer, and exchanges the code for tokens for the server's API
//! audience. Only then does it write the secret and the connection, and it makes the connection the
//! default. `server_logout` asks the server to revoke the refresh token, then deletes the secret and
//! the connection whatever the server answered, and reports a revocation it could not confirm as
//! unconfirmed. A dry run of either reads the discovery document or the saved connection and writes
//! nothing, opens no browser, and revokes nothing.
//!
//! `server_apps`, `server_app`, `server_members`, `server_groups`, and `server_group_members` read
//! one page (limit 1 to 100) of the server's paginated collections. `server_app` and
//! `server_app_access` accept the server's app ID or a bundle identifier exactly one app uses.
//! `server_member_add` and `server_member_remove` change the allow list; their dry runs read the
//! allow list to predict the outcome and send no email.
//!
//! Groups decide which members may download each app. The built-in All members (ID `all-members`)
//! holds every invited or active address; administrators create custom groups of addresses. Every
//! request that names a group takes its ID or its name, compared without regard to case or
//! surrounding spaces, and resolves it by reading the server's groups: an unknown one is
//! `NotFound` with `Recovery::ServerGroups`. Renaming, deleting, or changing the addresses of All
//! members is refused with `Conflict` before any write. `server_group_members_add` and
//! `server_group_members_remove` read the allow list first and change nothing when an address is
//! unlisted (`NotFound`) or, when adding, disabled (`Conflict`); their receipts give each
//! address's outcome. `server_app_access` reports an app's groups or replaces them
//! (`AccessChange`); an empty set leaves the app to administrators only, and it writes nothing
//! when the app already has exactly the groups asked for. `MemberAddRequest::groups` adds the
//! address to custom groups in the same write as the invitation. `PublishRequest::groups` chooses
//! a new app's groups: it is refused with `PermissionDenied` for an automation credential, and,
//! before anything is built or uploaded, with `PreconditionFailed` and `Recovery::ServerAppAccess`
//! when the preflight shows the server already has the app. An app has All members alone, custom
//! groups, or no group: `server_app_access` and `server_publish` refuse All members named
//! together with a custom group with `InvalidArgument`, reason `app.all-members-combined`, and
//! `Recovery::AllMembersAlone` before any write, in a dry run too, and report the server's own
//! refusal of it the same way. Every dry run makes only reads; a dry run of `server_app_access`
//! cannot tell which app is the server's pkg app, which must keep All members.
//!
//! `server_publish` takes either an IPA path or Xcode build inputs (`pkg-server.toml` in the request's
//! directory, overridden field by field by the request). Building runs the configured `prepare`
//! argv, `xcodebuild archive` with `DEVELOPMENT_TEAM` and `CURRENT_PROJECT_VERSION`, and
//! `xcodebuild -exportArchive`, passing `-allowProvisioningUpdates` only when the request asks;
//! it writes archives under `Settings::cache_dir` and never edits project files. It never skips
//! Xcode's macro validation: a build Xcode refuses because a package macro isn't trusted on this
//! Mac fails with `BuildFailed`, names the macros, and carries `Recovery::TrustMacros`. Every IPA is
//! inspected in Rust (ZIP bounds and paths, binary or XML `Info.plist`, the CMS-wrapped provisioning
//! profile, the executable's signed entitlements, the app icon, from the asset catalog's full-size rendition on macOS or Apple's CgBI PNG),
//! and verified with `codesign` and `security` when they are on the child environment's `PATH`;
//! the receipt says when that verification could not run. The server's read-only preflight decides
//! the build number (`max(now, newest build + 1)` unless the request names one) and refuses reused
//! or older releases and unpermitted compatibility changes before any upload, in a dry run too:
//! the error is the most important refusal's, and `ErrorDetails::refusals` lists every one. Uploads
//! are keyed by the IPA's digest, sent in the server's part size with per-part digests, retried,
//! and resumed. Publication is compare-and-set against the current artifact the request names or
//! the first preflight observed, before any build; an outcome the client cannot observe is
//! resolved by reading the upload before trying again. Subprocesses run in the request's
//! directory or the build directory with the child environment, stdin closed. A dry run makes only
//! the preflight request, the presence-scheme read below, and the read-only
//! `xcodebuild -showBuildSettings`, and reports what it cannot know before building.
//!
//! A presence scheme is `pkg-` followed by the lowercase hexadecimal SHA-256 of a bundle
//! identifier's exact UTF-8 bytes. When `pkg-server.toml` sets `presence-schemes-from-server =
//! true`, a boolean only the file sets and that is `InvalidArgument` without `prepare`,
//! `server_publish` reads `GET /publishing/presence-schemes` with the publishing credential before
//! `prepare` runs, or in a dry run before the build settings are read. The server's refusals map as
//! every other request's do (`PermissionDenied` for an account or credential that may not publish
//! the server's pkg app, `Unauthenticated` for a rejected login), a server without the operation is
//! `PreconditionFailed`, and an answer whose entries are not presence schemes is `Unavailable`.
//! The selection is `pkgScheme`, the server's pkg app's own scheme, which the answer always
//! carries even when pkg's current build registers none, then `schemes` in the order given,
//! without repeats, capped at 25, Apple's limit for `LSApplicationQueriesSchemes`.
//! `PublishReceipt::presence_schemes` reports the included schemes, `pkgScheme` first, and those
//! the cap omitted, in a dry run too; it is `None` when the file does not ask for them or the
//! request publishes an IPA. The included schemes, comma-separated, reach only the `prepare`
//! child, as `PKG_PRESENCE_SCHEMES` replacing any inherited value; `xcodebuild` never receives
//! them, and a dry run runs no `prepare` and writes nothing.
//!
//! `server_devices` reads one page of every member's enrolled devices (administrators only), or,
//! with `pending`, only enabled devices that a current build misses.
//!
//! `server_resign` re-signs, on macOS only, the current build of each app the server lists as
//! pending, or of the one app the request names: it downloads the IPA and checks its digest,
//! unpacks it under `Settings::cache_dir`, refusing links that point up or outside, picks the
//! Keychain identity the request names (by SHA-1, name, or part of one name) or the one whose
//! certificate signed the build (`codesign -d --extract-certificates`, `security find-identity`),
//! asks the server for fresh `pkg-managed` profiles for the app and each extension in `PlugIns`
//! and `Extensions`, refuses with `PreconditionFailed` before signing when a profile does not list
//! that identity's certificate, signs every extension and then the app with `codesign`, keeping
//! each one's signed entitlements, verifies the result, packs it, uploads it like
//! `server_publish`, and asks the server to replace the build in place. A download that receives
//! nothing for a minute fails with `Unavailable`. It holds an exclusive
//! lock on a file in `Settings::cache_dir` while it works, so runs on one machine never overlap, and
//! stops at the first app that fails, listing the apps it finished in `ErrorDetails::completed`. A
//! dry run downloads and unpacks the IPA and reads the identity, and generates no profile, signs
//! nothing, and uploads nothing. Off macOS it fails with `PreconditionFailed` before any request.
//!
//! `server_resign_watch` runs `server_resign` once, then again after each verified webhook
//! delivery its listener accepts and after each poll interval, one run at a time, until the
//! callback it hands each run's result to returns `ControlFlow::Break`. Its listener answers a
//! delivery whose HMAC-SHA256 signature does not match the request's secret, or whose timestamp is
//! more than 5 minutes from the clock, with 401, and coalesces deliveries that arrive during a run
//! into one more run. A failed run is handed to the callback and does not end the watch.
//!
//! # Compatibility
//!
//! This crate replaces the unpublished `pkg` implementation-module API. The executable keeps
//! its name, CLI contracts, and mise-owned state. No UniFFI types, async runtime, daemon, or
//! second package inventory are required. CLI parsing, rendering, discovery, and exit statuses
//! belong to the executable crate, not this API.

mod caskroom;
mod catalog;
mod client;
mod common;
mod context;
mod declarations;
mod environment;
mod error;
mod info;
mod install;
mod list;
mod locate;
mod managers;
pub mod matching;
mod mise;
mod onboarding;
mod outdated;
mod package;
mod package_states;
mod progress;
mod prune;
mod remove;
mod requests;
mod search;
pub mod server;
mod settings;
mod startup;
mod sync;
mod tap;
mod update;

pub use client::Client;
pub use common::ReceiptStatus;
pub use context::{Catalogs, ConfigContext, Context, MiseContext, PkgTool};
pub use error::{Error, ErrorDetails, ErrorKind, Recovery, Refusal};
pub use info::PackageInfo;
pub use install::{InstallAction, InstallKind, InstallReceipt, Installed};
pub use list::Listed;
pub use locate::Location;
pub use onboarding::bootstrap::{BootstrapReceipt, SourceKind, SourceReport};
pub use onboarding::handoff::{Declaration, Handoff, Link, PkgOwner, pkg_owner};
pub use onboarding::mise::{MiseAction, MiseSetup};
pub use onboarding::setup::SetupReceipt;
pub use onboarding::shims::{PathAction, PathChange};
pub use onboarding::startup_files::StartupFiles;
pub use outdated::{OutdatedPackage, OutdatedReport, Skipped};
pub use package::is_package;
pub use progress::{
    Outcome, OutputStream, PackageStep, PlannedAction, PlannedItem, Progress, ServerStep, Step,
};
pub use prune::PruneReceipt;
pub use remove::{LeftInstalled, RemoveReceipt, Removed};
pub use requests::{
    BootstrapRequest, BootstrapSource, InfoRequest, InstallRequest, ListRequest, LocateRequest,
    Mode, PruneRequest, RemoveRequest, SearchRequest, SearchSource, SetupRequest, SyncRequest,
    TapAddRequest, TapRemoveRequest, UpdateRequest,
};
pub use search::Found;
pub use settings::{
    DEFAULT_APP_STORE_API, DEFAULT_HOMEBREW_API, DEFAULT_MISE_INSTALLER, Settings, find_on_path,
};
pub use sync::SyncReceipt;
pub use tap::{TapEntry, TapList, TapReceipt};
pub use update::{UpdateReceipt, Updated};
