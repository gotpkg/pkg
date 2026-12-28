# PkgAppUpdates

`PkgAppUpdates` lets an iOS app offer its own updates from a pkg server. It checks the server while the app is active, offers a newer eligible build, asks the server for a short-lived installation grant when the person (or the app) requests it, and hands the resulting `itms-services` URL to iOS. It also reports which build ran, so the server can show members and administrators launch history.

The SDK is optional. Exact installed-bundle detection in pkg also works for apps without it. This README and the DocC catalog in `Sources/PkgAppUpdates/PkgAppUpdates.docc` own the SDK's public API and lifecycle contract; the `/api/updates/v1` operations in [`services/api/openapi.json`](../../../services/api/openapi.json) own the wire contract. [Adding in-app updates](../../../guides/adding-in-app-updates.md) teaches adoption.

## Requirements

- iOS 17.0 or later. Every public release from iOS 17.0 through the newest public 27.x is supported; apps that adopt the SDK may use any deployment target in that range.
- Swift 6 and the Swift Package Manager. No third-party dependencies.
- pkg installed on the same device and signed in to the server.
- The app signed by the same Apple development team as the operator's pkg build, with the keychain-sharing entitlement for pkg's update group, normally `$(AppIdentifierPrefix)dev.gotpkg.pkg.updates`.

Add the package `https://github.com/gotpkg/pkg` and depend on its only library product, `PkgAppUpdates`. SDK releases follow pkg's version numbers and release notes; an incompatible change needs a new major version and a new update-protocol version.

## Presence scheme adoption

To let pkg use public iOS APIs to detect that this app is present, register a URL type in the host app target's `Info.plist`. Its scheme is the literal `pkg-` plus lowercase hexadecimal SHA-256 of the bundle identifier's exact UTF-8 bytes. Do not normalize or lowercase the identifier before hashing. Register the scheme without `://` in `CFBundleURLTypes`; pkg queries `<scheme>://` and opens it without credentials or parameters. A Swift package cannot register a host app's URL type automatically. This opt-in does not change SDK update checks or installation.

Publish a build containing the scheme, then publish a new pkg build whose generated `LSApplicationQueriesSchemes` declares it. iOS 27 permits at most 25 query schemes in pkg. pkg reserves its own scheme first, then includes the server's enabled schemes in catalog order until the cap; a newly published or excluded app remains Unknown through the public API unless exact bundle inspection works. Server IPA inspection records the exact scheme with an inspection timestamp when enabled, a timestamp without a scheme when disabled, or no timestamp for an uninspected artifact. The catalog app exposes its current artifact's enabled scheme; a separate `allReleasesHavePresenceScheme` flag is true only with at least one retained release and every retained release inspected and enabled, whether or not one is current; it is false when there are no retained releases. Re-signing re-inspects while preserving version/build; an identical re-upload does not backfill. A positive query proves a handler is present within the operator-controlled-app trust boundary but reports no version/build or signing team. It enables Open. A publicly computable scheme can be claimed by another app, so this fallback does not authenticate the handler. If accessible catalog apps share a bundle ID across different teams, scheme detection leaves both Unknown until exact bundle metadata distinguishes them. A negative query proves absence only when pkg declared the scheme, every retained release was inspected and contains it, and there is no unresolved exact-inventory candidate. Older releases without scheme evidence keep absence Unknown, even after a scheme-enabled copy once launched.

## Shared update credential and trust

While pkg is signed in, it keeps one generic-password keychain item in the shared access group: service `dev.gotpkg.pkg.updates`, account `update-credential`, readable after first unlock on this device only, never synchronized to iCloud Keychain. Its value is JSON with the server `origin`, the update `protocolVersion`, an opaque `credential`, and its `expiresAt` time. The SDK only reads this item; it never writes, deletes, or shows the server's login.

The credential authorizes update checks, installation grants for the current eligible build of an app signed by pkg's team, and launch reports. Any app in the access group can read it, and the bundle identifier in a request is the app's claim rather than an authenticated identity. **Adding an app to the access group is therefore an operator trust decision**: only add apps you sign and trust as much as pkg itself. The SDK also writes a nonsecret local launch record in this group whenever it becomes active with a known server origin; any app in the group can read or write that record.

## Configuration

```swift
let configuration = try UpdateConfiguration(
    keychainAccessGroup: "ABCDE12345.dev.gotpkg.pkg.updates"
)
let updates = UpdateController(configuration: configuration)
```

