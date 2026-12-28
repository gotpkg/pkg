# pkg for iOS

This directory holds the Tuist project for pkg's iOS app and a disposable sample app that embeds `PkgAppUpdates`. The app's features live in `packages/apple/PkgApp`. This README is the current contract for how the app connects to a pkg server, signs in, keeps credentials, shares the update credential, handles notifications, and hands installations to iOS. [Proposal 0008](../../proposals/0008-personal-app-store.md) approved it; [`services/api/openapi.json`](../../services/api/openapi.json) owns the wire contract and [`services/api/README.md`](../../services/api/README.md) the server's authorization rules.

pkg's deployment target is iOS 27.0. It supports every public iOS release from 27.0.0 through the newest public 27.x release; iOS 28 and later are not blocked but are unsupported until verified.

## Identity and signing

Every operator signs pkg with their own Apple team. Nothing in this directory names an operator's team, bundle ID, or domain.

| Setting                | Default                                                                                       | Where                                                               |
| ---------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `PKG_BUNDLE_ID`        | `dev.gotpkg.pkg`                                                                              | `Config/Identity.xcconfig`, overridden by `Identity.local.xcconfig` |
| `DEVELOPMENT_TEAM`     | none (local builds sign to run locally)                                                       | the same                                                            |
| `PKG_SAMPLE_BUNDLE_ID` | `$(PKG_BUNDLE_ID).updates-sample`                                                             | the same; the SDK sample app                                        |
| `PKG_APS_ENVIRONMENT`  | `development`                                                                                 | the same; the value signed into a build that is not exported        |
| URL schemes            | `pkg-server` (fixed) and the generated pkg presence scheme when publishing through the server | `Project.swift`                                                     |
| Shared keychain group  | `$(AppIdentifierPrefix)dev.gotpkg.pkg.updates` (fixed)                                        | `iOS/Pkg.entitlements`, `UpdatesSample/UpdatesSample.entitlements`  |

An operator copies `Config/Identity.local.xcconfig.example` to `Config/Identity.local.xcconfig` (ignored by Git) and sets `DEVELOPMENT_TEAM` and `PKG_BUNDLE_ID`, or passes the same names to `xcodebuild` as build settings. The pkg server's `PKG_SERVER_PKG_TEAM_ID` and `PKG_SERVER_PKG_BUNDLE_ID` must name the same team and bundle ID: the server binds update credentials to that team and sends notifications to that bundle ID.

The operator's Apple account needs an explicit App ID for `PKG_BUNDLE_ID` with Push Notifications and Keychain Sharing, the keychain group `<team>.dev.gotpkg.pkg.updates`, and, for the sample, an App ID for `PKG_SAMPLE_BUNDLE_ID` in the same group.

`pkg-server.toml` lets `pkg server publish` build and publish pkg itself: it names `Pkg.xcworkspace`, the `Pkg` scheme, the Release configuration, development export, and `tuist generate --no-open` as preparation. It sets `presence-schemes-from-server = true`; the signing team is passed on the command line because it differs per operator. Before preparation, publishing reads the server's enabled presence schemes with the same administrator session or automation credential allowed to publish the configured pkg app. This candidate-free read grants no catalog access.

The presence scheme for bundle ID `B` is `pkg-` followed by lowercase hexadecimal SHA-256 of `B`'s exact UTF-8 bytes, without normalizing or lowercasing `B`. Publishing seeds `PKG_PRESENCE_SCHEMES` with pkg's own computed scheme, then appends the server's schemes in catalog order, removes duplicates, and caps the result at 25 entries for iOS 27. It passes the comma-separated selection to `prepare`, which generates `LSApplicationQueriesSchemes` and registers pkg's self scheme in `CFBundleURLTypes` alongside `pkg-server`. The build and dry-run receipts identify included and omitted schemes. Dry run reads the list but does not prepare or write project files. A fresh project generated without this value declares no query schemes and registers only `pkg-server`; an existing generated project retains its declarations until regenerated. Newly published or overflow apps need another pkg build for scheme detection; without a declared scheme, their local state is Unknown unless exact metadata is readable.

