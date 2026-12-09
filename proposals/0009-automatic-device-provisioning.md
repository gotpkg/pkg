---
id: proposal.0009
title: Automatic Device Provisioning and Local Re-Signing
authors: [Mark Malstrom]
status: draft
pull-request: https://github.com/gotpkg/pkg/pull/21
issues: []
supersedes: []
---

# Automatic Device Provisioning and Local Re-Signing

## Summary

Add over-the-air UDID enrollment on the pkg server website, automatic App Store Connect device registration and profile generation, signed outbound webhooks with a pending-work queue, and local macOS `pkg server resign` (one-shot, webhook, and polling) to re-sign existing builds without server-side signing keys.

## Motivation

Today, onboarding a new allow-listed member to `pkg server` requires manual back-and-forth out of band: the member must find and send their iPhone's UDID, the operator must register it in Apple Developer, and the operator must manually rebuild and republish `pkg` and every app the member should install (`guides/pkg-server.md`). Until a build's embedded provisioning profile includes the member's UDID, iOS rejects installation with an unhelpful integrity error, and neither the member nor the operator can see from the server which devices are covered by which current builds.

The operator also expects to publish most app builds from their Mac — often by asking an agent working in an app's repository — rather than from a cloud CI pipeline. Recompiling every already-uploaded app from source whenever a new allow-listed person joins is slow and requires checking out unrelated repositories, even though adding a registered device to an existing IPA requires only refreshing its embedded provisioning profiles and re-signing the bundle locally.

## Domain grounding

### Established context

