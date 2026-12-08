---
id: proposal.0008
title: Personal App Store
authors: [Mark Malstrom]
status: draft
pull-request: https://github.com/gotpkg/pkg/pull/19
issues: []
supersedes: []
---

# Personal App Store

## Summary

Add a private, self-hosted iOS app store to pkg: a native app, an authenticated website, and a portable TypeScript service for Workers or Node/Docker. The CLI builds, signs, and publishes apps. Members install signed builds over HTTPS. An optional Swift SDK lets apps offer their own updates.

## Motivation

Mark installed Boxie on a relative's registered iPhone through Xcode. Sharing the next build should not require another cable connection, a running Mac at download time, a VPN, or an App Store submission. A recipient needs one place to find available apps, understand their signing limits, and request installation.

Mark's roommate's Tailstore design already describes the useful workflow: archive on a Mac, package the signed app, publish a catalog and installation manifest, then notify the phone. Its Tailscale network supplies access control and its Mac supplies hosting. pkg should offer that workflow through an authenticated internet service that others can deploy under their own domain and Apple developer account.

Workers and Docker are both complete deployment choices. Authentication, catalog behavior, and the native app must not depend on which one an operator chooses.

Mark also wants each of his apps to take part in its own updates: notice a newer build while open, offer it in place, request installation, and report the build that is actually running. Kyle Hughes's InternalAppUpdates demonstrates that behavior for statically hosted builds. Other operators may not want to add code to their apps, so the store must remain complete for apps that never embed an SDK.

## Domain grounding

### Established context