## Connecting to a server

pkg has at most one active connection. A connection is a server's HTTPS origin, its OAuth configuration, and a random client installation ID that pkg creates for each sign-in, so servers cannot link one sign-in to another. pkg persists only this nonsecret record. A different server needs no rebuild: the person switches connections in the app.

- **Origins.** pkg accepts `https` origins only: a scheme, a host, and an optional port, with no user name, password, path, query, or fragment. It lowercases the scheme and host and drops port 443. `http` and every other scheme are refused.
- **Manual entry.** The connect screen accepts a typed URL. Without a scheme, pkg assumes `https`. A URL with a trailing slash, a path, a query, or a fragment is reduced to its origin before pkg asks the server anything, and the screen shows that origin.
- **Connection links.** `pkg-server://connect?origin=<percent-encoded https origin>&protocol=<version>` names a server and a server protocol version; the server's website offers it after installing pkg, and an app embedding `PkgAppUpdates` opens it when the shared item is missing, expired, or revoked. `pkg-server://connect?protocol=<version>` without an origin only opens pkg: it shows the connect screen without a connection, the sign-in screen when signed out, and renews the shared item when signed in. A link with any other parameter, a repeated parameter, an invalid origin, or an unsupported protocol version is refused with an explanation. A connection link never carries a credential, and pkg never reads one from it.
- **Trust before use.** Before pkg signs in or saves anything, it fetches `GET /api/server` from the origin and shows the server's host and exact origin, which the person confirms. If the server supports none of pkg's server protocol versions, pkg says so and does not connect.
- **No silent switch.** A link for the active server while signed in changes nothing except renewing the shared item when it needs it. A link for the active server while signed out shows the sign-in screen. A link while not connected opens the trust screen for its server. A link for a different server, while connected, shows both servers and asks the person to confirm the switch. Declining leaves the active connection untouched.

## Signing in

pkg signs in with OAuth 2.0 authorization code and PKCE against the public client `pkg-ios`, using the issuer, endpoints, and API audience from the server's discovery document.

- **One flow for every method.** pkg opens the server's authorization endpoint in an `ASWebAuthenticationSession`. Passkeys, sign-in links, and password plus TOTP all happen on the server's own pages, so pkg needs no associated domain for the server. The session is ephemeral: it neither reads nor leaves website cookies.
- **Request.** `response_type=code`, `client_id=pkg-ios`, `redirect_uri=pkg-server://oauth/callback`, `code_challenge` (S256 of a 32-byte random verifier), `code_challenge_method=S256`, a 32-byte random `state`, and `resource=<origin>/api`. The person approves the `pkg-ios` client on the server's consent page before the server issues a code.
- **Pending request.** Before opening the session, pkg saves the pending request (origin, issuer, token endpoint, verifier, state, creation time) in the keychain, accessible when unlocked on this device only. It survives suspension and relaunch, and it expires 15 minutes after creation. Starting another sign-in replaces it. A completed, failed, or cancelled sign-in deletes it.
- **Sign-in links from Mail.** A sign-in link opened from Mail continues the original authorization request in Safari, and the server redirects to `pkg-server://oauth/callback`, which opens pkg. pkg completes that callback against the saved pending request exactly as if it came back through the session.
- **Callback validation.** pkg accepts a callback only when a pending request exists, its `state` matches, it has not expired, and the `iss` parameter equals the discovered issuer. A callback carrying `access_token`, `refresh_token`, or `id_token` in its query or fragment is refused, as is any callback without a matching pending request; refusal changes no connection or credential. An `error` callback ends the pending request and shows the server's error.
- **Token exchange.** pkg exchanges the code with the saved verifier at the discovered token endpoint and stores the access and refresh tokens only in the keychain. No token ever appears in a URL.
- **API access.** Requests carry the access token as a bearer token. On 401, pkg refreshes once with the rotated refresh token and retries; if refreshing fails, the connection is signed out locally and pkg asks the person to sign in again. Membership and revocation are checked by the server on every request.

