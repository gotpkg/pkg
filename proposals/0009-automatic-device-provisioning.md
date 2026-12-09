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

Add over-the-air device enrollment on the pkg server website, automatic Apple Developer device registration and provisioning profile generation, signed outbound webhooks with a pending-work queue, and local macOS re-signing through `pkg` so new allow-listed members get provisioned and install apps without manual UDID exchange or server-side signing keys.

## Motivation

Today, onboarding a new allow-listed member to `pkg server` requires manual back-and-forth out of band: the member must find and send their iPhone's UDID, the operator must register it in Apple Developer, and the operator must rebuild and republish `pkg` and every app the member should install (`guides/pkg-server.md`). Until a build's embedded provisioning profile includes the member's device, iOS refuses installation with an opaque integrity error, and neither the member nor the operator can see from the server which devices are covered by which current builds.

The operator also expects to publish most app builds locally from a Mac — often by asking an agent working in an app's repository — rather than from cloud CI. Recompiling every already-uploaded app from source whenever a new allow-listed person joins is slow and forces opening unrelated repositories, even though adding a registered device to an existing IPA only requires refreshing its embedded provisioning profiles and re-signing the bundle locally.

## Domain grounding

### Established context

- **Over-the-air UDID capture via Apple's Profile Service:** Apple's Over-the-Air Profile Delivery protocol defines a `Profile Service` configuration profile (`.mobileconfig`, served over HTTPS with `application/x-apple-aspen-config`) that asks iOS for device attributes such as `UDID`, hardware model, OS version, and device name, plus an optional challenge string echoed back by the device. After the member approves the profile in iOS Settings, Settings — not Safari — sends a signed `POST` containing those attributes to the server, carrying no browser session cookies. Responding with HTTP `301 Moved Permanently` exits installation without leaving a profile behind and returns the member to Safari; a `302` fails installation because iOS expects another profile.
- **App Store Connect device registration and profiles:** Registering a device uses Apple's App Store Connect API authenticated with an API key (which manages devices and profiles without holding any code-signing private key). On newer Apple Developer memberships, or memberships renewed after a lapse, devices beyond the first 10 per platform enter a `PROCESSING` state for 24–72 hours before becoming `ENABLED`; a processing device cannot be added to a provisioning profile until Apple finishes processing it. Apple limits accounts to 100 devices per product family per membership year, and disabling a device does not restore a slot ([Devices overview](https://developer.apple.com/help/account/devices/devices-overview/)). Provisioning profiles cannot be edited in place in App Store Connect; updating a profile's device list requires generating a new profile and removing the superseded one.
- **Why existing builds must be re-signed:** Modern iOS does not install standalone `.mobileprovision` files over Safari (only via MDM or USB). Inside an IPA, Apple's code signature seals `embedded.mobileprovision` as a hashed resource ([TN3125](https://developer.apple.com/documentation/technotes/tn3125-inside-code-signing-provisioning-profiles)), so swapping the profile without re-signing breaks the signature and causes iOS to reject the app. Re-signing an existing IPA does not require recompiling from source, but it does require the operator's signing identity.
- **App extensions:** Repository evidence confirms `pkg` itself ships a `NotificationService` app extension (`apps/apple/NotificationService`). Every embedded extension carries its own bundle identifier and its own provisioning profile listing allowed devices; re-signing must refresh every extension's profile and re-sign nested extensions before the parent app while preserving each binary's resolved entitlements.
- **Existing server capabilities:** Repository evidence confirms the server already parses CMS envelopes and plists in portable TypeScript (`packages/server-core/src/ipa/`, `packages/server-core/src/plist/`), already extracts and stores every published build's `ProvisionedDevices` list, and already runs a durable outbox on both Cloudflare Workers and Node/Docker (`packages/server-core/src/notifications/`).

### Relevant constraints and principles

