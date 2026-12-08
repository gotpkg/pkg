# Personal app store

`pkg store` connects to a private pkg store, a self-hosted service at your own HTTPS address that members use to install the iOS apps you build. These commands read its catalog, manage who may join, and build, sign and publish apps. They never run mise and never touch your mise configuration. The [CLI reference](cli.md) lists every option, output field and error code; this page explains how the commands behave together.

## Choosing a store

A store is named by its origin, such as `https://pkg.example.com`. pkg accepts `https://` addresses, and `http://` only for this machine (`localhost`, `127.0.0.1` or `[::1]`), such as a store you run while developing it. A path after the origin is ignored only when it is `/`; anything else is refused.

Each command uses, in order:

1. `--store <url>`, for that command only;
2. the `PKG_STORE_URL` environment variable;
3. the store `pkg store login` connected last.

`--store` and `PKG_STORE_URL` never change which store is saved as the default. Without any of the three, store commands fail with `PRECONDITION_FAILED` and say how to choose one.

## Signing in

`pkg store login <url>` asks the store for its sign-in details (`GET /api/store`), checks that it speaks store protocol 1, and signs you in through your browser with the store's `pkg-cli` client: OAuth's authorization code flow with PKCE (S256) and a `state` value, returning to `http://127.0.0.1:<port>/callback` on this machine. pkg opens the sign-in page with the program in the `BROWSER` environment variable when it is set, otherwise with the system's opener (`open` on macOS, `xdg-open` on Linux, the default browser on Windows), and prints the address on stderr in case nothing opens. It waits five minutes for you to finish, refuses an answer whose `state` or issuer does not match, and then saves:

- the store's address, name and your account's email and role in `store.json` in pkg's configuration directory: `$XDG_CONFIG_HOME/pkg`, else `~/.config/pkg` (`%APPDATA%\pkg` on Windows). This file never holds a credential.
- the access and refresh tokens in the system's credential store: the macOS Keychain, the Windows Credential Manager, or the Secret Service on Linux, under the service `dev.gotpkg.pkg.store` and the store's origin.

The store you log in to becomes the default. pkg refreshes the access token when it expires; when the store refuses the refresh, commands fail with `UNAUTHENTICATED` and suggest logging in again.

When the system has no usable credential store, such as a Linux server without a Secret Service, login fails with `PRECONDITION_FAILED`. pkg never falls back to keeping tokens in a file. Use an automation credential instead (below).

`pkg store login --dry-run` checks the address, asks the store for its sign-in details, and checks that a browser can be opened and a credential store is available. It opens no browser, signs nothing in and writes nothing.

`pkg store logout` revokes the saved refresh token at the store, then deletes the token from the credential store and the connection from `store.json`. It deletes them even when the store cannot be reached or refuses, and its receipt then says that the revocation was not confirmed rather than claiming it. After logging out of the default store, no store is the default until you log in again.

### Automation credentials

An administrator creates an automation credential (`pkgp_…`) on the store's website, scoped to publishing and optionally to some apps. Put it in `PKG_STORE_TOKEN` and the store's address in `PKG_STORE_URL`, and `pkg store publish` needs no login and no credential store, as in CI. While `PKG_STORE_TOKEN` is set, every store command uses it instead of a saved login. pkg never passes it to the programs it runs.

No command prints a token, in text or JSON, and errors never contain one. `pkg context show` reports the selected store and whether `PKG_STORE_TOKEN` is set, never its value.

## Reading the catalog

`pkg store list` lists the store's apps a page at a time: each app's name, bundle identifier, team and current build. `pkg store info <app>` describes one app and a page of its releases: version and build, whether each is current, available, withdrawn or expired, its signing mode, minimum iOS version, size, digest, provisioning-profile expiry, release notes, and the entitlements that matter for compatibility. Name the app by the store's app ID or by its bundle identifier; a bundle identifier used by apps of two teams is ambiguous and refused with `INVALID_ARGUMENT`, which lists their IDs. Administrators also see the device identifiers each build's profile covers.

Both pages return `items`, `hasMore` and `nextCursor`. Pass `nextCursor` back as `--cursor` for the next page; `--limit` takes 1 to 100 and defaults to 50.

## Managing members

Administrators manage the store's allow list of email addresses.

- `pkg store members` lists the addresses, each with its state (`invited`, `active` or `disabled`), its role (`member` or `administrator`), the account's name once it has joined, and when an outstanding invitation expires.
- `pkg store members add <email>` adds an address and emails it an invitation, or sends a new invitation when the address is already listed, which makes the earlier link stop working. `--admin` makes the address an administrator. `--print-link` sends no email and prints the invitation link instead, so you can deliver it another way. Anyone holding that link can join as that address until it is used, expires after seven days, or is replaced, so pkg prints it only with `--print-link`. The receipt says whether an email was sent and, if sending failed, why.
- `pkg store members remove <email>` withdraws a pending invitation, or disables the account and revokes its sessions, sign-ins, update credentials, download links and notification subscriptions. The receipt counts what was revoked. The store refuses to remove its last administrator with `CONFLICT`.