## Credential storage

Secrets live only in the keychain, as generic passwords that are never synchronized:

| Item                     | Service                                | Account                                  | Accessible                           | Access group                                   |
| ------------------------ | -------------------------------------- | ---------------------------------------- | ------------------------------------ | ---------------------------------------------- |
| OAuth tokens             | the server origin                      | the client installation ID               | after first unlock, this device only | pkg's own                                      |
| Pending authorization    | `dev.gotpkg.pkg.pending-authorization` | `pending`                                | when unlocked, this device only      | pkg's own                                      |
| Notification content key | `dev.gotpkg.pkg.notification-key`      | the server origin                        | after first unlock, this device only | pkg's own                                      |
| Shared update item       | `dev.gotpkg.pkg.updates`               | `update-credential`                      | after first unlock, this device only | `$(AppIdentifierPrefix)dev.gotpkg.pkg.updates` |
| SDK local launch record  | `dev.gotpkg.pkg.updates`               | server origin and hashed bundle identity | after first unlock, this device only | `$(AppIdentifierPrefix)dev.gotpkg.pkg.updates` |

Because tokens are keyed by origin and client installation, a connection can never read another server's or another sign-in's tokens. Each connection uses its own ephemeral `URLSession`, so no cookie, cache entry, or credential reaches a different origin. pkg's private group (`$(AppIdentifierPrefix)$(PKG_BUNDLE_ID)`) is the first entry of its `keychain-access-groups` entitlement and is named explicitly on every private item, so no token can land in the shared group that other apps read.

## The shared update item

While signed in, pkg keeps one item in the shared group so apps signed by the same team that embed `PkgAppUpdates` can check for and request their own updates. Its value is UTF-8 JSON:

```json
{
    "origin": "https://server.example",
    "protocolVersion": 1,
    "credential": "pkgu_…",
    "expiresAt": "2027-01-07T12:00:00Z"
}
```

- **Write after authentication.** Right after a successful sign-in, pkg asks the server for an update credential for this client installation (`PUT /api/clients/{clientInstallationId}/update-credential`) and writes the item.
- **Replace and revoke a found item.** If an item is already there (left by an earlier installation of pkg, or by a logout that could not reach its server), pkg writes the new item first. When the found item names the server pkg just signed in to, pkg then revokes the found credential there (`POST /api/update-credentials/revocation`) with the new session. When it names another server, pkg has no session there to revoke it with. Either way, if the found credential was not confirmed revoked, pkg says so and that it stays usable until its expiry.
- **Renew while active.** Each time pkg becomes active while signed in, it renews the credential when the item is missing, names another origin, or expires within 7 days.
- **Nothing else.** The update credential can only check for updates, request installation grants for the team's apps, and send launch reports. pkg never uses it for anything else and never shows it.

Any app in the group can read the item, so adding an app to the group is the operator's trust decision.

## Signing out and switching servers

Signing out and switching both end the active connection. pkg does the local part first, so it completes even offline:

1. Delete the connection's tokens, any pending authorization, and its notification content key from the keychain.
2. Delete the shared update item.
3. Drop the private catalog, profile, installation data, and derived local app observations held in memory, and invalidate the connection's `URLSession`. Stop using SDK local launch records for this connection.
4. Forget the notification opt-in for that connection.

Then, using the tokens it held, pkg asks the server to revoke everything the client installation holds (`DELETE /api/clients/{clientInstallationId}`: the update credential and the push subscription) and revokes the refresh token at the discovered revocation endpoint. If either request fails or the device is offline, pkg says that it removed everything from this iPhone but could not confirm that the server revoked its access.

Signing out keeps the server selected, so the person can sign in again. Switching replaces it with the new server, whose discovery the person has confirmed; pkg writes a new shared item only after signing in to the new server. SDK-owned local launch records may remain after sign-out, deletion, or reinstall. A later sign-in uses only records matching its server origin; a historical record alone never proves current presence or build.