- Apple's [registered-device distribution](https://developer.apple.com/documentation/xcode/distributing-apps-to-your-development-devices) requires signing and a provisioning profile covering the destination devices. The [device quota](https://developer.apple.com/help/account/devices/devices-overview/) is 100 per product family per membership year; disabling a device does not restore a slot. [Program agreement section 7.3](https://developer.apple.com/support/terms/apple-developer-program-license-agreement/) limits this distribution to registered devices of the developer and affiliated people. An authenticated account alone cannot make an IPA installable.
- Xcode's [distribution options](https://help.apple.com/xcode/mac/current/en.lproj/devde46df08a.html) include an over-the-air manifest for development and ad hoc exports. Apple's [wireless distribution guide](https://support.apple.com/guide/deployment/distribute-proprietary-in-house-apps-depce7cefc4d/web) describes HTTPS manifests and `itms-services`, but its primary example is enterprise distribution. Development-signed OTA needs direct device validation for this product.
- [Provisioning profiles](https://developer.apple.com/documentation/technotes/tn3125-inside-code-signing-provisioning-profiles) constrain identity, entitlements, devices, and expiry. Rebuilding does not necessarily renew a reused profile. pkg must read the embedded expiry rather than promise another year with each upload. Changing signing identity or CloudKit environment can change access to existing data.
- [`canOpenURL`](https://developer.apple.com/documentation/uikit/uiapplication/canopenurl(_:)) reports whether a URL handler exists. It does not report another app's installed build or the success of an installation. A requested installation is distinct from an installed app. This proposal uses no private installed-app inventory API and no MDM.
- Better Auth supports [passkeys](https://better-auth.com/docs/plugins/passkey), [magic links](https://better-auth.com/docs/plugins/magic-link), and [username/password](https://better-auth.com/docs/plugins/username) with [TOTP](https://better-auth.com/docs/plugins/2fa). Its default second-factor challenge covers credential sign-in, not passkeys or magic links; trusted-device bypass and optional enrollment would weaken a requirement that password sign-in always use TOTP.
- Apple's [`ASWebAuthenticationSession`](https://developer.apple.com/documentation/authenticationservices/aswebauthenticationsession) accepts a runtime-selected website. Native passkey APIs and universal links instead need signed associated-domain configuration. Better Auth's [OAuth provider](https://better-auth.com/docs/plugins/oauth-provider) supplies public-client authorization-code flow with PKCE, exact redirect matching, issuer identification, and refresh-token rotation.
- [APNs requires HTTP/2 and TLS](https://developer.apple.com/documentation/usernotifications/setting-up-a-remote-notification-server). Cloudflare lists [`node:http2` as a nonfunctional stub](https://developers.cloudflare.com/workers/runtime-apis/nodejs/); [workerd issue 4841](https://github.com/cloudflare/workerd/issues/4841) contains mixed production-fetch reports. [Cloudflare Containers](https://developers.cloudflare.com/containers/) run a full Node runtime alongside Workers and require Workers Paid. The human selected a bundled Container for this transport.
- Apple's [keychain access groups](https://developer.apple.com/documentation/security/sharing-access-to-keychain-items-among-a-collection-of-apps) let apps signed by one development team share keychain items without user interaction. Any app in a group can read every item in it; apps from another team cannot join. A server cannot learn the calling bundle identifier from a shared bearer credential.
- Apple's [Xcode requirements](https://developer.apple.com/xcode/system-requirements/) list Xcode 27.2, the version installed on this Mac, as building for iOS 15 through 27 and running Simulator and on-device debugging for iOS 17 and later. One toolchain therefore covers every version this proposal supports. Apple's major versions went from 18 to 26, so iOS 17 and later means majors 17, 18, 26, and 27. iOS cannot be downgraded on a device, so a phone already past 27.0 cannot test 27.0.

### Relevant constraints and principles

The service controls who may see or download a build. Apple controls which devices may install and run it. These are separate permissions. An account, a registered Apple device, and an APNs token are also separate identities; knowing an APNs token does not establish a device's provisioning eligibility.

A logical app has a bundle identifier and signing-team identity. A release has an app version and build number, and each equivalent version/build pair maps to exactly one immutable artifact, the signed IPA identified by its digest. Reprovisioning therefore needs a higher build number. A download grant authorizes access to one artifact. A launch report from the optional SDK is evidence that a build ran in one app installation; apps without the SDK provide no such evidence. Nothing else represents an observed installation.

The iOS installer must be able to fetch the manifest and IPA without the browser or native client's session headers. The Boxie discussion reports that the system downloader does not carry Safari's cookies. Treat that as a compatibility constraint to test, not as an Apple-documented cookie guarantee: use short-lived download capabilities even when the website requires login.

### Quality bar

Private catalogs and artifacts remain protected on both runtimes. A failed upload never becomes a published build. Large IPAs stream without whole-file buffering. A recipient can bootstrap pkg from the website, connect it to that same service, authenticate, request another app, and receive an update notification. An app without the SDK keeps every store behavior; an app with it can offer its own update without opening pkg. Every state shown to the recipient corresponds to evidence the client actually has.

### Remaining uncertainty

The prior Boxie session verified archive creation and a signed IPA containing the registered phone, but did not perform OTA installation. Before building the complete interface, implementation must exercise development-signed installation, same-app replacement, profile expiry handling, and all three login methods on a physical registered iPhone. Test passkeys and magic links through the native browser-authentication flow at a domain absent from the app's associated domains. Also test that a separately installed SDK app reads pkg's shared credential and completes an in-app update. A simulator or a successful HTTP response cannot close these risks. If this fails, return to proposal review rather than substitute TestFlight, public artifacts, or a hard-coded service domain.

## Existing baseline

The current [vision](../VISION.md), [README](../README.md), and [Rust API contract](../crates/pkg-core/src/lib.rs) describe a mise-backed desktop CLI and reusable library. The public [website contract](../README.md#website) describes `gotpkg.dev`, including its installer routing. Preserve those contracts outside the explicit store additions.

The private design reference is `~/Developer/Notes/specs/PERSONAL-APP-STORE.md`, supplied by Mark's roommate. The [Boxie installation discussion](sesh:session/a6c085da-3b44-45dc-a183-18ecc9fba66b) adapts it to authenticated HTTPS hosting. Preserve local signing, OTA manifests, build history, website bootstrap, and opt-in notifications. Replace Tailscale membership with application authentication and replace the Mac file server with either deployment described here. Do not carry forward a claim that a download proves installation or that every build renews its profile.

Use the supplied templates at [agentic-projects revision 6fa2c23](https://github.com/markmals/agentic-projects/tree/6fa2c23ec24452753e65efd620d702ee81052716): [cloudflare-server](https://github.com/markmals/agentic-projects/tree/6fa2c23ec24452753e65efd620d702ee81052716/cloudflare-server), [web-utility](https://github.com/markmals/agentic-projects/tree/6fa2c23ec24452753e65efd620d702ee81052716/web-utility), [apple-utility](https://github.com/markmals/agentic-projects/tree/6fa2c23ec24452753e65efd620d702ee81052716/apple-utility), and [Sprinkles Stack](https://github.com/markmals/agentic-projects/blob/6fa2c23ec24452753e65efd620d702ee81052716/sprinkles-stack.md). Their checked-out main-branch versions, rather than the separate Effect experiment, establish this baseline. The server template has open passkey enrollment and synthetic email addresses; those sample choices do not satisfy this private store. The Apple template has no OTA release channel, service connection, or push registration.

[InternalAppUpdates](https://github.com/kylehughes/InternalAppUpdates) (MIT) is the baseline for app-level updates. Preserve its observable lifecycle: checks only while active, coalesced checks, cancellation that discards stale results, eligibility rechecks immediately before handoff, at most one automatic prompt per release with manual retry, a bounded and strictly validated response, numeric version/build ordering, no reuse of a version/build pair for different bytes, and the rule that a URL handoff is not an installation. Its static feed carries stable manifest URLs that the installer can fetch without credentials, and its Python publisher and Tailscale server duplicate pkg's publishing and hosting. Those do not fit a private store with expiring grants. Its README also records that no human has reviewed its source, so it informs this design but is not a dependency.

## Proposed solution

One pkg repository ships the CLI, iOS client, web app, service, and container images. Each operator runs one private store, with one public HTTPS origin for its website and API. Mark's instance is `https://pkg.malstrom.me`.

```text
Mac or CI -> pkg store publish -> private artifact and catalog -> notification
Recipient -> authenticated website -> install pkg -> connect and sign in
pkg or website -> artifact-scoped grant -> iOS installation confirmation
SDK app -> pkg's shared update credential -> update check -> grant -> launch report
```

The web app and service share TypeScript code across Workers and Node. Cloudflare supplies D1, private R2 storage, scheduling, and a small Container for APNs. Docker supplies SQLite, persistent file storage, and the same Node APNs sender within its server process. An S3-compatible storage adapter is available to Docker operators who prefer object storage.

The native application is the same product and source for every operator. Its service URL is runtime configuration. Apple signing remains operator-specific: there is no universally installable IPA for arbitrary unregistered phones, and no Apple signing key is shipped in an image or public release.

An app opts into self-updates by embedding the `PkgAppUpdates` Swift package. Nothing in publishing, the catalog, the website, or pkg requires it. Apps that embed it check the store, offer and request their own updates, and report their running build, using a limited credential that pkg shares with apps signed by the same Apple team.

## Detailed design

### Current sources and new contract homes

- [VISION.md](../VISION.md): add private registered-device app distribution as a product surface. Narrow the existing mise-ownership and no-database principles to the desktop package operations they govern. Replace the current exclusion of native apps with this iOS client. Keep existing package-manager non-goals.
- [README.md](../README.md) and [PRODUCT.md](../PRODUCT.md): distinguish the desktop package manager, public marketing/docs website, and self-hosted personal store. State signing and account requirements without advertising an unrestricted alternative marketplace. `gotpkg.dev` and its installer routes remain public and unchanged.
- [crates/pkg-core/src/lib.rs](../crates/pkg-core/src/lib.rs) and the [command registry](../crates/pkg/src/registry.rs): add typed store operations and registry-declared `pkg store` commands without routing IPA publication through mise. Regenerate [the CLI reference](../crates/pkg/docs/cli.md); add store reference prose to the CLI's documentation catalog. Existing command output and behavior stay unchanged.
- New `services/api/openapi.json` owns store operations, errors, pagination, upload and download contracts. Its canonical document includes the supported Better Auth endpoints. New `services/api/README.md` owns authorization, artifact publication, notification semantics, and deployment invariants that cannot be expressed in OpenAPI. Drizzle schemas and migrations own persisted constraints.
- New `apps/apple/README.md` owns native connection, sign-in, notification, installation-handoff, and shared-update-credential behavior. New `apps/web/README.md` owns the authenticated web workflows. New `packages/apple/PkgAppUpdates/README.md` and its DocC catalog own the SDK's public API and lifecycle contract; the `/api/updates/v1` operations in `services/api/openapi.json` own its wire contract. New `guides/personal-app-store.md`, `guides/publishing-ios-apps.md`, and `guides/adding-in-app-updates.md` teach deployment, recipient onboarding, publishing, and SDK adoption from these contracts; write them before implementation, not from finished code.
- [mise.toml](../mise.toml), [hk.pkl](../hk.pkl), [knope.toml](../knope.toml), [.env.schema](../.env.schema), and [.github/workflows](../.github/workflows): integrate the new targets, checks, secrets, images, and deployments. These are implementation deltas, not changes made while this proposal is a draft.

### Repository and runtime boundaries

Follow the templates' composition layout: `apps/web/` contains the TanStack Start app, `services/api/` contains the Hono/OpenAPI server, `packages/store-core/` contains portable TypeScript domain operations, and `apps/server/` contains the Node harness and reusable Node APNs sender. Workers composition belongs to the web app's Worker entry. `apps/apple/` and `packages/apple/` follow the Apple template's Tuist shell and feature-package layout. The SDK lives in `packages/apple/PkgAppUpdates/`; a repository-root `Package.swift` exposes only its library product so other apps can depend on `github.com/gotpkg/pkg` through Swift Package Manager.

Use React, TanStack Router/Start/Query, React Aria, Tailwind, Zod, Hono, Hey API, Drizzle, and Better Auth from the standard stack. Swift uses UIKit/Cider composition with SwiftUI content, Observation, Swift Concurrency, URLSession, and Swift OpenAPI Generator. pkg's deployment target is iOS 27.0, as in the supplied template; [Supported iOS versions](#supported-ios-versions) defines the tested range. Do not add a macOS app merely because the template contains one.

The core owns catalog rules, publication transitions, download grants, permissions, and notification jobs. It takes explicit persistence, artifact-storage, clock, and notification-delivery dependencies. It imports neither `cloudflare:*` nor Node runtime modules and reads no ambient environment. The shared API composes core operations and Better Auth; runtime adapters own D1 versus SQLite, R2 versus filesystem/S3, server startup, and scheduling. Keep application behavior in shared code rather than duplicate Worker and Node routes.

The web server mounts `/api` and `/dl` before handing page requests to TanStack Start. SSR and browser clients use the same contract and origin; native and Rust clients are generated from the canonical OpenAPI document. Stream binary requests at the transport boundary rather than converting them into generated-client byte arrays. Use one root pnpm workspace and lockfile for these TypeScript members and the existing `site/`, preserving the site's resolved dependencies and behavior during the move.

Use [Remix `node-fetch-server`](https://github.com/remix-run/remix/tree/main/packages/node-fetch-server) for the Node Request/Response bridge and its file-storage utilities where they meet the streaming contract. [Remix `file-storage-s3`](https://github.com/remix-run/remix/tree/main/packages/file-storage-s3) supports streaming writes, but its inspected `get()` buffers the entire object; it must not serve IPA downloads. Ranged R2 reads use the binding, filesystem reads use lazy streams, and S3 reads use signed streaming GET/HEAD requests. Supplement the package only at the missing range/multipart boundary, using its underlying `aws4fetch` signing rather than implementing SigV4.

[Pitlane packages](https://github.com/pitlane-tools/pitlane/tree/main/packages) are the next source for genuine gaps. Their Remix UI and data-table packages do not replace TanStack or Drizzle. `vite-plugin-fetch-server` is useful only for a standalone development Fetch entry; omit it where TanStack or Cloudflare already owns that entry. Do not introduce a second asset pipeline beside TanStack's. Pin compatible published packages and keep Better Auth's plugins on the same version; upgrading the unrelated template stack is outside this change.

### Private membership and authentication

Each store has its own accounts and sessions. Enrollment is invitation-only. Operators configure the initial administrator's email before first startup; only proof of that mailbox through a short-lived bootstrap link activates the account. There is no first-visitor-wins registration. Administrators invite or disable members and grant administrator access. All active members can browse and request every published app in that store. Administrators alone publish, withdraw builds, manage membership, and issue scoped automation credentials. Per-app audiences and public signup are outside this proposal.

Accounts have verified, deliverable email addresses. They may use any of the three chosen sign-in methods:

| Method                | Required behavior                                                                                                                                                                                                                                                                                           |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Passkey               | Complete a WebAuthn ceremony for the configured store RP ID. Registration requires an accepted invitation or a recently authenticated account.                                                                                                                                                              |
| Magic link            | Deliver a short-lived, single-use link to the verified address through Better Auth. Disable automatic signup and arbitrary callback destinations. A consumed, expired, or superseded link cannot create a session.                                                                                          |
| Username and password | Require verified TOTP enrollment and a valid TOTP at each new password sign-in. No trusted-device bypass, email-code second-factor substitution, or usable session while enrollment/challenge is pending. Apply the same rule to any enabled email/password endpoint so username checks cannot be bypassed. |

Passkeys and magic links are independent alternatives to password plus TOTP. TOTP is mandatory for password authentication, not an extra factor on the other two methods. Consequently, email access is an authentication capability; describe that tradeoff in onboarding and recovery documentation.

Adding a password requires first completing TOTP enrollment. Disabling or replacing TOTP makes password sign-in unavailable until a new authenticator is verified. Password reset revokes existing sessions and does not disable or satisfy TOTP. Recovery uses a pre-enrolled passkey or magic-link authentication; a TOTP backup code must not quietly become a normal password-login bypass. Credential changes require recent authentication and revoke affected sessions. If every administrator loses access, an explicit operator recovery task, available only with deployment/database administration credentials, revokes the selected account's credentials and reissues enrollment to the operator-configured verified mailbox. It has a dry-run and audit receipt; there is no unauthenticated HTTP recovery route.

Use Better Auth's database-backed verification, rate limits, and sessions on both deployments. Neither an isolate-local map nor eventually consistent KV is sufficient for single-use tokens or shared throttling. Invitation acceptance and magic-link redemption must be atomic under concurrent requests. Login responses do not reveal whether an unrecognized address is a member. Configure Resend delivery through the standard stack's fetch-based email adapter for both runtimes; email credentials and sender identity are deployment configuration. Failed delivery is observable to the operator without logging a usable link.

Browser sessions use Secure, HttpOnly cookies and same-origin CSRF protection. The public origin, RP ID, allowed callback URIs, and trusted proxy behavior come from validated configuration, never arbitrary request headers. The template's open enrollment, synthetic emails, and request-derived RP configuration are replaced for this application. Login pages, required protocol discovery, and minimal health metadata are reachable before sign-in; catalog contents, app artwork, build metadata, and downloads are protected.

### Native and CLI sessions

The iOS app accepts a store HTTPS origin, shows which service it will trust, and persists that nonsecret choice. It has one active connection at a time and can switch to another store without rebuilding. A website connection link carries only the service origin and a protocol version, never credentials. Unsolicited links cannot silently switch the active store. Manual URL entry remains available when a browser cannot hand a link to the app.

Use Better Auth's OAuth provider with a preconfigured public native client, authorization code, PKCE S256, `state`, exact callback matching, issuer validation, and an API resource audience. Keep dynamic client registration disabled. iOS uses `ASWebAuthenticationSession` for all three login methods at the selected service. This avoids native passkeys' per-domain entitlement requirement and keeps a single authentication flow across deployments. Use a fixed pkg callback scheme across builds; bundle/team configuration remains independent. A magic link opened from Mail must continue the original authorization request and return only its one-time PKCE-bound code; test this cross-browser handoff explicitly. Retain pending authorization state securely across app suspension, reject callbacks without a matching pending request, and require the recipient to approve the requesting client before issuing its code. Never place a session or refresh token in a callback URL.

The native app stores credentials in Keychain, namespaced by service and account. Refresh-token rotation and server-side membership checks apply to API access. Logging out revokes that client's credentials and its shared update credential, removes the shared update item, unregisters its push subscription, and clears its private catalog cache. A store switch never forwards tokens, cookies, or cached private content to the new origin, and replaces the shared update item only after the new connection is authenticated. Token validation includes current membership and revocation, not just a JWT signature.

If a device is offline during logout or a store switch, remove local credentials and private cached content immediately and report that remote revocation/unsubscription could not be confirmed. An old generic notification must not reactivate the previous connection or disclose its catalog.

The CLI uses the same hosted login in the system browser with a registered loopback redirect and PKCE. Its credentials live in the platform credential store, with only nonsecret connection details in pkg's platform-standard configuration directory. If secure storage is unavailable, explain how to supply an automation credential through the environment; do not fall back to plaintext tokens. Automation uses separately revocable, expiring credentials scoped to publishing, optionally restricted to particular apps. Neither CLI output mode prints credentials.

### Catalog, publication, and installation

Members can find apps, inspect descriptions and release notes, see version/build numbers, minimum OS, publication time, artifact size, signing mode, and actual provisioning expiry. They can select the current build or inspect retained build history. Withdrawn and expired artifacts are not offered for new installation. Retaining history does not promise that every older build can safely replace newer app data.

An application is identified within the store by signing-team identity and bundle identifier. Version and build are release metadata, not a unique file key. The store refuses a different artifact for an equivalent version/build pair of the same app, including after withdrawal; `pkg store publish` checks this before upload and tells the publisher to increment `CFBundleVersion`. Version and build values have one to three numeric components, compared version first, with missing components treated as zero. Normal publication selects the new artifact as current, with the previously observed current artifact ID as a compare-and-set precondition. A concurrent change returns a conflict and leaves the upload staged, with no publication or notification, until the publisher explicitly retries against the new state. Timestamps and lexical version sorting never decide the winner. Publishing bytes already present with identical metadata returns the existing artifact without changing the current selection or sending a duplicate notification. Reusing an idempotency key for different content is a conflict.

Publishing stages the IPA privately, validates archive structure and metadata, and only then makes a complete immutable artifact visible. Parse the actual `Info.plist` and embedded profile rather than trusting a filename or client-supplied bundle ID. Refuse unsigned/simulator artifacts, missing required metadata, expired profiles, unsafe archive entries, and mismatched declared metadata. Set bounds on ZIP entry count and expanded metadata size; do not extract arbitrary upload paths. Store the digest, signing team, supported devices/OS, signing mode, entitlements relevant to compatibility, and expiry. Raw provisioning device lists are administrator-only. Server-side structural checks do not claim to replace Apple's signature or entitlement validation.

Uploads use bounded, resumable multipart requests so an IPA larger than the Worker's request-body limit still works. The server reports accepted part size and total limit before transfer. Identical part retries are safe; conflicting part content, missing parts, incorrect length, or digest mismatch prevent publication. Finalization is idempotent. Runtime storage adapters provide multipart persistence and streaming/ranged reads without whole-IPA copies. Abandoned uploads expire, and cleanup cannot delete a finalized artifact. Publication plus its notification-outbox entry is atomic in the database; storage failure leaves no published record, and database failure leaves only a removable private orphan.

After authenticating, a recipient requests an installation grant for a specific published artifact. The service returns an `itms-services` URL whose HTTPS manifest and IPA URLs contain the same opaque, artifact-scoped capability under `/dl/<token>/`. Default lifetime is 15 minutes. Persist only its hash. Permit GET, HEAD, and repeat/range requests until expiry; a one-use token would break installer retries. A grant authorizes no catalog listing, arbitrary object key, upload, or account action. Resolve manifests from trusted stored metadata and XML-escape every value.

The `/dl` routes validate the capability directly rather than require the browser session, and return a file/error rather than a login redirect. Validate membership, artifact availability, and expiry on each new request. Disablement or withdrawal denies subsequent requests; a stream already in progress or an IPA already downloaded cannot be recalled. Avoid IP or user-agent binding because the system downloader can differ from the client that requested installation.

Implement GET/HEAD, content length, single byte ranges with 206, and unsatisfiable ranges with 416 on every storage backend. A valid unsupported multi-range request may be ignored and answered with a full 200 response; malformed ranges get a documented error. Immutable bytes have a digest-derived ETag. Authorization precedes all metadata responses, including HEAD and conditional requests. Serve private responses with `Cache-Control: private, no-store`; do not put capability routes in a shared CDN cache. Suppress token-bearing URLs from application logs, analytics, referrers, and error reports. Configure equivalent infrastructure logging protections and document the residual risk that anyone holding an unexpired link can download that artifact.

The website offers pkg's own operator-signed IPA through this same path after login. After installation, it offers a connection link back to this service; if the app is already present, that link configures it without another install. pkg itself appears in the catalog and can request its own newer build through the same system handoff. There is no public bootstrap exception for its IPA.

The website and native app can request installation and explain what the recipient must do in iOS. They report a handoff or request, never successful installation based on a link opening or server download. For an app that embeds the SDK, including pkg, a later launch report of the requested build lets the store show that the build ran. For any other app, the state remains requested. pkg cannot silently update or remove another app, or guarantee that a same-bundle-ID replacement preserves data across signing or CloudKit changes. For an unsupported browser, unavailable handler, expired profile, or expired grant, present a recovery path without deleting the existing app.

### Build, sign, and publish through pkg

Declare the new commands once in the existing registry. Text stays the default; JSON results and discovery remain complete. All mutations have `--dry-run`, stable errors, and receipts describing completed effects. Store commands are separate from mise package commands.

| Command                          | Contract                                                                                                                                                                  |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pkg store login <url>`          | Authenticate through the browser and save a service connection securely. Dry run validates the URL and local prerequisites without starting login or writing credentials. |
| `pkg store logout`               | Revoke the saved client credential, remove its local secret, and report any remote revocation failure without claiming it succeeded.                                      |
| `pkg store list`                 | Read the selected store's app catalog with explicit pagination and no installation side effects.                                                                          |
| `pkg store info <app>`           | Read releases and signing constraints; accept the service's stable app ID or an unambiguous bundle identifier.                                                            |
| `pkg store publish`              | Archive, sign, package, validate, and publish from an explicitly configured Xcode project on macOS.                                                                       |
| `pkg store publish --ipa <path>` | Publish an existing signed IPA without invoking Xcode; suitable for CI and non-macOS upload clients.                                                                      |

`--store <url>` overrides the selected connection without silently making it the default. Add its nonsecret context to `pkg context show`; that command remains local and credential-free. A project-local `pkg-store.toml` records workspace/project, scheme, Release configuration, signing team, export method, and optional explicit preparation command as an argument vector. CLI flags override configuration. Do not guess among multiple schemes or execute unconfigured project setup. `--ipa` is mutually exclusive with build inputs. Notes and an explicit artifact-selection precondition accompany publication.

Development signing is the default build mode for the Tailstore/Boxie workflow; an explicit ad hoc mode uses Xcode's corresponding export path. Signing happens on the Mac with the operator's account and existing keychain credentials. Never upload private signing keys to the store. Automatic provisioning updates require an explicit option and appear in the dry-run plan. Device registration and consumption of additional Apple device slots are separate operator actions, not an incidental effect of publishing.

Before uploading, the Mac path validates the signature and embedded profile, packages the signed app without changing its entitlements, and reads real version/build metadata. Existing-IPA publication performs the same portable structural checks, and reports when Apple signature verification could not run on that host. The service still validates the resulting bytes and metadata. Do not silently switch CloudKit environments or resign an incoming IPA.

A dry run reads configuration and available artifact metadata and may make authenticated read-only preflight requests. It builds nothing, registers no devices, updates no provisioning, creates no upload/session/grant, writes no configuration, and sends no notification. For a not-yet-built IPA, it reports that artifact identity and size are not yet known. Build and upload progress go to stderr; the final receipt identifies the app, release, digest, publication result, current-build selection, and notification state without embedding an installation capability.

Build errors leave the catalog unchanged. Upload retries reuse the staging operation; an uncertain finalization is resolved by idempotency lookup before trying again. A notification failure after publication is reported as a published build with pending/failed notification, so retrying does not rebuild or republish it. All subprocess execution stays in typed library adapters with explicit environment and working directory, not in CLI renderers.

### Update notifications

Recipients opt in to notifications and may unsubscribe. Register APNs tokens only for an authenticated account and active store connection. Bind each subscription to the account, client installation, pkg signing team and bundle ID/topic, and APNs environment. The environment comes from the signed pkg build's push configuration, not the signing mode of the app being advertised. Development and production tokens never share an APNs endpoint accidentally. A service whose APNs configuration cannot address the connected pkg build refuses that subscription with an explanation; catalog access and installation still work. Runtime service selection does not transfer APNs signing authority between unrelated operators.

A successful new publication queues notifications to opted-in active members. A durable outbox records per-recipient delivery attempts and retry state. Workers scheduling drains it through the private Container sender; Node drains the same job contract within the standalone server. Use leases and deduplication to survive concurrent drains and restarts. Retry transient APNs failures with bounded backoff, remove invalidated tokens, and expose permanent delivery failures to administrators. Delivery is at least once; an APNs acceptance is not proof that the phone displayed a notification.

The shared Node sender uses `node:http2`, token-based APNs authentication, reusable connections, and Apple's prescribed token rotation. The Cloudflare Container exposes only a private sender interface to the Worker, accepts no arbitrary upstream URL, and limits topics to the configured pkg app. Docker uses this sender in process, without an external relay. Neither deployment requires the publishing Mac to stay online.

Notifications contain a generic new-build alert and an opaque app/build reference, not download grants or authentication tokens. Opening one returns to pkg, authenticates if necessary, fetches current availability, and lets the person request installation. A revoked account, withdrawn build, or expired profile cannot be bypassed through an old notification. APNs is optional for a recipient; publishing remains usable when notification permission is denied.

### Optional in-app updates SDK

`PkgAppUpdates` is an opt-in Swift package for iOS 17 and later, built on Observation and Swift Concurrency, with no third-party dependencies. pkg embeds it for its own updates. Publishing never requires, injects, or detects it, and the store, website, pkg, and CLI behave the same for apps without it. SDK releases follow pkg's versioning and release notes; incompatible changes require a new major version and a new update-protocol version.

An app configures the SDK with its keychain access group, normally `$(AppIdentifierPrefix)dev.gotpkg.store.updates`, and may pin an expected store origin. Its bundle identifier, version, and build come from its own bundle. Missing keychain-sharing entitlement, an unreadable item, a pinned-origin mismatch, a signing team other than pkg's, or an app absent from the store each produce a distinct state the app can show; none is a crash.

While signed in, pkg keeps one shared update item in that group. It holds the store origin, update-protocol version, credential, and expiry, is readable after first unlock on this device only, and is never synchronized to iCloud Keychain. The credential is random and opaque. The server stores only its hash and binds it to the account, the pkg client installation, and the signing team configured for the operator's pkg build. It authorizes only update checks, installation grants for the current eligible artifact of an app signed by that team, and launch reports. It cannot list the catalog, read other members' data, change an account, publish, withdraw, or register push notifications. It expires after 30 days, and pkg renews it while active. After rotation, the previous credential stays valid for at most 24 hours. Logout, store switch, membership disablement, and administrator revocation revoke it. Deleting pkg does not delete a shared keychain item, so the credential stays usable until it expires or is revoked; when a reinstalled pkg signs in, it replaces the item and revokes the credential it found there.

Any app in the access group can read the item, and the bundle identifier in an SDK request is the app's claim rather than an authenticated identity. Adding an app to the group is therefore an operator trust decision, documented in the adoption guide. The SDK never presents the store's login itself. When the item is missing, expired, or revoked, it reports that pkg must connect and offers to open pkg, which then signs in or refreshes the item.

The SDK checks when the app becomes active, when the app asks, and at a configurable interval while active (default 15 minutes, minimum 60 seconds). It honors `Retry-After`, coalesces concurrent checks, cancels work on deactivation, and discards results that finish after their lifecycle ended. A check sends the app's team, bundle identifier, version, build, and OS version. The response is at most 256 KiB, contains no download URL, and states one outcome: up to date; a newer eligible release with its artifact ID, version, build, minimum OS, publication time, profile expiry, and notes; a newer release that is expired or needs a newer OS; or an unknown app. It also says whether the running build has been withdrawn. The SDK validates required fields and types, rejects duplicate members, and ignores unknown fields; changes that would break an older SDK use a new protocol path.

Installation is manual by default. When the app or person requests it, the SDK rechecks expiry, OS compatibility, and that the offer is still current. It then asks the server for a fresh grant for exactly that artifact and hands the resulting `itms-services` URL to iOS. The server refuses a grant for an artifact that is no longer current or eligible, and the SDK then refreshes its offer. Grants are created at request time, never during polling. In automatic mode, the SDK asks iOS to prompt at most once per store origin, bundle identifier, and artifact ID, persisted in the app's own defaults. It never prompts while inactive. Dismissal does not cause repeat prompts, and manual retry stays available. Before an automatic handoff, the SDK calls the app's optional preparation handler; if that handler fails or is cancelled, nothing is handed to iOS. A successful handoff means iOS accepted the URL, not that the app was installed.

Unless the app turns reporting off, the SDK sends a launch report the first time each process becomes active and when its build differs from the last report, then at most once a day. The report contains a random installation ID created in the app's own container, plus the team, bundle identifier, version, build, and OS version. The ID is regenerated after reinstallation. Offline reports keep only the newest pending report. The store keeps the latest report per account and installation, with first and last seen times. Members see their own installations; administrators see each member's latest reported build per app. Records unseen for 180 days, and all records of a removed member, are deleted, and members can delete their own. A report shows only that a build ran, not that data was preserved. The SDK also exposes the running build's embedded provisioning expiry when the bundle contains a readable profile. It never forces an update, exits the app, or deletes data.

Integration helpers supply actions, availability, and enabled state for SwiftUI and UIKit; the app owns copy and appearance. Injectable loaders, clocks, installation handlers, prompt stores, and credential sources make the lifecycle testable without a device.

### Supported iOS versions

pkg supports every public iOS release from 27.0.0 through the newest public 27.x release; betas and release candidates are not part of the range. Its deployment target is 27.0, so iOS refuses installation on anything older, and the website and catalog state that requirement before offering pkg. iOS 28 and later are not blocked, but they are unsupported until a later change verifies them.

The SDK supports every public release from iOS 17.0 through the newest public 27.x release, with a deployment target of 17.0. Apps that adopt it may target any version in that range.

Both build with the pinned Xcode's newest SDK. An API introduced after a target's deployment version is used only behind an availability check with a working path for older versions, and no availability diagnostic is suppressed. Behavior Apple changes within a supported major version, such as the zero default view layout margins in iOS 27.1, must not break any flow at either end of the range.

mise pins Xcode and the exact simulator runtime builds tested: iOS 27.0 (24A434) and the newest public 27.x for pkg and the SDK, plus the first and newest public releases of iOS 17, 18, and 26 for the SDK. Raising a pinned runtime is a reviewed change. A scheduled weekly workflow and every release workflow also download the newest public 27.x runtime Apple offers, even if it is newer than the pin, and run the pkg and SDK simulator tests on it. A failure there blocks the next pkg or SDK release until it is fixed and the pin is raised.

### Configuration and deployment as one product

Define a validated configuration schema shared by both deployments. Public configuration includes the canonical HTTPS origin, store name, supported protocol version, pkg app identity, and enabled storage mode. Private configuration includes auth secrets, bootstrap administrator, email delivery, storage credentials, and APNs credentials. Runtime configuration must not be compiled into browser bundles. Provision a runtime-selected origin in the native app rather than require a separate source fork for each host.

The Workers harness provisions the web/API Worker, D1, private R2 bucket, scheduled outbox processing, and private APNs Container as one deployment. R2 has no public bucket or `r2.dev` access. Node runs the same application with SQLite and a persistent artifact directory by default; optional S3 endpoint/bucket credentials select the streaming object-store adapter. SQLite migrations are the same logical schema as D1 and run before serving traffic. Require a persistent volume, run as a nonroot user, handle termination without abandoning acknowledged publication, and document SQLite's single-server deployment boundary.

Ship a Dockerfile, a versioned multi-architecture Linux image for amd64 and arm64 at `ghcr.io/gotpkg/pkg-store`, and a Compose example with persistent data and a TLS reverse proxy. A Node container can use local HTTP behind that trusted proxy, but the external installation/auth origin must be trusted HTTPS. Never trust forwarded host/protocol headers from arbitrary direct clients. Cloudflare is not an authentication dependency for Docker; Resend and APNs remain external services for the email and push functions the user selected.

Add prefixed Mise tasks for setup, generation, migrations, local development, the two builds, image packaging, deployment preview, and deployment. Root `setup`, `fmt`, and `check` compose them with the existing Rust and site tasks. Supply an example operator configuration and actionable validation errors rather than source-code edits. Do not ship Mark's domain, account identifiers, addresses, credentials, or Apple team as defaults in reusable examples.

Mark's deployment selects `https://pkg.malstrom.me` in the Cloudflare account holding `malstrom.me`; it neither replaces nor reuses the `gotpkg.dev` Worker's private resources. During implementation, discover the account and suitable credential through `op` without printing secret values. Use narrowly scoped deployment credentials, declare secrets in Varlock, and provision GitHub environment secrets with `gh` through stdin. Build jobs and pull-request code never receive production Cloudflare, email, auth, APNs, or Apple signing credentials.

A protected store-production GitHub environment deploys relevant approved pushes to `main` after their gates pass, using the exact checked build artifacts. Deploy migrations, private resources, Worker assets, and Container image coherently; record build identity and verify the canonical origin afterwards. Destructive migrations need an explicit operator procedure and backup, not an automatic rollback assumption. Keep production deployment disabled until the first approved cutover. CI images and Apple artifacts follow the existing Knope release authorization; signed personal IPAs stay private rather than become public GitHub attachments.

Backup and restore cover database state, immutable artifacts, and separately protected encryption/signing configuration. Restoring the same instance preserves identities; moving to a new public domain requires new passkey enrollment and client reconnection. Revoking credentials or shutting down the service cannot remove an already installed app. Include expiry, re-provisioning, storage exhaustion, and failed notification delivery in the operator guide.

### Verification contract

Derive tests from the new current contracts before implementation. Run the same authorization, catalog, upload, grants, and notification-state cases against D1/R2 in workerd and SQLite/filesystem in Node, with S3 adapter tests against an isolated compatible endpoint. Verify concurrent invitation/link redemption, password/TOTP bypass attempts, direct auth endpoints, reset/recovery, revoked sessions, cross-origin callbacks, stale refresh tokens, and attempts to reuse credentials across stores.

Exercise failed and duplicate finalization, refused version/build reuse with different bytes, concurrent current-build selection, interrupted multipart uploads, oversized metadata, traversal/ZIP-bomb input, HEAD/range/416 responses, grant replay during validity, expiry between requests, withdrawal, and notification retries after publication. Use small streams and low test limits to exercise large-file boundaries without large fixtures. Assert bounded streaming behavior rather than merely successful download length.

For the update protocol, verify that the shared credential cannot list the catalog, publish, register push, read other members' data, or obtain grants for another team's app or a noncurrent artifact. Verify rotation overlap, revocation on logout, store switch, and membership disablement, rate limits, launch-report authorization, and retention deletion. For the SDK, use Swift Testing to cover coalesced checks, caller cancellation, stale results after deactivation and reactivation, eligibility changes before handoff, one automatic prompt per release with manual retry, no prompt while inactive, oversized and malformed responses, unknown-field tolerance, every missing-credential state, origin pinning, and launch-report deduplication and retry.

Playwright exercises the same built web app on both runtime harnesses. Swift Testing covers service isolation, truthful handoff state, and the SDK lifecycle; simulator tests cover navigation and errors. CLI fixtures exercise text, JSON, discovery, errors, and dry-run side-effect snapshots without touching the real Apple account, mise configuration, or store. Add the generated-client and OpenAPI compatibility gates to the root check.

Every pull request runs pkg's unit and UI tests on the iOS 27.0 and pinned newest 27.x simulators, and the SDK's tests on the iOS 17.0 and pinned newest 27.x simulators. The release and weekly workflows run the SDK's tests on every pinned runtime and both suites on the newest public 27.x runtime. A test that passes on one end of the range and fails on the other fails the check.

Physical-device evidence remains mandatory for website bootstrap of pkg, passkey/magic-link/password-plus-TOTP sign-in, installation and update of a registered-device sample, and APNs delivery from both the Cloudflare Container and the standalone Node deployment. It also covers an SDK sample, signed by pkg's team and installed separately, reading pkg's shared item and updating itself over cellular with its saved data intact and a launch report recorded, and an app without the SDK installing and updating through pkg. Use a disposable sample for destructive/expiry cases and a backed-up Boxie build for the requested real workflow. Verify actual app launch and data preservation where claimed; do not infer them from upload, download, or APNs acceptance. `mise run check` and the final-revision CI gates must pass before implementation handoff.

Run the physical-device evidence on a registered iPhone with the newest public 27.x release. Use a device that is still on iOS 27.0 when one is available. If none is, the guides state that over-the-air installation and in-app updates on 27.0 are simulator-verified only. The same applies to the SDK on iOS 17, 18, and 26 when no registered device runs them, because the simulator cannot perform over-the-air installation.

## Compatibility

Existing mise-backed commands, Rust library operations, installer archives, `gotpkg.dev`, and its installer negotiation remain compatible. Store configuration and credentials are opt-in and separate from mise's declarations; `pkg sync` never tries to install iOS apps.

The new service has its own versioned API and additive compatibility checks so already installed pkg clients remain usable through server upgrades. The update protocol is versioned separately, and a store keeps serving each protocol version that a supported SDK release uses. The root TypeScript workspace migration preserves the existing website dependency graph. Adding a root `Package.swift` does not change Cargo, the CLI, or the website. Operators own their Apple signing identity, and profile or entitlement changes are disclosed rather than treated as ordinary byte replacements. The SDK is opt-in: apps without it need no change.

## Implications on adoption

Operators need a paid Apple Developer account and eligible registered devices, a publicly trusted HTTPS domain, email delivery credentials, and APNs credentials for notifications. Building/signing needs macOS and Xcode 27.2 or the later version the project pins; the server needs neither. Development-signed recipients need the relevant iOS development/trust setup. The native pkg client supports iOS 27.0.0 through the newest public 27.x release.

An app that adopts the SDK needs iOS 17 or later, the Swift package, and the keychain-sharing entitlement for pkg's update group, and it must be signed by the same team as pkg. Its first SDK-enabled build arrives through pkg, the website, or Xcode; a build without the SDK cannot gain in-app updates afterwards. Removing the SDK from a later build returns that app to updating through pkg.

Workers adoption includes a Paid plan, D1/R2 storage, and Container usage charges. Docker adoption includes persistent storage, HTTPS termination, backups, and access to email and APNs. Neither option requires Tailscale. Source code and reusable images follow pkg's MIT license; third-party notices remain intact. The store does not confer redistribution rights for uploaded apps.

A fresh operator can configure, deploy, sign pkg for their devices, publish it, and onboard a recipient using the supplied tasks and guides. Removing the deployment and revoking its credentials ends service access; installed apps remain subject to their existing Apple profiles and expiry.

## Scope

- The Swift iOS client and authenticated web catalog, including private website bootstrap and configurable service connection.
- The portable TypeScript core, shared API/authentication, Workers harness, Node/Docker harness, private storage, migrations, and operator setup.
- Passkeys, magic links, and username/password with mandatory TOTP; membership, secure client sessions, and scoped publishing credentials.
- CLI build/sign/package/publish and existing-IPA upload, immutable build history, installation grants, and opt-in APNs notifications on both deployments.
- The optional `PkgAppUpdates` SDK, pkg's shared update credential, the update protocol, launch reports, an SDK sample app, and the SDK adoption guide.
- Protected deployment automation for `pkg.malstrom.me`, public reusable container packaging, guides, and the cross-runtime/device verification needed to make those paths usable.

### Out of scope

- Apple-regulated public alternative marketplaces, MDM, enterprise-certificate sharing, arbitrary unregistered phones, and distribution of apps the operator has no right to distribute.
- Cloud signing, private-key hosting, automatic Apple device enrollment, and silent/background app installation or removal.
- A macOS/Android store client, a federated catalog, public signup, paid app commerce, per-app membership, or rewriting the desktop package manager in TypeScript.
- Installed-version tracking for apps without the SDK, guaranteed rollback of app data, and automated CloudKit environment migration.
- SDK use by apps signed by a team other than pkg's, a login inside SDK apps, SDK background checks or push notifications delivered to SDK apps, forced updates, and a macOS SDK.
- Adopting the SDK in Boxie and Mark's other app repositories; each is a change in that app's own repository.
- Replacing the public `gotpkg.dev` site or adopting the templates' unmerged Effect stack.

## Preview

- Repository shape: one multi-target repository with an existing Rust CLI and public site, plus the new service/web, native client, and container targets.
- Artifacts: an authenticated Workers preview with isolated D1/R2, email settings, auth secrets and APNs sender; the same revision's runnable Docker image behind trusted HTTPS; a signed pkg iOS build for registered review devices; and an installable CLI build.
- Access: only invited review accounts see catalogs and artifact downloads. Use a stable private preview origin for the review period so passkeys remain usable. Public health/login/protocol routes contain no private catalog data. Never bind a PR preview to production resources.
- Exercise: bootstrap pkg from the website, authenticate with each method, publish the sample from the CLI, receive a push, request installation, and switch the same native app between Workers and Docker. Publish an SDK sample, let it offer and request its own update, and confirm its launch report; confirm an app without the SDK still installs and updates through pkg. Repeat the relevant flow for Boxie with its signing/data constraints recorded.
- Cleanup: after human review, revoke preview sessions/grants/subscriptions and remove preview resources and signed review artifacts only with the required confirmation. Preserve production resources and device registrations. This proposal authorizes no deployment during drafting.

## Policies and decisions checked

None are recorded in `policies/` or `decisions/`; both contain only their index README. The current vision's native-app exclusion and global mise/no-state language conflict with the requested expansion and are explicitly revised above when this proposal is implemented. Existing desktop safety and command contracts remain binding.

Template sample choices are baseline implementation guidance, not new pkg policies. The human selected the three authentication alternatives, the full CLI publishing path, notifications, the Cloudflare Container sender, an optional in-app update SDK for pkg and opted-in apps, pkg's shared sign-in as the SDK's authorization, launch reporting, pkg's support range of iOS 27.0.0 through the newest 27.x, and iOS 17 and later for the SDK. No new policy or decision record is created by this draft.

## Future directions

A separate proposal could add other platform clients, per-app audiences, a per-app login so apps signed by other teams can use the SDK, or SDK-delivered push notifications. None is needed to deliver the private registered-device workflow here.

## Alternatives considered

- Tailscale-hosted Tailstore: already demonstrates local publishing and privacy through network membership, but requires network enrollment and an available host at installation time.
- Workers-only service or Cloudflare Access login: reduces initial deployment choices but does not meet independently self-hosted Node/Docker authentication and runtime requirements.
- Passkeys alone or email codes alone: simpler authentication, but the human chose passkeys, magic links, and username/password with mandatory TOTP. Use Better Auth's supported mechanisms rather than separate identity systems.
- TestFlight as the store: removes direct IPA hosting and device-list management, but changes the requested distribution workflow and retains Apple's processing and test-distribution constraints.
- Direct APNs `fetch` from Workers: less infrastructure, but relies on uncertain HTTP/2 behavior. The selected Container provides a real Node transport shared with Docker. An external managed push relay would add another vendor.
- A custom native auth-token exchange: smaller on paper but duplicates code issuance, PKCE, redirect validation, and refresh handling that Better Auth's OAuth provider already supplies.
- Separate repositories or separate Workers/Node implementations: make joint versioning, generated clients, and deployment setup harder while inviting behavior drift.
- Depending on InternalAppUpdates directly: reuses tested lifecycle code, but its feed must carry a manifest URL the installer can fetch, so a private store would mint a download grant on every poll. It also brings a Python publisher and static hosting that duplicate pkg, uses Combine rather than Observation, and has no human code review. pkg owns its SDK and keeps the library's lifecycle behavior instead.
- A login inside each SDK app: works across Apple teams, but asks people to sign in again in every app and needs a callback URL per app. The human chose pkg's shared sign-in.
- An update secret compiled into each build: needs no pkg install, but anyone holding the IPA could check for and download private builds.
- Requiring the SDK for every published app: simplifies installed-state reporting, but operators who do not want to change their apps could not use the store.

## Open questions

None blocking the draft. Physical-device OTA, native authentication handoff, and deployed push delivery are explicit implementation verification gates, not claims established by this proposal. The proposal remains `draft` until the human settles it and authorizes implementation.

## Acknowledgments

Mark's roommate's Tailstore design and `PERSONAL-APP-STORE.md` supplied the local signing, OTA catalog, bootstrap, and notification workflow. The Boxie installation session established the concrete registered-device use case and the short-lived download-capability requirement. Kyle Hughes's InternalAppUpdates supplied the in-app update lifecycle the SDK follows.