| Option                | Default    | Contract                                                                                                                                                                                           |
| --------------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `keychainAccessGroup` | required   | Pkg's shared access group with the team prefix expanded. The prefix (before the first period) must be a 10-character team ID; the SDK sends it as the app's team.                                  |
| `pinnedOrigin`        | `nil`      | When set, the SDK uses the shared credential only if it belongs to this server origin.                                                                                                             |
| `checkInterval`       | 15 minutes | How often to check while active. Shorter than 60 seconds is refused when the configuration is created.                                                                                             |
| `installationMode`    | `.manual`  | `.manual` installs only on request. `.automatic(preparation:)` also asks iOS to prompt once per release, calling the optional preparation handler first.                                           |
| `reportsLaunches`     | `true`     | `false` sends no network launch reports and creates no installation ID; it does not disable local launch records.                                                                                  |
| `bundle`              | `.main`    | Supplies the bundle identifier, version (`CFBundleShortVersionString`), build (`CFBundleVersion`), and embedded provisioning profile. Version and build must have one to three numeric components. |

The configuration initializer throws `UpdateConfigurationError` for an invalid access group, a pinned origin that is not an HTTPS origin, an interval below 60 seconds, or a bundle without a usable identifier, version, or build.

## Lifecycle

`UpdateController` is a main-actor `@Observable` class. Keep one for the life of the app. It follows the app's activity through an `AppActivityObserving` source, by default `UIApplication`'s become-active and resign-active notifications, starting with the current state when it is created.

- **Checks only while active.** Becoming active checks immediately, then every `checkInterval` while the app stays active. `checkForUpdates()` checks on request. While the app is inactive, nothing is sent and `checkForUpdates()` returns without checking. Each activation also records a fresh local launch when the server origin is known, including every return from the background.
- **Coalesced.** Concurrent checks, whoever starts them, share one request and return after its result is applied.
- **Cancellation.** A cancelled caller stops waiting at once; the shared request is cancelled when no caller and no polling still wait for it, and its result is discarded. Resigning active cancels every check, installation request that has not reached iOS yet, and launch report in flight. A result that arrives after its lifecycle ended, even after the app became active again, is discarded.
- **`Retry-After`.** A `429` or `503` response with `Retry-After` suspends every request to the server until that time. Checks requested before then return without contacting the server, and polling waits for whichever is later, the interval or the retry time.
- **Bounded, strict responses.** A response larger than 256 KiB is rejected. Responses must be JSON with every required member of the documented type; duplicate member names are rejected, and unknown members are ignored. An offer that is not newer than the running build, by numeric version then build comparison, is rejected.

A check sends the app's team, bundle identifier, version, build, and iOS version, with the shared credential as a bearer token. It never creates an installation grant.

## Observable state

`status` is the latest settled result; it keeps its value while a new check runs (`isChecking`) and while installation is being requested (`isRequestingInstallation`). Every case is a state the app can show; none crashes.

| `UpdateStatus`                      | Meaning                                                                                                                                                                                                     |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.notChecked`                       | No check has finished since the controller was created.                                                                                                                                                     |
| `.keychainEntitlementMissing`       | The app lacks the keychain-sharing entitlement for the configured group.                                                                                                                                    |
| `.credentialUnreadable`             | The shared item exists but could not be read or is not a valid update item.                                                                                                                                 |
| `.originMismatch(expected:actual:)` | The shared item belongs to a server other than `pinnedOrigin`.                                                                                                                                              |
| `.teamMismatch`                     | The server says the app's team is not the team pkg is signed by.                                                                                                                                            |
| `.pkgMustConnect(_:)`               | The shared credential is missing, expired, or revoked. pkg must connect; `openPkg()` opens it.                                                                                                              |
| `.unknownApp`                       | The server has no app with this team and bundle identifier.                                                                                                                                                 |
| `.upToDate`                         | The running build is the newest eligible build.                                                                                                                                                             |
| `.updateAvailable(_:)`              | A newer eligible release, with artifact ID, version, build, minimum iOS, publication time, provisioning expiry, notes, and server origin.                                                                   |
| `.updateUnavailable(_:_:)`          | A newer release exists but is expired, needs a newer iOS, or is unavailable for a reason this SDK does not recognize.                                                                                       |
| `.failed(_:)`                       | The check failed: no connection, the server is unavailable (with its retry time), the response was too large or invalid, or the server sent an unexpected status or an outcome this SDK does not recognize. |

`isRunningBuildWithdrawn` reports whether the server's most recent answer said the running build has been withdrawn; it is `false` until the server answers. `runningBuild` holds the bundle identifier, version, build, and the embedded provisioning profile's expiry when the bundle contains a readable profile.

## Installation

Installation is manual by default. `requestInstallation()` rechecks, in order, that the offer is still the current status, that its provisioning profile has not expired, and that this iOS version meets its minimum. Only then does it ask the server for a fresh grant for exactly that artifact and hand the returned `itms-services` URL to iOS through the `InstallationHandling` handler. If the server refuses the grant because the offer is no longer current or eligible, the SDK checks again so `status` shows the new offer. It returns an `InstallationOutcome`; `.handedOff` means iOS accepted the URL, not that the app was installed. Once a URL reaches iOS, resigning active does not change the outcome.

In `.automatic` mode, after a check finds an eligible release while the app is active, the SDK asks iOS to prompt at most once per server origin, bundle identifier, and artifact ID. It records the attempt through `UpdatePromptStoring` (by default in the app's own `UserDefaults`) before calling the optional preparation handler. If the handler throws or is cancelled, or the app resigns active, nothing is handed to iOS. Dismissing the iOS prompt does not cause another automatic prompt; `requestInstallation()` stays available. `lastInstallationOutcome` reports the most recent outcome of either kind.

The SDK never forces an update, exits the app, or deletes data. A withdrawn running build only sets `isRunningBuildWithdrawn`.

## Opening pkg

When `status` is `.pkgMustConnect`, `openPkg()` hands iOS the pkg connection link `pkg-server://connect?origin=<percent-encoded origin>&protocol=1` for the origin in the shared item, or else `pinnedOrigin`. With neither known it opens `pkg-server://connect?protocol=1`. pkg then signs in or refreshes the shared item; the next check picks it up. It returns whether iOS accepted the URL.