## Notifications

Notifications are opt-in per connection, from the Account sheet that the person's avatar opens, and the person can turn them off there.

- **Opting in.** pkg asks iOS for permission, registers for remote notifications, and subscribes the APNs token with `PUT /api/clients/{clientInstallationId}/push-subscription` and `{token, environment, topic, contentKey}`. The topic is pkg's bundle ID. The environment is the `aps-environment` of the running build's embedded provisioning profile (`development` or `production`), which Xcode's export method sets. The content key is 32 random bytes that pkg creates the first time it subscribes for a connection and sends again with every later subscription. A build without a readable profile, such as a simulator build, cannot subscribe and says so.
- **Refusals.** If iOS permission is denied, pkg explains how to allow it in Settings. If the server answers `push.unsupported`, pkg explains that this server cannot send notifications to this build of pkg. Catalog browsing and installation work either way.
- **Opting out.** `DELETE /api/clients/{clientInstallationId}/push-subscription`, then pkg deletes the content key. Signing out removes the subscription with the rest of the client's access.
- **Showing one.** pkg's notification service extension (`$(PKG_BUNDLE_ID).notifications`) reads the content key for the notification's `origin` from pkg's private group and opens the sealed details ([services/api/README.md](../../services/api/README.md) owns the payload and the sealing). It shows the app's name with the version and build as the title, for example "Boxie 2.4 (418)", and the release notes' first line as the body, or "A new build is available." when there is none. Notifications of one app share a thread. With no key for that origin, or details that do not open, the server's generic alert stays. When pkg holds tokens for that origin, the extension asks once for the app's artwork with the stored access token and attaches it; it never refreshes a token, and a refused or failed request leaves the notification without the image.
- **Opening one.** A notification's `pkg` dictionary carries the server's `origin` and opaque `app` and `artifact` IDs. pkg acts on it only while signed in, and only when `origin` equals the active connection's origin exactly. It then fetches the app's current availability from the server and shows it; it never shows content from the notification itself. A notification for a previous connection, a withdrawn build, or an app the server no longer offers opens the catalog without disclosing anything.

## Catalog

For each app, pkg shows its name, description, and current build: version and build number, publication time, artifact size, signing mode (development or ad hoc), minimum iOS version, the provisioning profile's real expiry, and the release notes. The app's build history lists earlier builds with the same details; it says that installing an older build may not work with newer app data.