- **Over-the-air UDID capture via Apple's Profile Service:** Apple's Over-the-Air Profile Delivery protocol defines a `Profile Service` configuration profile (`.mobileconfig`, served over HTTPS with `Content-Type: application/x-apple-aspen-config`) requesting `DeviceAttributes` such as `UDID`, `PRODUCT`, `VERSION`, and `DEVICE_NAME`, plus an optional `Challenge` string echoed back by iOS. After the user installs the temporary profile in iOS Settings, iOS sends an HTTPS `POST` carrying a DER-encoded CMS/PKCS#7 signed XML plist to the profile's `URL`. That `POST` comes from iOS Settings, not Safari, so it carries no browser session cookies. Responding with HTTP `301 Moved Permanently` exits profile installation without leaving a configuration profile on the device and returns the user to Safari at the `Location` URL; a `302` causes iOS to expect another profile and fail. (Established by Apple's Over-the-Air Profile Delivery and Configuration specification and widespread practitioner evidence; physical iOS 27 verification remains required.)
- **App Store Connect Devices and Profiles API:** Registering a device uses `POST https://api.appstoreconnect.apple.com/v1/devices` authenticated with a short-lived ES256 JWT signed by an App Store Connect API key (`.p8`, Key ID, Issuer ID). On newer Apple Developer Program memberships (or memberships renewed after a lapse), devices beyond the first 10 per platform enter `PROCESSING` status for 24–72 hours before becoming `ENABLED`; a `PROCESSING` device cannot be included in a provisioning profile until processing finishes. Apple caps registered devices at 100 per product family per membership year, and disabling a device does not restore a slot ([Devices overview](https://developer.apple.com/help/account/devices/devices-overview/)). Provisioning profiles have no `PATCH`/`PUT` endpoint: updating a profile's device list requires creating a new profile (`POST /v1/profiles`) using opaque App Store Connect resource IDs for the bundle ID, certificate(s), and `ENABLED` devices, and deleting the superseded profile (`DELETE /v1/profiles/{id}`).
- **Why existing IPAs must be re-signed:** Modern iOS does not install standalone `.mobileprovision` files over Safari (only via MDM or USB). Inside an `.ipa`, `codesign` hashes `embedded.mobileprovision` into `_CodeSignature/CodeResources` as a sealed resource and binds `CodeResources` into the Mach-O `LC_CODE_SIGNATURE` signed by the distribution/development private key ([TN3125](https://developer.apple.com/documentation/technotes/tn3125-inside-code-signing-provisioning-profiles)). Replacing `embedded.mobileprovision` without re-signing breaks the signature. However, re-signing does **not** require recompiling from source: replacing each bundle's `embedded.mobileprovision` and re-running macOS `codesign` (with `--generate-entitlement-der`) takes seconds.
- **Nested app extensions (`.appex`):** Repository evidence confirms `apps/apple/` includes a `NotificationService` app extension (`apps/apple/NotificationService`). Every `.appex` inside `PlugIns/` has its own bundle identifier and its own `embedded.mobileprovision` listing `ProvisionedDevices`. Re-signing must replace each extension's profile and re-sign nested extensions inside-out before signing the parent `.app`, preserving each binary's resolved entitlements (`codesign -d --entitlements - --xml`) rather than blindly substituting wildcard entitlements from a profile.
- **CMS and plist parsing already exist in `packages/server-core`:** Repository evidence shows `packages/server-core/src/ipa/cms.ts` already extracts CMS SignedData content and `packages/server-core/src/plist/` already parses XML/binary plists in portable TypeScript with zero native dependencies, and `artifacts.provisioned_devices` already stores every published artifact's `ProvisionedDevices` list.

### Relevant constraints and principles

- **No signing private keys on the server ([`VISION.md`](../VISION.md)):** The server never holds Apple Distribution or Apple Development signing certificates or private keys and never signs IPAs in the cloud. An App Store Connect API key registers devices and creates/downloads Apple-signed `.mobileprovision` files, which cannot sign code. Actual `codesign` execution stays strictly on the operator's Mac.
- **Separate identities:** A member account (`allow_list` / `user`), an enrolled physical Apple device (`UDID`), a `pkg` client installation ID (`client_installations`), and an APNs push token (`push_subscriptions`) are distinct identities and must never be conflated.
- **Separate states:** Capturing a device's UDID, registering it in App Store Connect (`pending_registration` → `processing` → `enabled`), and covering it in a specific build's `embedded.mobileprovision` are three separate facts. Coverage of an app's current build is **derived** from `artifacts.provisioned_devices`, never stored as a separate competing boolean.
- **Say only what is known ([`VISION.md`](../VISION.md)):** The website and API report the real Apple registration state and actual presence of a member's UDID in `pkg`'s current build rather than promising installation will succeed before the build includes the device.
- **Never touch operator-owned profiles:** When the server regenerates provisioning profiles through App Store Connect, it creates and replaces only profiles it owns under a dedicated `pkg-managed` naming convention, leaving Xcode-managed and hand-created profiles untouched.
- **Dual-runtime parity and additive API:** All server operations must run identically on Cloudflare Workers (D1/R2/Cron) and Node/Docker (SQLite/filesystem or S3), and OpenAPI changes must remain strictly additive so existing `pkg` iOS and CLI clients continue working.

### Quality bar

- An allow-listed member with no device on file can enroll their iPhone from Safari on the `pkg server` website, see accurate status while Apple registers/processes the device and while builds refresh, and install `pkg` once a build covering their device is uploaded — without typing a UDID or emailing the operator.
- A member whose device is already registered with Apple can skip enrollment and install `pkg` immediately, or enroll additional devices (such as a new iPhone or iPad) and remove old ones in Settings.
- On the operator's Mac, `pkg server resign` handles both main `.app` bundles and nested `.appex` extensions (such as `pkg`'s `NotificationService`), produces builds that pass `codesign --verify --deep --strict` and install on the newly enrolled physical iPhone, and works on demand, via signed webhook listener, and via polling.
- Re-provisioning an existing release preserves its version and build number, does not trigger "New build" push notifications to existing members, and emails newly covered members once `pkg` includes their device.

### Remaining uncertainty

- **Physical iOS 27 Profile Service behavior:** Whether iOS 27.x enforces any new Safari/Settings restrictions on unsigned versus CMS-signed `Profile Service` `.mobileconfig` downloads, and whether `301` handoff back to Safari preserves the return experience cleanly, must be verified on a physical iPhone during implementation.
- **App Store Connect `PROCESSING` transition timing:** Real-world `PROCESSING` → `ENABLED` polling can only be fully exercised against a live Apple Developer account when a device enters `PROCESSING` (otherwise verified via contract tests with a fake App Store Connect API and live `ENABLED` registration on a test device).
- **Nested extension re-signing on physical devices:** Re-signed builds containing `NotificationService.appex` must be verified on a physical newly enrolled iPhone, confirming both installation and encrypted push notification delivery.

## Existing baseline

- [`apps/web/src/pages/index.astro`](../apps/web/src/pages/index.astro) handles `Get pkg` (install + connect steps) with iOS version detection (`iosMajorVersion`). Preserve its private, parcel-style onboarding and `itms-services://` grant flow; extend it with an enrollment prompt when a signed-in member has no enrolled device on file.
- [`packages/server-core/src/ipa/`](../packages/server-core/src/ipa/) (`cms.ts`, `profile.ts`, `inspect.ts`) already parses CMS SignedData, plists, and `embedded.mobileprovision` (`ProvisionedDevices`, `ExpirationDate`, `signingMode`). Preserve and generalize CMS/plist extraction for incoming Profile Service callbacks and nested `.appex` inspection.
- [`packages/server-core/src/notifications/`](../packages/server-core/src/notifications/) (`enqueue.ts`, `drain.ts`, `backoff.ts`) implements the durable outbox pattern shared by Workers scheduled triggers and Node's background loop. Preserve and reuse this exact pattern for App Store Connect polling/registration jobs and signed outbound webhook delivery.
- [`packages/server-core/src/publication/`](../packages/server-core/src/publication/) enforces immutable `(app_id, version_key, build_key)` releases and resumable multipart uploads. Preserve release uniqueness and immutability of storage objects while introducing an explicit re-provision transition that attaches a newly uploaded, verified IPA object to the existing release record and discards the superseded object through maintenance cleanup.
- [`crates/pkg/src/commands/server.rs`](../crates/pkg/src/commands/server.rs) and [`crates/pkg/src/commands/server_publish.rs`](../crates/pkg/src/commands/server_publish.rs) implement `pkg server` commands using the command registry (`--output json`, `--dry-run`, structured errors). Preserve those CLI conventions for `pkg server devices` and `pkg server resign`.

## Proposed solution

Split automatic provisioning cleanly along the trust boundary already set by [`VISION.md`](../VISION.md): the server handles identity, UDID capture, Apple Developer device registration, profile regeneration, and event dispatch; the operator's Mac handles `codesign`.

```text
Member (Safari on iPhone)
  → downloads .mobileconfig (Profile Service + single-use Challenge)
  → approves in iOS Settings
  → iOS POSTs CMS-signed plist (UDID, model, OS, Challenge) → 301 back to website
pkg server
  → verifies Challenge, stores member_device
  → registers UDID in App Store Connect (GET filter[udid], else POST /v1/devices)
  → polls if PROCESSING until ENABLED
  → derives missing apps from artifacts.provisioned_devices
  → emails admin & enqueues HMAC-signed webhook (reprovision.needed)
Operator's Mac (`pkg server resign [--listen <addr>] [--poll <interval>]`)
  → triggered immediately by webhook AND/OR periodic/startup poll
  → downloads current .ipa + fresh pkg-managed .mobileprovision(s) from server
  → swaps profiles inside-out (.appex → .app), preserves entitlements, runs `codesign`
  → uploads re-provisioned .ipa back to pkg server (same version/build, no push spam)
pkg server
  → atomically swaps artifact's storage_key/sha256/provisioned_devices
  → emails newly covered member that pkg is ready to install
```

## Detailed design

### Configuration and secrets

- [`.env.schema`](../.env.schema), [`services/api/src/api/env.ts`](../services/api/src/api/env.ts), and [`apps/server/`](../apps/server/): add optional server configuration groups shared by Workers and Node:
  - **App Store Connect API** (optional as a group; if any is set, all three are required):
    - `PKG_SERVER_ASC_ISSUER_ID`: App Store Connect API Issuer ID.
    - `PKG_SERVER_ASC_KEY_ID`: App Store Connect API Key ID.
    - `PKG_SERVER_ASC_PRIVATE_KEY` (`@sensitive`): PEM-encoded `.p8` private key with Device and Profile management permissions for `PKG_SERVER_PKG_TEAM_ID`.
    - When unset, the server still captures and stores member UDIDs via `.mobileconfig`, marks their Apple registration status as `unconfigured`, and surfaces them to administrators for manual registration.
  - **Optional `.mobileconfig` signing** (optional as a group; unsigned by default):
    - `PKG_SERVER_PROFILE_SIGNING_CERT` and `PKG_SERVER_PROFILE_SIGNING_KEY` (`@sensitive`), plus optional `PKG_SERVER_PROFILE_SIGNING_CHAIN`: when configured, the server signs generated `.mobileconfig` profiles in a DER CMS/PKCS#7 envelope so iOS displays them as Verified rather than Unsigned.
  - **Outbound webhooks** (configured via admin Settings / API rather than static env vars, so operators can add, rotate, test, or disable endpoints without redeploying; webhook signing secrets are encrypted at rest with a key derived from `PKG_SERVER_AUTH_SECRET`).

### Data model and migrations

- [`packages/server-core/src/db/`](../packages/server-core/src/db/) and [`services/api/drizzle/`](../services/api/drizzle/): add an additive migration introducing:
  - `member_devices`:
    - `id` (PK, `dev_...`), `member_id` (FK → `user.id`), `udid` (normalized canonical string, unique across active non-removed records), `name` (device name or fallback from hardware model), `product` (e.g. `iPhone17,1`), `os_version`, `platform` (`IOS`), `source` (`profile` | `manual`), `apple_device_id` (nullable App Store Connect resource ID), `apple_status` (`unconfigured` | `pending_registration` | `processing` | `enabled` | `failed`), `apple_error` (nullable human-readable failure detail), `apple_checked_at`, `pkg_ready_notified_at` (nullable timestamp ensuring the member is emailed at most once per device when `pkg` first covers it), `created_at`, `updated_at`, `removed_at` (nullable soft-delete timestamp so history/audit stays clear while allowing re-enrollment).
    - Also track per-member preference `device_enrollment_skipped_at` (on `allow_list` or a small member-preferences table) so a member who indicates their device is already registered is not repeatedly interrupted on `Get pkg`.
  - `device_enrollment_challenges`:
    - `id` (PK), `token_hash` (unique SHA-256 of the single-use challenge secret), `member_id` (FK → `user.id`), `return_to` (validated same-origin path, e.g. `/` or `/settings/devices`), `created_at`, `expires_at` (15-minute TTL), `consumed_at` (nullable), `result_device_id` (nullable FK → `member_devices.id`).
  - `webhooks`:
    - `id` (PK, `whk_...`), `name`, `url` (HTTPS only, except `http://127.0.0.1` / `http://localhost` for local development), `secret_ciphertext` (encrypted HMAC-SHA256 signing secret), `events` (JSON array of subscribed event types: `device.enrolled`, `device.enabled`, `reprovision.needed`), `enabled` (boolean), `created_by`, `created_at`, `updated_at`.
  - `webhook_outbox`:
    - Same durable outbox structure as `notification_outbox` (`id`, `dedupe_key` unique, `webhook_id` FK → `webhooks.id`, `event`, `payload_json`, `state` in `pending` | `delivered` | `failed`, `attempts`, `next_attempt_at`, `lease_owner`, `lease_until`, `last_error`, `created_at`, `updated_at`).
  - `superseded_storage_objects`:
    - `storage_key` (PK), `discard_after` (timestamp, e.g. `grantLifetimeMs` + buffer after replacement so in-flight `/dl/` downloads complete cleanly), `discarded_at` (nullable). Maintenance deletes expired objects and marks `discarded_at`.
  - `artifacts`:
    - Add nullable `reprovisioned_at` timestamp and `extension_bundle_ids` (JSON array of strings, default `[]`, populated from `PlugIns/*.appex/Info.plist` during IPA inspection so the server knows an artifact's extension bundle IDs without re-reading the IPA).

### Over-the-air UDID enrollment flow

- [`services/api/src/app.ts`](../services/api/src/app.ts) and [`packages/server-core/src/`](../packages/server-core/src/):
  - Mount a dedicated enrollment surface (e.g., `POST /api/devices/enrollment` for authenticated members to mint a challenge and receive a one-time profile download URL, `GET /enroll/{token}/device.mobileconfig` to serve the profile, and `POST /enroll/{token}/callback` to receive iOS's CMS-signed plist callback without browser cookies or CSRF origin headers).
  - **Profile generation (`GET /enroll/{token}/device.mobileconfig`):**
    - Validates the token is unexpired and unconsumed; returns `410` / friendly error page if expired or already used.
    - Returns a `Profile Service` plist with `Content-Type: application/x-apple-aspen-config`, `Content-Disposition: attachment; filename="pkg-device-enrollment.mobileconfig"`, and `Cache-Control: private, no-store`.
    - `PayloadContent.URL` points to `${origin}/enroll/${token}/callback`; `PayloadContent.Challenge` carries a matching HMAC-bound nonce; `PayloadContent.DeviceAttributes` requests `UDID`, `PRODUCT`, `VERSION`, and `DEVICE_NAME`.
    - If profile signing credentials are configured, wraps the plist in a DER CMS/PKCS#7 SignedData envelope; otherwise serves the XML plist directly.
  - **iOS callback (`POST /enroll/{token}/callback`):**
    - Parses the CMS SignedData envelope using `server-core`'s portable CMS reader (`signedContent`) and XML plist parser.
    - Validates the echoed `Challenge` matches the challenge record, consumes the challenge atomically (preventing replay), validates `UDID` format (24-char hyphenated modern UDID or 40-char legacy hex UDID, normalized consistently), and checks the owning member is still `active` on `allow_list`.
    - Enforces a per-member active device limit (default 5 devices per member, configurable) and refuses enrolling a UDID already actively owned by a _different_ member (`device.udid-claimed`) rather than silently reassigning ownership. Re-enrolling a UDID already owned by the _same_ member updates its `os_version`/`name` idempotently.
    - Inserts or updates `member_devices`, records an `audit_receipt`, enqueues Apple Developer registration (if ASC is configured) and `device.enrolled` webhook, and responds with **HTTP `301 Moved Permanently`** to `${origin}${return_to}?enrolled=${device.id}` (using a short-lived signed/scoped result state or redirecting straight to the authenticated page, which shows the new device's live status).
  - **Member device limits and removal:**
    - Members can list their own devices, rename a device label, enroll additional devices, and remove a device (`DELETE /api/devices/{deviceId}`).
    - Removing a device sets `removed_at` on `member_devices` and omits that UDID from future pkg-managed provisioning profiles. It does **not** disable the device in App Store Connect (because Apple never refunds device quota slots and the operator may still use that device in Xcode), and the interface states that clearly.
    - Removing a member from the allow list also soft-removes their active `member_devices` entries so future re-provisions do not keep provisioning removed members' devices.

### App Store Connect integration and device state machine

- [`packages/server-core/src/`](../packages/server-core/src/) (portable `AppleDeveloperPort` interface + Fetch/WebCrypto ES256 JWT adapter shared by Workers and Node):
  - **Immediate registration attempt + durable retry:** When a device is enrolled and ASC credentials are configured, the server attempts registration inline (bounded timeout) or queues it for the scheduled drain job (same cron/loop that drains `notification_outbox`):
    1. Queries `GET /v1/devices?filter[udid]=<udid>` first. If the device already exists on the Apple account, binds `apple_device_id` and records its current Apple status (`ENABLED` → `enabled`, `PROCESSING` → `processing`; if `DISABLED` in Apple, calls `PATCH /v1/devices/{id}` to re-enable it).
    2. If absent, calls `POST /v1/devices` with `platform: "IOS"`, normalized `udid`, and a sanitized device name (`"<Member Name> - <Device>"`).
    3. Records `apple_device_id` and sets `apple_status` to `enabled` or `processing`.
    4. Transient network / `429` / `5xx` errors stay `pending_registration` with exponential backoff. Permanent Apple rejections (e.g., 100-device quota exhausted, invalid team/key) set `apple_status = 'failed'` with `apple_error` and alert administrators; administrators can trigger a retry after resolving the cause.
  - **Polling `processing` devices:** The scheduled drain job checks `processing` devices periodically (e.g., every 15 minutes) via `GET /v1/devices/{apple_device_id}` until Apple reports `ENABLED` (or `DISABLED`/`failed`).
  - **Transition to `enabled`:** When a device first reaches `enabled`:
    - Computes which apps' current available builds do **not** contain `device.udid` in `provisioned_devices` (see **Cross-proposal integration with Proposal 0010** below).
    - Enqueues `device.enabled` webhook; if one or more apps lack the UDID, also enqueues `reprovision.needed` webhook and emails active administrators with the member name, device summary, missing apps, and `pkg server resign` instructions.
  - **Managed profile generation (`POST /api/apps/{appId}/reprovision/profiles`):**
    - Administrator or publishing automation credential endpoint used by `pkg server resign`.
    - Accepts `{ signingMode, certificateSerialOrSha1, bundleIds: string[] }` (covering the app's main bundle ID plus any nested `.appex` bundle IDs found in its current IPA).
    - Looks up all currently `enabled` devices in `member_devices` (plus any devices already present in the current artifact's `provisioned_devices` that remain `ENABLED` in Apple Developer, so re-signing **never drops** an operator's existing Xcode-registered devices that were never enrolled through the website!).
    - Resolves the App Store Connect resource IDs for each bundle ID (`GET /v1/bundleIds`), the matching signing certificate (`GET /v1/certificates`), and the union of `ENABLED` Apple device resource IDs.
    - For each bundle ID, creates a fresh `IOS_APP_ADHOC` or `IOS_APP_DEVELOPMENT` profile named `pkg-managed <bundleId> (<signingMode>)`, deletes any prior `pkg-managed <bundleId> (<signingMode>)` profile (never touching profiles without the `pkg-managed ` prefix), and returns the base64-encoded `.mobileprovision` bytes for each bundle ID.

### In-place artifact re-provisioning

- [`packages/server-core/src/publication/`](../packages/server-core/src/publication/) and [`services/api/openapi.json`](../services/api/openapi.json):
  - Add a re-provision commit endpoint (e.g. `POST /api/artifacts/{artifactId}/reprovision`) that consumes a completed resumable upload (`uploadId`) and replaces the signed IPA of that existing current artifact in place:
    - Requires administrator or app-scoped publishing automation credential.
    - Re-uses the existing IPA inspection pipeline (`inspectIpa`) and verifies:
      - The artifact is still the app's `currentArtifactId` and is not withdrawn.
      - The uploaded IPA has the exact same `teamId`, `bundleId`, `version`, `build`, `signingMode`, and compatible entitlements (no compatibility regressions).
      - The new `embedded.mobileprovision` is unexpired and valid, and every nested `.appex` inside `PlugIns/` has a valid unexpired `embedded.mobileprovision` whose `ProvisionedDevices` covers the same target devices as the main app (preventing partial re-signs that fail at iOS install time).
    - Atomically updates `artifacts` (`storage_key` → upload's new immutable storage key, `sha256`, `size`, `provisioned_devices`, `profile_expires_at`, `reprovisioned_at`), marks the upload `published`, inserts the old `storage_key` into `superseded_storage_objects` with `discard_after = now + grantLifetimeMs + 5m`, and writes an `audit_receipt` (`artifact.reprovisioned`).
    - Does **not** enqueue general "new build" APNs notifications in `notification_outbox`.
    - For the server's `pkg` app (`teamId === pkgTeamId && bundleId === pkgBundleId`), checks for active members whose `enabled` devices are now covered by the new `provisioned_devices` and have `pkg_ready_notified_at IS NULL`, emails each such member that `pkg` is ready to install on their device, and sets `pkg_ready_notified_at`.
  - Add an authenticated admin/automation pending-work endpoint (`GET /api/provisioning/pending`) returning every app whose current available build is missing at least one `enabled` device (listing the app, current artifact ID, download link/endpoint for the current IPA, and missing device summaries), plus an admin/automation device-list endpoint (`GET /api/devices`) and manual device addition (`POST /api/devices`).

### Signed outbound webhooks

- [`packages/server-core/src/`](../packages/server-core/src/) and [`services/api/src/`](../services/api/src/):
  - Administrators can create, list, enable/disable, rotate secret, test, and delete webhook endpoints via API and Settings, and view recent delivery failures (mirroring notification failures).
  - Delivery runs through `webhook_outbox` on the same scheduled drain loop (Workers Cron + Node timer, plus immediate trigger attempt on enqueue where permitted), using exponential backoff and bounded retries.
  - Every delivery POSTs JSON with headers:
    - `Content-Type: application/json`
    - `X-Pkg-Event`: `device.enrolled` | `device.enabled` | `reprovision.needed` | `webhook.test`
    - `X-Pkg-Delivery`: unique outbox delivery ID
    - `X-Pkg-Timestamp`: Unix epoch seconds
    - `X-Pkg-Signature`: `sha256=<hex HMAC-SHA256 of "${timestamp}.${rawBody}">`
  - Payload for `reprovision.needed` includes `{ event, occurredAt, device: { id, udid, name, memberId }, pendingAppIds: [...] }`.

### Website user experience

- [`apps/web/src/pages/index.astro`](../apps/web/src/pages/index.astro) (`Get pkg`):
  - When a signed-in member has no active enrolled device on file and has not chosen to skip enrollment, the page offers device enrollment before installing `pkg`: the member can download the enrollment profile to register their iPhone automatically, or indicate that their device is already registered with the operator to proceed straight to installing `pkg`.
  - When the member has at least one enrolled device on file, the page tells them the real state of their device(s) relative to `pkg`'s current build:
    - Still registering or waiting on Apple's processing window (explaining Apple's 24–72 hour processing delay when `apple_status === "processing"`).
    - Registered with Apple and waiting for an updated `pkg` build that includes the device (and letting them know they will be emailed once ready).
    - Covered by the current `pkg` build and ready to install.
    - Registration failed or server App Store Connect integration is unconfigured (telling them the operator has their device identifier and needs to finish registration).
  - On non-iOS browsers, the enrollment section explains to open the page in Safari on the iPhone to download the enrollment profile.
- [`apps/web/src/pages/settings/`](../apps/web/src/pages/settings/):
  - **Member Devices settings page:** every member can view their enrolled devices and each device's registration and `pkg` coverage state, enroll another device (such as a replacement iPhone or an iPad), rename a device, or remove an old device (with clear disclosure that removal does not restore an Apple developer quota slot).
  - **Administrator Provisioning & Webhooks settings:** administrators see all members' devices, their Apple registration state, which apps' current builds are missing each `enabled` device, retry failed registrations, manually record a UDID for a member, and manage outbound webhook endpoints and inspect delivery failures.

### CLI commands (`pkg server devices` and `pkg server resign`)

- [`crates/pkg/src/commands/`](../crates/pkg/src/commands/) and [`crates/pkg-core/src/`](../crates/pkg-core/src/): register every new command and flag in the command registry, regenerate `crates/pkg/docs/cli.md`, and support both human text output and `--output json` plus `--dry-run` on modifying commands:
  - `pkg server devices`: lists enrolled devices, their owning member, Apple registration state, and apps missing that device (supports `--pending` to filter to devices needing a re-provision).
  - `pkg server resign`: runs on macOS (fails cleanly with an explanatory error on non-macOS hosts) using the operator's saved `pkg server` login or `PKG_SERVER_TOKEN` automation credential and the matching signing identity in the macOS Keychain:
    - **One-shot mode (`pkg server resign [--app <id|bundle-id>] [--identity <sha1|name>] [--dry-run]`):** queries `GET /api/provisioning/pending` (or the specified app), and for each pending app:
      1. Downloads the current `.ipa` (streaming to a private temp directory).
      2. Inspects the main `.app` and every nested `PlugIns/*.appex` to read their bundle IDs, signing mode, existing signing certificate SHA-1/serial, and resolved entitlements (`codesign -d --entitlements - --xml`).
      3. Locates the matching signing identity in the local macOS Keychain (or uses `--identity`).
      4. Requests fresh `pkg-managed` `.mobileprovision` file(s) from the server (`POST /api/apps/{appId}/reprovision/profiles`).
      5. Replaces each `embedded.mobileprovision` and re-signs inside-out (nested `.appex` extensions first, then the main `.app`) with `codesign --force --sign <identity> --entitlements <entitlements> --generate-entitlement-der`.
      6. Verifies the bundle with `codesign --verify --deep --strict`, re-packages the `.ipa`, uploads it via the resumable multipart upload endpoint, and commits it via `POST /api/artifacts/{artifactId}/reprovision`.
      7. Prints a structured receipt (app, version/build, devices added, new digest). With `--dry-run`, reports the apps, extensions, signing identity, and missing devices it would re-sign without downloading profiles, calling `codesign`, or uploading.
    - **Webhook listener mode (`--listen <host:port>` with `--webhook-secret <secret>` or `PKG_SERVER_WEBHOOK_SECRET`):** binds a local HTTP endpoint (default `127.0.0.1`), verifies `X-Pkg-Signature` and timestamp freshness (5-minute replay window), returns `202 Accepted` promptly, and serializes pending re-sign jobs on an internal queue. Always performs a startup catch-up check against `GET /api/provisioning/pending` so events missed while offline are processed immediately.
    - **Polling mode (`--poll <duration>`, e.g. `--poll 5m`):** periodically queries `GET /api/provisioning/pending` and re-signs any newly pending apps.
    - **Combined mode (`--listen <addr> --poll <duration>`):** webhook deliveries trigger immediate re-signing while periodic polling guarantees eventual catch-up after Mac sleep, tunnel drops, or network changes.
    - Uses `PKG_SERVER_WEBHOOK_SECRET` declared in `.env.schema` (never logged or echoed).

### Cross-proposal integration with Proposal 0010

- Proposal 0009 is independently implementable on `main` without Proposal 0010: by default, every active member can access every app, so a member's `enabled` device makes any app whose current build lacks that UDID pending for re-provision.
- Isolate the pending-coverage membership check behind one core helper (`eligibleAppsForMemberDevice(context, member)`). When [Proposal 0010](0010-member-groups-and-app-permissions.md) is also merged, that helper consults group permissions so a member's device only triggers re-provisioning for apps that member is permitted to download (plus `pkg` itself).

### Documentation and guides

- [`guides/pkg-server.md`](../guides/pkg-server.md) and [`guides/publishing-ios-apps.md`](../guides/publishing-ios-apps.md): document configuring App Store Connect API credentials, optional `.mobileconfig` signing, setting up outbound webhooks and `pkg server resign` (one-shot, `--listen` behind Cloudflare Tunnel / Tailscale Funnel, and `--poll`, including a macOS `launchd` example), Apple's 24–72h `PROCESSING` state, and the 100-device annual quota.
- [`VISION.md`](../VISION.md): update during Phase 5 acceptance to reflect automated device enrollment/registration and local Mac re-signing while reaffirming that signing private keys never leave the operator's Mac.

## Compatibility

- All database migrations, API endpoints, and OpenAPI fields are strictly additive; `mise run server:openapi:breaking` remains green.
- Existing `pkg` iOS app builds and `PkgAppUpdates` SDK integrations require no changes and continue working unchanged.
- Servers without `PKG_SERVER_ASC_*` configured continue working identically to `0008`, with optional UDID capture on the website and manual registration by the operator.
- Re-provisioning an artifact preserves its version and build number and replaces its storage object with a new immutable key while retaining the previous object through `grantLifetimeMs + 5m`, so downloads already in flight finish without checksum/range corruption.

## Implications on adoption

- To enable automatic Apple registration and profile generation, operators create an App Store Connect API key (App Manager or Admin / Developer role with Devices and Profiles access) and add `PKG_SERVER_ASC_ISSUER_ID`, `PKG_SERVER_ASC_KEY_ID`, and `PKG_SERVER_ASC_PRIVATE_KEY` to their deployment secrets.
- To run automatic local re-signing, the operator runs `pkg server resign` on a macOS machine holding their Apple Distribution/Development signing identity in Keychain (with `--poll`, or `--listen` behind a tunnel such as `cloudflared` or Tailscale Funnel, optionally supervised by `launchd`).
- Fully reversible: removing the App Store Connect credentials stops automatic Apple calls while keeping previously captured device records and published builds intact; turning off `pkg server resign` or removing webhooks returns the operator to manual `pkg server publish --allow-provisioning-updates`.

## Scope

- Database schema migration and portable `server-core` domain logic for member devices, enrollment challenges, App Store Connect device registration/polling and `pkg-managed` profile generation, in-place artifact re-provisioning, and signed outbound webhooks with durable outbox delivery.
- Shared API routes (OpenAPI + binary/enrollment endpoints) running identically on Cloudflare Workers and Node/Docker, including scheduled drain integration for ASC polling, webhook delivery, and superseded artifact cleanup.
- Website UI for `Get pkg` device enrollment and coverage status, member Devices settings, and administrator Provisioning & Webhooks settings.
- Rust `pkg-core` and CLI commands `pkg server devices` and `pkg server resign` (one-shot, `--listen`, `--poll`, combined mode, nested `.appex` inside-out re-signing, `--dry-run`, `--output json`), plus regenerated `crates/pkg/docs/cli.md`.
- Operator guides covering ASC setup, webhook/tunnel setup, and `launchd` automation.

### Out of scope

- Server-side / cloud code signing or uploading `.p12` signing private keys to `pkg server` (explicitly prohibited by [`VISION.md`](../VISION.md)).
- MDM enrollment, installing standalone `.mobileprovision` files over Safari, or bypassing Apple's 100-device annual quota or `PROCESSING` window.
- Member groups and per-app download permissions (covered by [Proposal 0010](0010-member-groups-and-app-permissions.md)).
- Release webhooks (`build.published`, `build.withdrawn`) for a separate beta feedback product (tracked separately in Beads `pkg-8rw`).
- Recompiling Xcode projects automatically from source when a device enrolls; `pkg server resign` re-signs already-uploaded IPAs locally.
- Automatic `launchd` installation subcommands (documenting a minimal `launchd` plist in the operator guide is sufficient for this proposal).

## Preview

- Repository shape: multi-target repository (TypeScript server/web on Workers and Node/Docker, Rust CLI on macOS).
- Artifacts: isolated Workers preview deployment (`pkg-store-preview`) configured with test App Store Connect API credentials, runnable Docker image behind HTTPS, and an installable local macOS `pkg` CLI binary.
- Access: private preview origin accessible only to invited review accounts; never bind preview deployments to production D1/R2 resources or webhooks.
- Exercise:
  1. Invite a test member, open `Get pkg` in Safari on a physical iPhone, download and install the `.mobileconfig` enrollment profile, and confirm the `301` redirect returns to the website with the device captured and registered in App Store Connect.
  2. Confirm an already-registered member can skip enrollment on `Get pkg` and manage multiple devices in Settings.
  3. Run `pkg server resign --listen 127.0.0.1:<port> --poll 30s` on a Mac with the signing identity in Keychain (pointing a test tunnel/webhook at it), verify it re-signs both `pkg` (including `NotificationService.appex`) and a second app without bumping version/build or triggering "New build" push spam, confirm the member receives the ready email, and install the re-signed `pkg` build on the physical iPhone.
  4. Exercise failure modes: expired/replayed enrollment challenge, non-iOS browser, unconfigured ASC credentials, Apple `PROCESSING` state (via contract/preview fixture), and `pkg server resign --dry-run` in both text and `--output json`.
- Cleanup: revoke preview sessions, delete test webhooks and preview deployment resources after human review with explicit confirmation; preserve production resources and real Apple device registrations.

## Policies and decisions checked

- `policies/` and `decisions/` contain only their index READMEs; no active policy or decision conflicts with this proposal.
- [`VISION.md`](../VISION.md):
  - **Honors** _"Signing in the cloud or holding signing keys — apps are signed on the operator's Mac; the server never receives a private key"_: the server holds only an App Store Connect API key (device registration and profile download), while all code signing stays on the operator's Mac.
  - **Honors** _"The server decides who may download; Apple decides who may install"_ and _"Say only what is known"_: the server reports Apple's actual device registration state and whether the device's UDID is present in a build's `embedded.mobileprovision`.
  - **Revises** Proposal 0008's historical out-of-scope note on automatic Apple device enrollment and its assumption that reprovisioning always requires a higher build number, by introducing explicit in-place artifact re-provisioning while keeping version/build uniqueness intact.

## Future directions

- Adding release lifecycle webhooks (`build.published`, `build.current-changed`, `build.withdrawn`) on the same `webhooks` / `webhook_outbox` infrastructure for a separate feedback product (`pkg-8rw`).
- A helper command (such as `pkg server resign install-agent`) to install and manage the macOS `launchd` LaunchAgent automatically.
- Proactive profile-expiry renewal: automatically re-signing apps before their `profile_expires_at` date using the same `pkg server resign` pipeline.

## Alternatives considered

- **Server-side / cloud re-signing (holding `.p12` private keys on the server):** Would eliminate the need for a Mac running `pkg server resign`, but directly violates [`VISION.md`](../VISION.md)'s non-goal against holding signing keys in the cloud and requires a cross-platform Mach-O signer in Workers/Containers rather than Apple's `codesign`.
- **Capture UDID only (no App Store Connect API on the server):** Simpler server configuration, but leaves the operator manually registering devices and regenerating profiles before builds can refresh.
- **GitHub Actions `repository_dispatch` / `workflow_dispatch` integration:** Useful for teams building every app in GitHub Actions, but unnecessary complexity for an operator whose publishing workflow is local on macOS (often driven by an agent) and is easily bridged later via the generic HMAC-signed webhook if ever needed.
- **Polling-only or webhook-only local listener:** Polling alone adds latency or unnecessary requests; webhooks alone can miss events if a Mac sleeps longer than the outbox retry window. Supporting both `--listen` (instant webhook trigger) and `--poll` (periodic/startup catch-up) gives immediate reaction with zero lost work.
- **Bumping `CFBundleVersion` on every re-sign:** Avoids modifying an existing artifact record, but spams existing users with "New build" notifications and updates for unchanged code and breaks alignment between crash logs/dSYMs and source build numbers.

## Open questions

None blocking the draft. The proposal remains `draft` until the human settles it and authorizes implementation.