- **No signing private keys on the server ([`VISION.md`](../VISION.md)):** The server never holds code-signing certificates or private keys and never signs IPAs in the cloud. An App Store Connect API key registers devices and generates Apple-signed provisioning profiles, while all code signing stays on the operator's Mac.
- **Separate identities and states:** A member account, a physical Apple device (`UDID`), a `pkg` app installation, and a push notification token are distinct concepts. Capturing a device's UDID, registering it in Apple Developer, and including it in a specific build's provisioning profile are three separate facts. Whether a build covers a device is always derived from the build's actual embedded profile rather than tracked as a separate flag that can drift.
- **Say only what is known ([`VISION.md`](../VISION.md)):** The website reports each device's actual Apple registration state and whether the current `pkg` build actually includes it, never claiming an app is ready to install before its build covers the device.
- **Leave operator-owned profiles alone:** When the server generates or updates provisioning profiles in App Store Connect, it manages only profiles created under its own `pkg-managed` namespace and never modifies or deletes Xcode-managed or hand-created profiles.
- **Dual-runtime parity and additive API:** Server behavior stays identical on Cloudflare Workers and Node/Docker, and API additions remain backwards-compatible with existing `pkg` iOS and CLI clients.

### Quality bar

- A new allow-listed member can enroll their iPhone from Safari on the `pkg server` website, see accurate progress while Apple registers or processes the device and while builds refresh, receive an email once `pkg` covers their device, and install `pkg` without ever looking up a UDID or messaging the operator.
- A member whose iPhone is already registered with Apple can skip enrollment on the homepage and install `pkg` immediately, or enroll additional devices (such as a replacement iPhone or an iPad) and remove old ones in Settings.
- On the operator's Mac, `pkg` automatically re-signs existing builds (including nested app extensions like `NotificationService`) when triggered by a webhook or polling check, refreshes them on the server without bumping build numbers or spamming existing members with "New build" notifications, and produces builds that install cleanly on the newly enrolled iPhone.

### Remaining uncertainty

- **Physical iOS 27 Profile Service handoff:** Unsigned versus signed `.mobileconfig` download behavior and the `301` return to Safari must be verified on a physical iOS 27 iPhone during implementation.
- **Apple `PROCESSING` window:** Real-world `PROCESSING` → `ENABLED` transitions happen only on Apple accounts subject to Apple's delay; contract tests will cover the full state machine and physical review will verify live registration.
- **Re-signed extensions on device:** Installing a locally re-signed `pkg` build on a newly enrolled physical iPhone must confirm both installation and decrypted push notifications from `NotificationService`.

## Existing baseline

- [`apps/web/src/pages/index.astro`](../apps/web/src/pages/index.astro) delivers the `Get pkg` onboarding flow (install `pkg`, then connect it to the server) with iOS version checks. Preserve its simple, private onboarding flow and extend it to guide unenrolled members through device enrollment before installing `pkg`.
- [`packages/server-core/src/ipa/`](../packages/server-core/src/ipa/) already inspects IPAs, extracts provisioning profiles, and stores every build's provisioned devices. Preserve this inspection pipeline and extend it to verify re-provisioned uploads and inspect nested extensions.
- [`packages/server-core/src/notifications/`](../packages/server-core/src/notifications/) already runs durable, retried outbox work on both Workers and Node. Follow the same pattern for Apple registration polling and signed outbound webhook delivery.
- [`crates/pkg/src/commands/server.rs`](../crates/pkg/src/commands/server.rs) and [`crates/pkg/src/commands/server_publish.rs`](../crates/pkg/src/commands/server_publish.rs) establish the `pkg server` CLI contract (text default, `--output json`, `--dry-run`, structured receipts).

## Proposed solution

Keep signing keys on the operator's Mac while automating every step from a member tapping enroll on their iPhone to receiving an installable `pkg` build:

```text
New member in Safari on iPhone -> downloads enrollment profile -> approves in iOS Settings
pkg server -> captures UDID -> registers device in Apple Developer (waits if PROCESSING)
pkg server -> detects builds missing that device -> emails admin & fires signed webhook
Operator's Mac (`pkg server resign` via webhook and/or polling)
  -> downloads current IPA + fresh pkg-managed provisioning profiles from server
  -> re-signs extensions and app locally with Mac Keychain -> uploads refreshed IPA
pkg server -> updates build in place (no push spam) -> emails member that pkg is ready
```

## Detailed design

### Current sources and contract homes

- [`VISION.md`](../VISION.md): update on acceptance to reflect automatic device enrollment and local Mac re-signing while reaffirming that signing private keys never leave the operator's Mac.
- [`services/api/openapi.json`](../services/api/openapi.json) and [`services/api/README.md`](../services/api/README.md): add strictly additive operations and invariants for device enrollment, member/admin device management, App Store Connect profile generation, in-place artifact re-provisioning, pending re-provision queries, and outbound webhooks.
- [`apps/web/README.md`](../apps/web/README.md): document the member device-enrollment flow on `Get pkg`, member device management in Settings, and administrator provisioning and webhook settings.
- [`crates/pkg-core/src/lib.rs`](../crates/pkg-core/src/lib.rs), [`crates/pkg/src/registry.rs`](../crates/pkg/src/registry.rs), and [`crates/pkg/docs/cli.md`](../crates/pkg/docs/cli.md): add `pkg server devices` and `pkg server resign`.
- [`.env.schema`](../.env.schema), [`guides/pkg-server.md`](../guides/pkg-server.md), and [`guides/publishing-ios-apps.md`](../guides/publishing-ios-apps.md): document optional App Store Connect API credentials, optional `.mobileconfig` signing credentials, outbound webhook and tunnel setup, `pkg server resign`, Apple's processing delay, and the 100-device annual quota.

### Member onboarding and device management

When a signed-in member opens the `Get pkg` homepage and has no enrolled device on file — and has not previously indicated their device is already registered — the website offers device enrollment before installing `pkg`:

- The member can start enrollment on their iPhone to download a short-lived, single-use enrollment profile bound to their account. On a non-iOS browser, the page tells the member to open it in Safari on their iPhone to enroll.
- A member whose iPhone is already registered with the operator's Apple developer account can skip enrollment and go straight to installing `pkg`; the server remembers that choice so the homepage does not interrupt them on every visit.
- After the member approves the enrollment profile in iOS Settings, iOS submits their device identifier, hardware model, OS version, and device name to the server and returns the member to the website without leaving a permanent configuration profile on the phone.
- An expired, replayed, or invalid enrollment link is refused with a clear explanation and a way to start again. Enrolling a device already linked to the _same_ member refreshes its details without duplicating it; enrolling a device already actively linked to a _different_ member is refused rather than silently transferring ownership.
- Once a member has one or more devices on file, the `Get pkg` homepage tells them the real status of their device relative to the current `pkg` build:
  - **Registering or processing at Apple:** tells the member the device was received and, when Apple places it in `PROCESSING`, explains Apple's 24–72 hour waiting period before builds can include it.
  - **Registered, waiting for a build:** tells the member their device is registered with Apple and waiting for an updated `pkg` build that covers it, and that they will be emailed once it is ready.
  - **Ready to install:** shows that the current `pkg` build covers their device and offers normal installation.
  - **Manual operator action needed:** if the server has no App Store Connect credentials configured or Apple rejected registration, tells the member their device identifier was captured and the operator needs to finish registering it.
- In Settings, every member can view their enrolled devices and each device's status, enroll additional devices (such as a replacement iPhone or an iPad, up to a configurable per-member limit defaulting to 5), rename a device label, or remove an old device.
- Removing a device removes it from future `pkg`-managed provisioning profiles without disabling it in Apple Developer (because Apple does not restore quota slots and the operator may still use that device in Xcode); the website states this plainly. Removing a member from the allow list also removes their active devices from future provisioning.

### Automatic Apple Developer registration and profile generation