- **Replacing a copy.** The install action says that it replaces an existing copy of the same app, signed by the same team, and keeps its data. It calls the current build an upgrade or downgrade only after a local numeric comparison with an installed build read exactly from the bundle.
- **Compatibility notices.** A build whose iCloud containers or environment, push environment, app groups, keychain groups, or associated domains changed from the previous build shows the server's notice of what the change affects.
- **Device coverage.** pkg cannot tell whether the build's profile includes this iPhone. When iOS refuses an installation, the likely cause is that the profile does not cover the device; the operator must register it and publish a new build.
- **Who can download.** The server lists only the apps the person may download: those its operator gave to All members or to a group the person is in. For an administrator, who sees every app, an app's information also says who can download it: All members, the names of its groups, or Administrators only. Members never see an app's groups.
- **Not offered.** Withdrawn builds, builds whose profile has expired, and builds that need a newer iOS than this iPhone runs are shown but cannot be installed, each with its reason.
- **Current-device state.** pkg keeps presence separate from build evidence: Unknown; Not installed; Installed with unknown build; Installed with the exact version/build read from the bundle; or Installed, Last ran with version/build from a new SDK launch on this iPhone. Only the exact read says which build is installed now. It displays exact strings even when they do not parse as numeric versions. A request proves only that installation was requested. The server's latest SDK launch report proves a build ran on one of the member's devices at an earlier time, not that it remains installed here. Requests and reports stay in separate history, with their times and provenance. The website continues to list server reports, not this iPhone's inventory; its update flags and the server's `CallerAppState` remain unchanged.
- **Exact local observation.** An independent read-only hotd0g adapter attempts installed-bundle enumeration and reads only each relevant bundle's `Info.plist` and `embedded.mobileprovision`. It matches both `CFBundleIdentifier` and the provisioning profile's team identifier to the catalog app, and reads `CFBundleShortVersionString` and `CFBundleVersion` verbatim. It can identify installed SDK and non-SDK apps before they launch, or establish Not installed after a complete successful inventory with no matching bundle. A matching bundle ID signed by another team is a different-team copy, never this app's installed build. Missing profiles, duplicate matches, malformed required metadata, incomplete enumeration, denied paths, or unsupported iOS behavior give Unknown for affected apps and allow positive scheme fallback. An unresolved exact-inventory candidate prevents a negative scheme query from establishing Not installed.
- **Restricted access and failure.** The hotd0g reader is independent of hotd0g and Facet GPL code and is read-only even if it obtains a broad sandbox extension. It reads no user documents or other apps' data containers, makes no writes, and retains no sandbox token. It releases resources on failure. Compatibility with particular iOS 27.x builds and access to installed bundle containers require physical-device validation; a failed exact read does not turn into a false absence.
- **Scheme capability.** Each inspected IPA records the computed scheme when enabled, or null when disabled, and a `presenceSchemeInspectedAt` timestamp in either case. No timestamp means the artifact has not been inspected. The catalog app's `presenceScheme` is the current artifact's enabled scheme or null; `allReleasesHavePresenceScheme` is true only if at least one retained release exists and every retained release was inspected and enabled it, whether or not one is current; it is false with no retained releases. A re-sign re-inspects the IPA and preserves version/build; re-uploading identical bytes is idempotent and does not backfill older inspection metadata. Neither a request nor a server report changes this capability.
- **Scheme presence.** When the current enabled scheme is declared in this pkg build, `canOpenURL` returning true establishes Installed with unknown build and offers Open. Open launches `<scheme>://` without credentials or parameters. A query reveals no version, build, or signing team. The URL handler is accepted within the operator-controlled-app trust boundary: the scheme is publicly computable and a different app can register it. When the accessible catalog contains the same bundle ID under different teams, the scheme result is Unknown for both; exact metadata must disambiguate them. A false result establishes Not installed only if the scheme was declared, `allReleasesHavePresenceScheme` is true, and exact inventory found no unresolved candidate. Otherwise it remains Unknown, including for a possible pre-scheme copy after a rollback. An undeclared or cap-excluded scheme cannot establish absence. With no exact read and no usable scheme, state is Unknown even when request or launch history exists.
- **Last ran evidence.** On every activation, including return from the background, the SDK writes a new local launch record when it knows a server origin from `pinnedOrigin` or a readable shared update credential. The record has a fresh random ID, origin, team, bundle ID, version, build, launch time, and registered scheme or null. The nonsynchronizing, this-device-only generic-password record uses the existing shared keychain group, keyed by origin and hashed bundle identity. It contains no credential and grants no operation; apps already trusted with the group can read or write it. The SDK writes it even with `reportsLaunches: false`, which controls network reports only. pkg remembers the record ID at a successful positive scheme observation and accepts a different ID only with matching origin, team, and bundle ID, shown as **Last ran** with that version and build. Last ran says the build ran here after pkg found the app, never that it is installed now: another build with the same bundle ID and scheme can replace it after that launch, and pkg cannot detect the replacement until it runs. Update availability for Last ran evidence is therefore Unknown whatever the numbers, so a replacement leaves no stale Update or Reinstall claim. A record already there at observation time shows no build, and an aggregate server report never becomes local evidence. Without a known origin, no local record is written; presence remains observable but build stays Unknown.
- **Refresh and privacy.** pkg observes on activation, on manual refresh, and for a bounded retry period after installation handoff until state changes or the budget expires. The handoff does not itself change local presence. A failed refresh leaves the prior observation identified by its time rather than presenting it as fresh. A failed catalog refresh leaves that observation identified by time and update availability Unknown until current release metadata returns. Observations live only in memory for the active connection and are discarded at sign-out or server switch; pkg sends no local presence, installed version/build, inventory, or device identifier to the server for this feature.
- **Local comparison and actions.** Only with an exact installed build read from the bundle does pkg compare version then build numerically against the current artifact, treating equivalent numeric components as equal. A newer available current artifact gets update notifications, an Updates-tab entry, a badge, and Update action. An equivalent artifact offers Reinstall; an older current artifact gets no update badge and offers Install with downgrade context and the warning that older builds may not work with newer app data. Not installed offers Install. Installed with unknown build or only Last ran evidence offers Install without a reinstall, upgrade, or downgrade claim. Invalid numeric strings, unknown build evidence, and Last ran evidence leave update availability Unknown. Existing installability rules and an active handoff take precedence. This comparison stays local and works equally for server-published and external installed builds. Publication remains forward-only; making an older retained build current does not make it an update. Existing push notifications for new publication remain unchanged.