Addresses are matched without regard to case or surrounding spaces. `--dry-run` reads the allow list, reports what would happen, and sends no email.

## Publishing

`pkg store publish` builds an app from an Xcode project on a Mac and publishes it; `pkg store publish --ipa <path>` publishes an IPA that is already built and signed, on any operating system.

### pkg-store.toml

Building from Xcode reads `pkg-store.toml` in the current directory:

```toml
workspace = "Boxie.xcworkspace" # or project = "Boxie.xcodeproj"; exactly one
scheme = "Boxie"
configuration = "Release" # Release when absent
team = "ABCDE12345"
export-method = "development" # or "ad-hoc"; development when absent
icloud-environment = "Development" # or "Production"; required when the app uses iCloud
description = "Shared photo boxes" # optional catalog description
prepare = ["tuist", "generate", "--no-open"] # optional program and arguments, run before archiving
```

`--workspace`, `--project`, `--scheme`, `--configuration`, `--team`, `--export-method` and `--icloud-environment` override the file, and with all the required ones given no file is needed. Paths are relative to the current directory. pkg refuses a file with unknown keys, both or neither of `workspace` and `project`, or no scheme or team; it never picks among several schemes, never runs a preparation step the file does not list, and never edits project files. `--ipa` cannot be combined with any of these options or with `--build-number`, `--allow-provisioning-updates`, and it does not read `pkg-store.toml`.

### Building

1. `prepare`, when listed, runs in the current directory.
2. `xcodebuild archive` archives the scheme for `generic/platform=iOS` with `DEVELOPMENT_TEAM=<team>` and `CURRENT_PROJECT_VERSION=<build number>` into pkg's cache directory (`$XDG_CACHE_HOME/pkg/store/builds`, else `~/.cache/pkg/store/builds`).
3. pkg reads the archived app's `Info.plist`. When `CFBundleVersion` is not the chosen build number, because the target sets it without `$(CURRENT_PROJECT_VERSION)`, publishing stops with `PRECONDITION_FAILED`. When the app's entitlements use iCloud and no iCloud environment is configured, it stops the same way.
4. `xcodebuild -exportArchive` exports the IPA with Xcode's `debugging` method for `development` or `release-testing` for `ad-hoc`, and the configured iCloud environment for an app that uses iCloud.

Xcode's own output goes to stderr. Only `--allow-provisioning-updates` passes `-allowProvisioningUpdates` to `xcodebuild`, letting Xcode create or update provisioning profiles; pkg never registers devices. A failing tool stops the publish with `BUILD_FAILED` and leaves the store unchanged. Building needs `xcodebuild` on `PATH`; without it, publishing from Xcode fails with `PRECONDITION_FAILED` and `--ipa` remains available.

### Build numbers

Building from Xcode sets the build number to the current Unix time in seconds, or to one more than the first part of the newest build the store has published for the app when that is larger. `--build-number <n>` uses `n` instead and is refused with `PRECONDITION_FAILED` unless the release would be newer than the newest one published. The marketing version is the project's. An existing IPA keeps its own version and build and is refused the same way when they are not newer.

Versions and builds have one to three numeric parts compared as numbers, version first, with missing parts counting as zero: 1.10 is newer than 1.9, and 2 equals 2.0.0.

### Checks before uploading

pkg checks every IPA itself before uploading it, on any operating system:

- the archive is a ZIP with a reasonable number of entries, no unsafe paths, and one app in `Payload/`;
- `Info.plist` names the bundle identifier, version, build and minimum iOS version, and the app is built for iOS devices, not the simulator;
- the embedded provisioning profile names a team, has not expired, and its signing mode is development or ad hoc;
- the executable is signed, and its entitlements give the iCloud containers and environment, push environment, app groups, keychain access groups and associated domains.

On macOS it also runs `codesign --verify --deep --strict` on the app and `security cms -D` on the profile. Where those tools are missing, as on Linux, the receipt says that Apple's signature verification did not run; the store checks the bytes again either way. pkg never re-signs an IPA.

It then asks the store (`POST /api/publishing/preflight`), which reports the app's newest release, its current build, and every reason it would refuse the release:

- a version and build the app already published with different bytes: `CONFLICT`;
- a release not newer than the newest one: `PRECONDITION_FAILED`;
- an automation credential not allowed to publish the app: `PERMISSION_DENIED`;
- a change of iCloud containers or environment, push environment, app groups, keychain access groups or associated domains since the current build: `PRECONDITION_FAILED` without `--allow-compatibility-changes`, and `INVALID_ARGUMENT` naming `notes` when that option comes without `--notes` that explain the change.