App Store Connect credentials are optional deployment configuration shared by Workers and Node. Without them, the server still captures member UDIDs via the enrollment profile and surfaces them to administrators for manual registration.

When App Store Connect credentials are configured:

- Immediately after a device is captured, the server checks whether that UDID is already registered on the operator's Apple team. If it already exists, the server links the existing Apple device record and adopts its status (re-enabling it if it was disabled on Apple's side) without consuming a new device slot. Otherwise, it registers the device with Apple under a readable label combining the member's name and device name.
- Transient Apple or network failures are retried automatically in the background with exponential backoff. Permanent failures (such as an exhausted 100-device annual quota or invalid API key) are recorded with Apple's explanation and surfaced to administrators with a way to retry once resolved.
- If Apple places a new device in `PROCESSING`, the server periodically checks Apple until the device becomes `ENABLED`.
- As soon as a device is `ENABLED`, the server checks which apps' current available builds do not yet include that UDID. If any apps need refreshing, the server emails administrators listing the member, device, and affected apps, and queues a signed outbound webhook event.
- When the operator's Mac requests fresh provisioning profiles to re-sign an app, the server generates `pkg-managed` profiles through App Store Connect for the app and each of its embedded app extensions, matching the build's signing mode (development or ad hoc) and signing certificate. The device list in every regenerated profile is the union of all active members' `ENABLED` devices and any `ENABLED` devices already present in the current build's profile, so re-signing never drops an operator's Xcode-registered devices that were never enrolled through the website. Only prior `pkg-managed` profiles are replaced; Xcode-managed and hand-created profiles are never touched.
- By default, enrollment `.mobileconfig` profiles are served unsigned (working out of the box with no extra certificate). Operators may optionally configure a profile-signing certificate so iOS displays the enrollment profile as Verified.

### In-place build re-provisioning

Re-signing an already-published build to add newly registered devices refreshes that release in place rather than inventing a new build number:

- The server accepts a re-signed IPA for an app's current, non-withdrawn build only if it preserves the exact signing team, bundle identifier, marketing version, build number, and signing mode, introduces no entitlement or compatibility regressions, carries a valid unexpired profile, and covers the same target devices across both the main app and every embedded app extension.
- On acceptance, the server atomically switches the current build to the newly uploaded IPA (updating its digest, size, provisioned device list, and profile expiry) and schedules the superseded storage object for cleanup after existing short-lived download links expire, so downloads already in progress finish cleanly. Every re-provision records an audit receipt.
- Re-provisioning does **not** send "New build" push notifications to existing members, since the app code and version have not changed.
- When `pkg` itself is re-provisioned (or normally republished) and now covers an enrolled member's `ENABLED` device for the first time, the server emails that member once to let them know `pkg` is ready to install.

### Signed outbound webhooks and administrator visibility

- In Settings, administrators can view all members' enrolled devices, their Apple registration state, and which apps' current builds are missing each `ENABLED` device; retry failed registrations; and manually record a UDID for a member when needed.
- Administrators can also configure one or more outbound webhook endpoints (HTTPS, or localhost for local development), choose which device/provisioning events each receives (`device.enrolled`, `device.enabled`, `reprovision.needed`), send a test delivery, rotate signing secrets, enable or disable endpoints, and inspect permanent delivery failures.
- Deliveries run through a durable outbox on both Workers and Node with exponential backoff and bounded retries. Each request is signed with HMAC-SHA256 over its timestamp and body so receivers can verify authenticity and reject replayed requests.

### Local macOS re-signing (`pkg server devices` and `pkg server resign`)

Declare the new commands once in the command registry with text output by default, `--output json`, and `--dry-run` on modifying commands:

| Command                                                         | Contract                                                                                                                                                                                                                                                                                                          |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pkg server devices [--pending]`                                | List enrolled devices, their owning member, Apple registration state, and apps whose current build does not yet cover them. Administrators only.                                                                                                                                                                  |
| `pkg server resign [--app <app>] [--identity <id>] [--dry-run]` | One-shot on macOS: find apps with pending `ENABLED` devices (or the named app), download each current IPA and fresh `pkg-managed` profiles, re-sign extensions and app locally with Keychain credentials, verify the signature, and upload the refreshed build in place.                                          |
| `pkg server resign --listen <addr> [--poll <interval>]`         | Long-running local listener on macOS: verifies signed incoming webhooks from `pkg server` for immediate re-signing, catches up on startup, and optionally polls on `<interval>` so nothing is missed after sleep or tunnel drops. Also works with `--poll <interval>` alone when no inbound tunnel is configured. |

- `pkg server resign` uses the operator's saved `pkg server` login or publishing automation credential and the local macOS Keychain signing identity matching the build's certificate (or `--identity`). On non-macOS hosts it refuses cleanly with an explanation.
- Re-signing preserves each binary's resolved entitlements, refreshes every embedded `.appex` extension inside-out before signing the main `.app`, verifies the resulting bundle before uploading, and serializes concurrent triggers cleanly.
- `--dry-run` inspects pending apps, missing devices, embedded extensions, and the local signing identity it would use without generating profiles, running `codesign`, or uploading anything.

### Cross-proposal boundary with Proposal 0010

Proposal 0009 is independently implementable without [Proposal 0010](0010-member-groups-and-app-permissions.md): on a server without groups, every active member can access every app, so any app missing an active member's `ENABLED` device is eligible for re-provisioning. When Proposal 0010 is also present, eligibility consults each member's permitted apps so enrolling a member only triggers re-signing for apps they can download (including `pkg`).

## Compatibility

- All schema, API, and CLI additions are strictly additive; existing `pkg` iOS app builds, `PkgAppUpdates` SDK integrations, and `pkg server` commands continue working unchanged.
- Deployments without App Store Connect credentials configured keep working identically to today, with optional website UDID capture for manual registration.
- In-place re-provisioning keeps storage objects immutable during the lifetime of existing download links so concurrent downloads are never corrupted.

## Implications on adoption

- Automatic Apple registration and profile generation require an operator to create an App Store Connect API key with Device and Profile permissions and add it to the server's deployment secrets.
- Automatic local re-signing requires running `pkg server resign` on a Mac that holds the operator's signing identity in Keychain — using `--poll` alone for zero networking setup, or `--listen` behind a tunnel (such as Cloudflare Tunnel or Tailscale Funnel) combined with `--poll` for instant webhook-driven re-signing plus sleep/offline recovery.
- Adoption is fully reversible: removing the App Store Connect credentials or stopping `pkg server resign` returns the operator to manual device registration and `pkg server publish --allow-provisioning-updates` without affecting existing builds or accounts.

## Scope

- Member device enrollment via `Profile Service` `.mobileconfig` on the website (`Get pkg` onboarding prompt with skip option, real coverage status, and multi-device Settings management).
- Optional App Store Connect integration for checking/registering devices, polling `PROCESSING` → `ENABLED`, and generating `pkg-managed` profiles for apps and extensions.
- In-place artifact re-provisioning (preserving version/build, suppressing general push notifications, emailing newly covered members once `pkg` is ready) and administrator device/webhook management on the website.
- Durable signed outbound webhooks and pending re-provision query on both Cloudflare Workers and Node/Docker.
- `pkg server devices` and macOS `pkg server resign` (one-shot, `--listen`, `--poll`, combined mode, nested extension re-signing, `--dry-run`, `--output json`), regenerated CLI reference, and updated operator guides.

### Out of scope

- Server-side or cloud code signing, or uploading `.p12` signing private keys to `pkg server` (prohibited by [`VISION.md`](../VISION.md)).
- MDM enrollment, standalone `.mobileprovision` delivery over Safari, or bypassing Apple's 100-device quota or `PROCESSING` delay.
- Member groups and per-app download permissions (owned by [Proposal 0010](0010-member-groups-and-app-permissions.md)).
- Release lifecycle webhooks for a separate beta feedback product (tracked in Beads `pkg-8rw`).
- Automatic source recompilation from Xcode on enrollment, or a CLI subcommand to install a `launchd` plist (a minimal `launchd` guide example suffices).

## Preview

- Repository shape: multi-target repository (TypeScript server/web on Workers and Node/Docker, Rust CLI on macOS).
- Artifacts: isolated Workers preview deployment with test App Store Connect API credentials, runnable Docker image behind HTTPS, and an installable local macOS `pkg` CLI binary.
- Access: private preview origin accessible only to invited review accounts; never bind preview deployments or test webhooks to production resources.
- Exercise:
  1. Invite a test member, open `Get pkg` in Safari on a physical iPhone, enroll the device through the `.mobileconfig` profile, and confirm the `301` return shows the captured device and Apple registration state.
  2. Confirm an already-registered member can skip enrollment on `Get pkg` and manage multiple devices in Settings.
  3. Run `pkg server resign --listen` + `--poll` on a Mac with the signing identity in Keychain, verify a webhook triggers re-signing of `pkg` (including `NotificationService`) and another app in place without bumping build numbers or sending "New build" push spam, confirm the member receives the ready email, and install the re-signed `pkg` build on the physical iPhone.
  4. Exercise failure and edge cases: expired/replayed enrollment link, non-iOS browser, unconfigured App Store Connect credentials, Apple `PROCESSING` state, and `--dry-run` in text and `--output json`.
- Cleanup: revoke preview sessions, delete test webhooks, and remove preview resources after review with explicit confirmation while preserving production resources and real Apple device registrations.

## Policies and decisions checked

- `policies/` and `decisions/` contain only their index READMEs; no active policy or decision conflicts with this proposal.
- [`VISION.md`](../VISION.md):
  - **Honors** _"Signing in the cloud or holding signing keys — apps are signed on the operator's Mac; the server never receives a private key"_: the server holds only an App Store Connect API key for device registration and profile downloads, while all code signing stays on the operator's Mac.
  - **Honors** _"The server decides who may download; Apple decides who may install"_ and _"Say only what is known"_: every status shown reflects real Apple registration and actual presence of the device in a build's embedded profile.
  - **Revises** Proposal 0008's historical note that reprovisioning always requires a higher build number by adding explicit in-place artifact re-provisioning while preserving version/build uniqueness.

## Future directions

- Reusing the same signed webhook infrastructure for release lifecycle events (`build.published`, `build.withdrawn`) needed by a separate feedback product (`pkg-8rw`).
- Automatic proactive renewal of expiring provisioning profiles through `pkg server resign` before `profile_expires_at`.
- A convenience subcommand to install and manage the macOS `launchd` background agent for `pkg server resign`.

## Alternatives considered

- **Server-side / cloud re-signing (holding `.p12` private keys on the server):** Would remove the need for a Mac running `pkg server resign`, but violates [`VISION.md`](../VISION.md)'s non-goal against holding signing keys in the cloud and would require a non-Apple signer on Cloudflare Workers.
- **UDID capture only (no App Store Connect API on the server):** Simpler setup, but leaves the operator registering devices and regenerating profiles manually for every new member.
- **GitHub Actions workflow/repository dispatch:** Useful when all app builds run in GitHub Actions, but unnecessary for an operator whose publishing workflow is local on macOS (often driven by an agent) and easily bridged later via the generic signed webhook if ever needed.
- **Webhook-only or polling-only local re-signing:** Webhooks alone can miss events if a Mac sleeps past the outbox retry window; polling alone adds delay or unnecessary traffic. Combining `--listen` with startup catch-up and optional `--poll` provides immediate reaction with guaranteed recovery.
- **Bumping the build number on every re-sign:** Avoids updating an existing artifact in place, but spams existing users with "New build" notifications and updates for unchanged code and breaks alignment with dSYMs and source build numbers.

## Open questions

None blocking the draft. The proposal remains `draft` until the human settles it and authorizes implementation.