## Local launch records and server launch reports

On every activation with an origin from `pinnedOrigin` or a readable shared update credential, including a return from the background, the SDK writes a fresh local launch record. It contains a fresh random identifier, origin, team, bundle identifier, version, build, launch time, and the registered presence scheme or null. It is a nonsynchronizing, this-device-only generic-password item in the existing `dev.gotpkg.pkg.updates` access group, keyed by server origin and hashed bundle identity. It contains no credential and authorizes no operation. With no known origin, the SDK writes no record; URL-scheme presence remains possible, but it does not reveal version/build. `reportsLaunches: false` controls network reporting only and does not suppress local records. The item's account is `launch-record-` followed by lowercase hexadecimal SHA-256 of the exact UTF-8 bytes of `origin + "\n" + teamIdentifier + "\n" + bundleIdentifier`, using the canonical origin's absolute string. Its value is JSON with keys `id` (a lowercase UUID string), `origin`, `teamIdentifier`, `bundleIdentifier`, `version`, `build`, `launchedAt` (an ISO-8601 string), and `presenceScheme` (a string or null). The item is accessible after first unlock on this device only and is not synchronizable. pkg uses this account and value format to read the record without depending on SDK internals.

pkg uses a new record identifier after a positive scheme observation, with matching origin, team, and bundle ID, as evidence that the observed app subsequently ran on this device, and shows that version and build as Last ran. No record establishes the currently installed build: another build with the same bundle ID and scheme can replace the one that ran, and it writes no record until it runs. pkg therefore makes no update, reinstall, or downgrade comparison from a launch record. A record already present when pkg observed presence shows no build. The local record remains after sign-out, deletion, or reinstall, but pkg clears its derived observation on sign-out and uses only records matching a later connection's origin. Exact bundle metadata, when readable, provides installed-build evidence independently of SDK adoption.

Unless `reportsLaunches` is `false`, the SDK separately reports the running build to the server the first time each process becomes active, whenever its build differs from the last report, and otherwise at most once every 24 hours of activity. A report contains a random installation ID, the team, bundle identifier, version, build, and iOS version. The installation ID is created in the app's own `UserDefaults`, so it is regenerated after the app is deleted and reinstalled. A report that cannot be delivered (no connection, server unavailable, or no usable credential) stays pending and is retried when the app next becomes active or checks; only the newest pending report is kept. A report the server refuses as invalid is dropped. Server reports are history across the member's devices and cannot prove current presence or build on this device.

## Integration helpers

The app owns copy and appearance. `UpdateAction` names the three actions (`.installUpdate`, `.openPkg`, `.checkForUpdates`); `isAvailable(_:)` says whether an action applies to the current status, `isEnabled(_:)` whether it can run now, and `perform(_:)` runs it.

- SwiftUI: read the controller's observable properties directly, and use `UpdateActionButton(_:controller:label:)` for a button that disables itself.
- UIKit: `makeAction(for:title:image:)` creates a `UIAction`, and `observe(_:)` calls a handler now and after every change, for updating controls on iOS 17 where UIKit does not track Observation automatically.

## Testing seams

`UpdateController.init(configuration:credentialSource:loader:installationHandler:promptStore:clock:activityObserver:)` accepts the shared-item source (`UpdateCredentialSource`), the HTTP loader (`UpdateServiceLoading`), the URL handoff (`InstallationHandling`), the prompt server (`UpdatePromptStoring`), the clock (`UpdateClock`), and the activity source (`AppActivityObserving`), so the lifecycle can be exercised without a device.

## Development

```sh
scripts/test-on-simulators.sh 21A328 24B8117
xcodebuild docbuild -scheme PkgAppUpdates -destination 'generic/platform=iOS Simulator'
```

The tests use Swift Testing and run on iOS simulators. `scripts/test-on-simulators.sh` takes one iOS simulator runtime build per destination, here iOS 17.0 (21A328) and iOS 27.2 (24B8117), creates or reuses a simulator for each, checks after booting that it runs exactly that build, and runs every test on all of them. The package declares only iOS, so `swift test` on a Mac does not apply.