## Installation handoff

1. The person taps Install for an installable build.
2. pkg requests a grant (`POST /api/artifacts/{artifactId}/installation-grants`) and receives an `itms-services` URL and its expiry.
3. pkg hands that URL to iOS. If iOS opens it, pkg shows **Installation requested** and tells the person to confirm in the iOS prompt and watch the Home Screen. Requested is the immediate handoff action state, never a claim that the build is installed. On returning, pkg refreshes local observation for a bounded period; only a successful local observation changes current presence or build. A bundle read says a build is installed; only a launch report says a build ran.

Recovery, without ever deleting the existing app:

- **No handler.** If iOS cannot open the `itms-services` URL, pkg says that this iPhone couldn't open the installation request and that Screen Time's Installing Apps restriction may be blocking app installation.
- **Expired grant.** If the grant expired before the handoff, or iOS reports that it cannot download the app, the person requests installation again; each request creates a new grant.
- **Expired profile or withdrawn build.** If the server refuses the grant because the build is no longer available, pkg refreshes the app and shows why.
- **Unregistered device.** If iOS says it cannot install the app, pkg explains that the build's profile probably does not include this iPhone.

## Profile

The profile shows the member's name and image, or their initials when there is no image. The person can change the name, choose a photo from the camera or the photo library, crop it to a square, or remove it. pkg uploads the square as JPEG, at most 1024 by 1024 pixels and 2,000,000 bytes, with the photo's orientation drawn into its pixels and no other metadata (`PUT /api/me/image`). It lowers JPEG quality until the image fits, and refuses rather than uploads an image it cannot fit.

## pkg's own updates

pkg embeds `PkgAppUpdates`, configured with the shared group, so it learns about its own newer builds the same way any SDK app does, using the item pkg itself keeps. Settings shows the available build and installs it through the same handoff as any other app; pkg also appears in its own catalog.

## Acknowledgements

The Account sheet opens Acknowledgements: pkg's license and the repository's `THIRD_PARTY_NOTICES.md`, both copied into the app bundle at build time, which reproduce the notices of the Swift packages linked into the app.

## Sample apps

`UpdatesSample` embeds `PkgAppUpdates`, keeps a short saved note, and shows the SDK's update state. `PlainSample` is the same app without the SDK. Both exist only for device evidence: signed by pkg's team, published to a test server, and updated through pkg (and, for `UpdatesSample`, through itself) to show that saved data survives an update. Neither is shipped.

## Development

| Command                 | Does                                                                                     |
| ----------------------- | ---------------------------------------------------------------------------------------- |
| `mise run ios:generate` | Generates the OpenAPI client and the Xcode workspace (`apps/apple/Pkg.xcworkspace`).     |
| `mise run ios:test:app` | PkgApp package and app tests on the iOS 27.0 (24A434) and newest pinned 27.x simulators. |
| `mise run ios:build`    | Builds pkg and both sample apps for a device without signing.                            |

Tests never touch a real server, Apple account, or the person's keychain items outside the test host.