When any of these applies, pkg uploads nothing and fails with the error of the first that applies: a reused version and build first, then the store's other refusals in the order it reports them, then a compatibility change. That error lists every refusal that applies, each with its reason and message: as `details.refusals` with `--output json`, and one line each in text when there are several.

An app whose entitlements use iCloud must carry its iCloud environment; pkg refuses an IPA that does not before it asks the store.

### Uploading and publishing

pkg uploads the IPA in the parts the store asks for, each with its SHA-256 digest. It sends a part again, a few times at most and waiting as long as the store asks, when the request got no answer, when the store is overloaded, or when the store is still writing an earlier request for the same part, such as one whose answer was lost. The upload is keyed by the IPA's digest, so running the same `--ipa` command again resumes it: the store keeps the parts it has. pkg uploads the app's icon as the catalog artwork, converted from the Xcode-optimized PNG in the app to a standard PNG.

Publication makes the new build the app's current build only if the current build is still the one pkg saw when it started, or the one `--expect-current <artifact-id>` names (`none` for an app with no current build). Otherwise the store refuses with `CONFLICT`: nothing is published, no notification is queued, the upload stays staged, and the error gives the new current build and the IPA's path. `pkg store publish --ipa <path> --expect-current <artifact-id>` then publishes the same bytes without rebuilding.

When pkg cannot tell whether publication finished, for example because the connection dropped, it asks the store about the upload before trying again, so a retry never publishes twice. Publishing bytes and metadata the store already has returns the existing build without changing the current build or notifying anyone again.

### The receipt

The receipt names the store, the app (ID, name, team and bundle identifier), the release (version, build and notes), the IPA's SHA-256 digest and size, whether the store published it or already had it, whether it became the current build, whether Apple's signature verification ran, and the notification state: `queued` with the number of recipients, `none`, or `unknown`. A queued notification is not yet delivered; a delivery that fails later never undoes the publication, so do not publish again. `unknown` means the store's answer to the publication was lost and pkg, asking about the upload afterwards, found the build published, so it cannot tell whether a notification was queued; pkg has no command that shows it, and publishing the same IPA again notifies no one. The receipt never contains a download link.

### Dry runs

`pkg store publish --dry-run` reads `pkg-store.toml` and the project's build settings (`xcodebuild -showBuildSettings`), or the IPA, and asks the store's read-only preflight. It runs no preparation step, builds nothing, updates no provisioning, uploads nothing, writes no file and sends no notification. It reports the build number it would use and whether it would let Xcode update provisioning. When the real run would be refused for a reason the dry run can see, the dry run fails the same way, with the first refusal's error listing every refusal, as [Checks before uploading](#checks-before-uploading) describes; before a build from Xcode exists, those are the version and build and the credential's permission, not a change of entitlements. For a build that does not exist yet it reports that the digest and size are unknown, and it cannot read the app's identity when the workspace is created by `prepare` and does not exist yet.

## Errors

| Code                  | When                                                                                                                                                                                                                                |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `INVALID_ARGUMENT`    | A malformed address, email, option combination or `pkg-store.toml`, `--allow-compatibility-changes` without `--notes` for a release that changes compatibility entitlements, or an ambiguous bundle identifier                      |
| `NOT_FOUND`           | No such app or member, or no IPA at the path given                                                                                                                                                                                  |
| `PRECONDITION_FAILED` | No store chosen, no credential store, Xcode missing, a release that is not newer, a change of compatibility entitlements without `--allow-compatibility-changes`, a build number Xcode did not use, or a missing iCloud environment |
| `UNAUTHENTICATED`     | No saved login for the store, or one the store no longer accepts                                                                                                                                                                    |
| `PERMISSION_DENIED`   | The account or automation credential may not do this, such as a member managing the allow list                                                                                                                                      |
| `CONFLICT`            | The current build changed, a version and build were already published with other bytes, or the last administrator would be removed                                                                                                  |
| `BUILD_FAILED`        | `prepare`, `xcodebuild`, `codesign` or `security` failed; their output is on stderr                                                                                                                                                 |
| `UNAVAILABLE`         | The store could not be reached or is overloaded; retrying can succeed                                                                                                                                                               |

## Settings

| Variable                  | What it changes                                          |
| ------------------------- | -------------------------------------------------------- |
| `PKG_STORE_URL`           | The store to use instead of the saved default            |
| `PKG_STORE_TOKEN`         | An automation credential to use instead of a saved login |
| `BROWSER`                 | The program that opens the sign-in page                  |
| `XDG_CONFIG_HOME`         | Where `pkg/store.json` lives                             |
| `XDG_CACHE_HOME`          | Where Xcode builds are archived and exported             |
| `HTTPS_PROXY`, `NO_PROXY` | The proxy for requests to the store                      |
