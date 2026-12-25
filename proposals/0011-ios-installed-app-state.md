---
id: proposal.0011
title: Installed iOS App State
authors: [Mark Malstrom]
status: awaiting-implementation
pull-request: https://github.com/gotpkg/pkg/pull/53
issues: []
supersedes: []
---

# Installed iOS App State

## Summary

Show whether each catalog app is installed on this iPhone. Read exact installed versions and build numbers through an independent hotd0g implementation when available, fall back to SDK URL-scheme presence detection, preserve launch reports as history, and compare exact installed builds locally for update badges.

## Motivation

The pkg iOS app currently presents an installation request as “Requested” until an app embedding `PkgAppUpdates` reports a launch. A request does not show whether iOS installed anything, a launch report can describe another device or a copy that has since been replaced or deleted, and an app without the SDK never advances beyond “Requested.” Members cannot reliably tell whether an app is present on the iPhone they are holding, which build it contains, or whether opening the current server build would upgrade or downgrade it.

Mark wants automatic local detection without a setup step. On hotd0g-compatible devices, pkg should inspect the installed bundle itself. Without that capability, apps adopting the SDK's URL-scheme convention can still report current presence and offer an Open action. An app with neither source has an unknown local state rather than a misleading request- or launch-derived substitute.

## Domain grounding

### Established context

- Apple's [`canOpenURL(_:)`](https://developer.apple.com/documentation/uikit/uiapplication/canopenurl(_:)) documentation says that `true` means an installed app registered for the scheme is available. `false` means either that no installed app handles the scheme or that the caller did not declare the scheme in `LSApplicationQueriesSchemes`; those cases are indistinguishable. Apps linked against iOS 27 may declare at most **25** schemes, not the older limit of 50. Opening a URL does not require declaring its scheme.
- `canOpenURL` returns no bundle metadata. Apple's [Information Property List reference](https://developer.apple.com/documentation/bundleresources/information-property-list) defines `CFBundleShortVersionString` as the release version and `CFBundleVersion` as the build version. A development- or ad-hoc-signed app bundle also carries `embedded.mobileprovision`; pkg already reads its team identity while publishing. Neither value is available from a URL-scheme query.
- The [hotd0g README](https://github.com/lostfnm/hotd0g) describes an unpatched sandbox escape using Shortcuts bookmark resolution and File Provider traversal. It documents read/write access to mobile-owned files under app data containers, Media, and mobile Library on iOS 15 through 27.3 RC. It does not establish compatibility with every iOS 27.x build or demonstrate enumeration of `/private/var/containers/Bundle/Application`, where installed app bundles and their `Info.plist` files live.
- [Facet](https://github.com/huami1314/Facet) demonstrates hotd0g integration in a sideloaded SwiftUI app. Its Home Screen integration reads SpringBoard `IconState.plist` for bundle IDs; that is neither a complete installed-app inventory nor a version source. Its compatibility claims are upstream claims, not device evidence for pkg.
- Repository evidence in [proposal 0008](0008-personal-app-store.md) already established that `canOpenURL` does not report an installed build and that an installation handoff is not an installation. Current `CallerAppState` in [the API schema](../services/api/openapi.json) contains only the latest request, latest SDK launch report, and a numeric update comparison.
- Both [hotd0g](https://github.com/lostfnm/hotd0g/blob/main/LICENSE) and [Facet](https://github.com/huami1314/Facet/blob/main/LICENSE) are GPL-3.0 projects. pkg is MIT-licensed. Mark selected an independent implementation from the published vulnerability mechanics, with no copied or translated GPL source, rather than vendoring either project or requiring a separate helper app.

### Relevant constraints and principles

- **Presence, build evidence, history, and events are different facts.** Current presence answers whether this logical app is on this iPhone now. Bundle metadata identifies the installed build now. A launch report identifies a build that ran at an earlier time. An installation request records an event and proves neither presence nor execution.
- **Logical app identity remains signing team plus bundle identifier.** Bundle metadata must match both. A matching bundle ID signed by another team is not the catalog app's installed build.
- **Unknown is a required state.** Access denial, a patched exploit, an incomplete read, an undeclared URL scheme, a scheme beyond Apple's cap, and an app with neither detection source must not become “Not installed.”
- **Automatic detection remains read-only in effect and purpose.** pkg may obtain a broad sandbox extension but reads only the installed bundle's `Info.plist` and provisioning profile needed for catalog correlation. It never writes to another app's bundle or data container, reads user documents, imports persistent sandbox tokens, or sends an inventory to the server.
- **SDK presence needs a static scheme convention.** Each participating app registers `pkg-<sha256(bundleID)>`, where the suffix is lowercase hexadecimal SHA-256 over the bundle identifier's exact UTF-8 bytes. Hashing avoids case-insensitive URL-scheme collisions and punctuation or length problems in raw bundle IDs. A Swift package cannot add this entry to the host app's `Info.plist`; adoption requires a host-project change.
- **URL-scheme detection is presence-only.** Neither a server launch report nor any local launch record can be promoted to current-build evidence because `canOpenURL` is true. Whenever the SDK activates with a known server origin, it writes a new nonsecret local launch record, with a fresh identifier, into the existing shared keychain group. A different record identifier observed after the presence check proves that build `B` at version `V` ran on this iPhone after pkg found the app; pkg shows it as **Last ran V (B)**. It never proves that `B` is installed now: another build with the same bundle ID and presence scheme can replace it after that launch, and until the replacement runs, neither `canOpenURL` nor the record store can detect it. A server report cannot establish even the launch correlation because it aggregates the member's devices.
- **Update comparison stays on this iPhone and uses only exact installed-build evidence.** pkg compares numeric version then build using the existing release grammar, and only when installed-bundle metadata identifies the build installed now. Local launch evidence leaves update availability Unknown regardless of how its numbers compare. Publication remains forward-only, so server publication chronology and numeric ordering agree for retained releases. A numerically newer current release receives update treatment; a numerically older current release is a manual downgrade, not an update. No installed version/build leaves the device for comparison.

### Quality bar

- A compatible device reports exact installed version/build for SDK and non-SDK apps, including apps that have never launched since installation, and reports deletion after the bundle disappears.
- Without hotd0g, a scheme-enabled SDK app reports Installed with unknown version/build; a new on-device SDK launch record adds Last ran V (B) but never Update, Reinstall, or downgrade treatment, so replacing that build with another same-scheme build before it runs leaves no stale claim. A non-SDK app reports Unknown. A declared scheme with no handler reports Not installed only when every retained release is known to be scheme-capable; a possible pre-scheme rollback produces Unknown.
- An app updated or removed while pkg is not running is re-evaluated when pkg becomes active. A completed installation handoff never changes local state by itself.
- When exact bundle metadata identifies the installed build, a numerically newer current release receives update treatment, and a numerically older current release receives no update badge and is clearly identified as a downgrade if the person installs it. The same rule applies to server-published and external installed builds.
- Update comparison is entirely local. The server receives no installed version/build, presence bit, device identifier, or inventory for this feature.
- Existing servers, pkg builds, SDK apps, and published IPAs continue working. Missing capabilities degrade only the affected evidence dimension.

### Remaining uncertainty

- Physical-device validation must establish whether the independent hotd0g implementation can enumerate installed bundle containers and read each target's `Info.plist` and `embedded.mobileprovision` on the supported iOS 27.x builds. Upstream's documented data-container access does not prove this. If exact bundle metadata cannot be read, implementation must return to proposal review rather than substitute Home Screen state or data-container presence.
- URL-scheme false negatives are possible for a pre-adoption copy that does not yet register the new scheme. The migration behavior below must be exercised with such a copy so it is not treated as proof of deletion.

## Existing baseline

- [`apps/apple/README.md`](../apps/apple/README.md) owns the current contract: catalog rows show Requested or the newest build that ran, installation handoff shows Requested, and apps without the SDK never provide launch evidence. Preserve the warning that opening an `itms-services` URL is only a request, and retain SDK launch reports as separate history.
- [`CallerAppState` in `packages/apple/PkgApp/Sources/PkgDomain/Catalog.swift`](../packages/apple/PkgApp/Sources/PkgDomain/Catalog.swift) combines request and report state supplied by the server. [`AppAction`](../packages/apple/PkgApp/Sources/PkgContent/AppAction.swift) and [`AppRow`](../packages/apple/PkgApp/Sources/PkgContent/AppRow.swift) derive Install, Reinstall, Update, and row text from it. Preserve these surfaces while giving them a local-state input with explicit evidence semantics.
- [`PkgAppUpdates`](../packages/apple/PkgAppUpdates/README.md) already reports version/build on launch and provides the lifecycle needed to refresh after returning to pkg. It has no URL-scheme convention today. Preserve its optional SDK model and do not require SDK adoption for hotd0g metadata reads.
- Server IPA inspection already reads app `Info.plist`, signed entitlements, and provisioning profiles. Artifact rows already retain numeric version/build keys and `publishedAt`, and catalog presentation already loads an app's releases. Extend this inspection and release data rather than introducing another app identity or release model.
- Facet is prior art for operating hotd0g from Swift, not reusable implementation or a metadata baseline. Its SpringBoard icon-state scan is deliberately rejected because apps need not appear on the Home Screen and icon state carries no installed build.

## Proposed solution

Use the strongest local evidence available, automatically and independently for each catalog app:

```text
Exact bundle metadata readable
  -> Installed at the exact version/build; compare with current server release
Exact metadata unavailable, SDK presence scheme declared and handled
  -> Installed; version/build Unknown; offer Open
  -> after a new local SDK launch record: also show Last ran V (B); update availability stays Unknown
Exact metadata unavailable, scheme declared and not handled
  -> Not installed when every retained release is scheme-capable; otherwise Unknown
No usable exact-metadata or declared-scheme evidence
  -> Unknown; retain server launch reports only as history
```

The hotd0g path is an independent MIT-licensed reader inside pkg, restricted to installed-bundle metadata. The public-API path uses `pkg-<sha256(bundleID)>://` and needs no sandbox escape. pkg re-reads local state on activation, on explicit refresh, and for a bounded period after an installation handoff; the handoff itself changes no presence or build state.

For update treatment, pkg compares the current artifact with the exact installed version/build read from the bundle on this iPhone, numerically by version then build. A newer current release receives Update treatment. An older current release receives no update badge and is identified as a downgrade if the person chooses to install it. This works for server-published and external builds without a comparison request or artifact-provenance assumption. A local launch says only which build last ran here, so it never produces Update, Reinstall, or downgrade treatment.

## Detailed design

### Current sources and contract homes

- [`VISION.md`](../VISION.md): on acceptance, extend **Say only what is known** with the distinction between current local bundle evidence, current URL-handler presence, launch history, and installation requests. Keep “only a launch report says that a build ran”; local bundle metadata says that a build is installed, not that it ran.
- [`apps/apple/README.md`](../apps/apple/README.md): replace the Catalog and Installation handoff paragraphs that leave non-SDK apps at Requested with the local-state contract below. Add the evidence-source, refresh, migration, privacy, Open-action, and Last ran rules, and specify the SDK-owned local launch records in the existing shared keychain group. Keep server launch reports and requests as distinct history.
- [`services/api/openapi.json`](../services/api/openapi.json): add the current app's enabled presence scheme and whether every retained release is known to contain it. Add a candidate-free, read-only publisher operation that returns enabled scheme strings for building pkg before project preparation; ordinary publication preflight remains unchanged. Keep `CallerAppState` and every installation/launch-report schema unchanged; no local observation is added to the API.
- [`services/api/README.md`](../services/api/README.md): document scheme inspection and the scheme-list authorization: an administrator session or an automation credential allowed to publish the server's configured pkg app may read it, while a credential scoped only to other apps is refused. It grants no general catalog access. Local presence/build/update state never reaches the server.
- [`packages/apple/PkgAppUpdates/README.md`](../packages/apple/PkgAppUpdates/README.md) and its DocC catalog: specify the deterministic presence scheme, host `Info.plist` adoption, the fact that a Swift package cannot register it automatically, and the local launch record written on activation when the SDK knows a server origin. Existing server update checks and launch-report wire contracts and cadences remain unchanged.
- [`crates/pkg-core/src/lib.rs`](../crates/pkg-core/src/lib.rs) and [`crates/pkg/docs/server.md`](../crates/pkg/docs/server.md): specify server IPA scheme inspection and the build-time handoff that puts the server's enabled presence schemes into pkg's `LSApplicationQueriesSchemes`. `pkg server publish --dry-run` reports the schemes that would be included and any excluded by the cap. No new command or interactive prompt is needed.
- [`guides/adding-in-app-updates.md`](../guides/adding-in-app-updates.md): teach scheme adoption, the requirement to publish the app and then rebuild pkg so it can query the scheme, the 25-scheme limit, why presence does not reveal the installed version/build without hotd0g, and why a later launch shows only the build that last ran.
- [`guides/pkg-server.md`](../guides/pkg-server.md) and [`guides/publishing-ios-apps.md`](../guides/publishing-ios-apps.md): replace the Requested-only member workflow with the evidence matrix and document publication, republishing, migration, and local-only comparison privacy. The website continues to list SDK launch reports, not this iPhone's local inventory. Publication remains forward-only; this proposal adds no downgrade-publish exception.

### Local observation and identity

- Introduce a local app-state model that keeps presence separate from build evidence. It represents at least: unknown; not installed; installed with unknown build; installed with exact bundle-read version/build; and installed with a newly launch-reported Last ran version/build. Only the exact case is current-build evidence. A request or an old launch report cannot populate any build evidence.
- The independent hotd0g adapter attempts to enumerate installed app bundles and read only `Info.plist` and `embedded.mobileprovision`. It matches `CFBundleIdentifier` and the profile's team identifier to the catalog app's bundle ID and team ID, and reads `CFBundleShortVersionString` and `CFBundleVersion` verbatim.
- A complete, successful inventory with no matching bundle establishes Not installed. A matching bundle ID signed by another team is reported as a different-team copy, never as this catalog app's build. Missing profiles, duplicate matches, malformed required metadata, partial enumeration, denied paths, and unsupported OS behavior establish Unknown and permit positive URL-scheme presence fallback; they never establish Not installed. In particular, a negative scheme query cannot override an unresolved candidate found by the exact inventory.
- The adapter never uses write APIs, modifies files, grants access to app data containers for this feature, or persists sandbox extensions. A failure releases acquired resources and falls back independently for each app. No GPL source, binary, entitlement file, or external helper is bundled.
- Local observations live only in memory for the active connection and are discarded on sign-out or server switch. A successful observation is refreshed when pkg becomes active, when the person refreshes, and after a handoff until the state changes or a bounded retry budget expires. A stale in-memory result is identified by its observation time and is not presented as a fresh read while a refresh fails.

### SDK URL-scheme presence and Open

- The presence scheme for bundle identifier `B` is the literal `pkg-` followed by lowercase hexadecimal SHA-256 of the exact UTF-8 bytes of `B`, without normalization or lowercasing before hashing. The registered URL is `<scheme>://`; `LSApplicationQueriesSchemes` contains the scheme without `://`.
- An SDK app opts in by registering that scheme in `CFBundleURLTypes`. Server IPA inspection recognizes the exact computed scheme and stores per-artifact `presenceScheme` plus an inspection timestamp: timestamp present with a scheme means enabled, timestamp present without one means disabled, and no timestamp means not yet inspected. This tri-state is required; one nullable scheme cannot distinguish disabled from unknown. The catalog exposes the current artifact's enabled scheme, or null, and a separate `allReleasesHavePresenceScheme` flag that is true only when every retained artifact is inspected and enabled. Re-signing preserves the scheme. Existing artifacts without an inspection timestamp remain unknown until a genuinely new build or a re-sign operation re-inspects them; idempotently re-uploading identical bytes does not backfill metadata.
- Building pkg obtains enabled schemes through a candidate-free `GET /publishing/presence-schemes` operation, not general catalog access or release preflight. The pkg project's `pkg-server.toml` sets `presence-schemes-from-server = true`. Before `prepare`, pkg calls this operation with the same administrator session or automation credential used to publish. The server permits it only for an administrator or a credential that may publish the server's configured pkg app; a credential scoped only to other apps is refused. The response is a de-duplicated array of enabled scheme strings in catalog order, with no app names, IDs, or versions and no `GET /api/apps` permission. This explicit pkg-build authorization covers the visibility of other apps' scheme hashes rather than expanding ordinary scoped-publisher credentials.
- Before running `prepare`, `pkg server publish` seeds the selection with pkg's own computed scheme even when the currently published pkg build predates scheme support, appends the returned schemes in their supplied order, de-duplicates, and applies the 25-entry cap. It passes the result as a comma-separated `PKG_PRESENCE_SCHEMES` value in the preparation command's child environment. pkg's Tuist manifest translates that value into `LSApplicationQueriesSchemes` and registers the first, self scheme alongside the existing `pkg-server` scheme in pkg's own `CFBundleURLTypes`; reserving a self slot without registering it is forbidden. A freshly generated project without the value declares no query schemes and registers only `pkg-server`, so it uses exact detection or Unknown for other apps; rebuilding an already generated project without regenerating it retains whatever declarations that project contains.
- Scheme selection is deterministic, with pkg's own scheme first and the remaining enabled apps in catalog order. A scheme omitted because it was published after the pkg build or exceeded the cap produces Unknown, never Not installed. The build and dry-run receipts name included and omitted schemes; dry run performs the same scheme-list read without running `prepare` or writing project files. Adopting or changing a scheme requires publishing a new pkg build for public-API detection to change.
- `canOpenURL == true` establishes Installed with unknown build under the operator-controlled-app trust model when no exact metadata is available and enables an Open action. The scheme is publicly computable and the API verifies neither the handler's bundle ID nor its team; Mark accepted this residual spoofing/identity limitation for SDK fallback. It is not cryptographic identity evidence.
- URL-scheme presence identifies a bundle-scheme handler, not a signing team. If the accessible catalog contains the same bundle ID under more than one team, public-API detection produces Unknown for those apps; exact bundle metadata is required to distinguish them.
- A negative query establishes Not installed only when the scheme is declared in this pkg build, no unresolved exact-inventory candidate exists, and `allReleasesHavePresenceScheme` is true. Otherwise it establishes Unknown. Aggregate server launch reports, absence of a report, and historical local launch records play no role in this negative decision.
- This migration rule keeps a possibly pre-scheme local copy Unknown when the server has disabled or uninspected historical releases, even after a scheme-capable build ran locally: that historical launch does not rule out a later rollback to a pre-scheme build. New apps whose every retained release contains the scheme support Not installed immediately, subject to the operator-controlled-app trust model above. Backfilling every retained release can establish the same guarantee for an older app.
- On every activation where the SDK knows a server origin from `pinnedOrigin` or a readable shared update credential, including every return from the background, the SDK writes a local launch record containing a fresh random identifier, that origin, team, bundle identifier, version, build, launch time, and the registered presence scheme or null. Without a known origin it writes no record, so presence remains available but version/build stays Unknown. The record uses a nonsynchronizing, this-device-only generic-password item in the existing `dev.gotpkg.pkg.updates` keychain group, keyed by server origin and the hashed bundle identity. Any app already trusted with that group can write or read these records; they contain no credential and authorize no operation. `reportsLaunches` continues to control network reports only; it does not disable this local record. Server launch reports keep their existing cadence and remain separate history.
- Open launches the scheme URL without credentials or parameters. pkg remembers the local launch record identifier at the successful presence observation, then accepts only a different identifier with matching origin, team, and bundle ID as new launch evidence for this iPhone, presented as Last ran V (B). This avoids server-clock comparisons, same-build relaunches, and reports from another device. A record already present before that observation shows no build. The app always distinguishes Last ran from an exact bundle read.
- Last ran is not current installed-build evidence. Installing another build with the same bundle ID after the accepted launch keeps the scheme registered and writes no record until it runs, so pkg cannot detect the replacement. Update availability for Last ran evidence is therefore Unknown regardless of numeric comparison, and it never produces Update, Reinstall, downgrade context, an Updates-tab entry, or a badge. Because no current-build claim exists, an undetected replacement leaves none stale.
- Signing out discards pkg's derived local observations and stops using records for that connection. The SDK-owned records may remain after sign-out, deletion, or reinstall, but presence and the fresh-identifier rule prevent them alone from establishing current state. A later sign-in uses only records matching its server origin.

### Local update comparison and presentation

- pkg compares exact installed-bundle version/build evidence with the catalog's current artifact using `NumericVersion`: version first, then build, with equivalent components treated as equal. Last ran evidence and unknown builds are not compared. No server request or historical-artifact provenance matching is involved. The comparison works identically for a build published by this server, an Xcode build, and a build from another source.
- A numerically newer current artifact produces update notification treatment, Updates-tab inclusion, badges, and Update labeling when that artifact is available. A numerically older current artifact produces no update badge; choosing it is labeled as a downgrade and retains the existing warning about older builds and app data. An equivalent current artifact offers Reinstall.
- Publication remains forward-only and existing `publication.not-newer` and CLI build-number rules are unchanged. Consequently this proposal creates no later-published numeric downgrade. Making an older retained build current changes neither its numeric ordering nor its publication timestamp and does not fabricate an update badge.
- If the observed version/build is not valid under pkg's numeric grammar, update availability is Unknown rather than lexically ordered; exact metadata still displays the observed strings. With Unknown or Last ran build evidence, pkg makes no current-device update comparison.
- Exact installed version/build and Last ran version/build remain visible independently of update availability. Server SDK launch history remains visible as history and push notifications for newly published builds remain unchanged. Existing `CallerAppState.updateAvailable` and website installation-history behavior remain unchanged for compatibility.

### Actions and failure behavior

- An exact installed build equivalent to the current artifact offers Reinstall. A numerically newer current release offers Update as an upgrade. A numerically older current release offers Install with downgrade context. Not installed offers Install. Installed presence with an unknown build or only Last ran evidence offers Install without claiming it will reinstall, upgrade, or downgrade. Existing installability and handoff states still take precedence while a request is active.
- Requested remains the immediate handoff action state only; it is not the app's installed-state label. Once the handoff finishes, the primary local state is the latest actual observation. Server launch reports appear only in the separate history presentation.
- If exact detection and URL-scheme detection are both unavailable, the primary state is Unknown even when Requested or Ran history exists. A catalog refresh failure leaves the last local observation identified by its observation time and makes update availability Unknown until current release metadata is available again.

## Compatibility

- Existing SDK apps keep working without adopting a scheme. Their public-API local state is Unknown until they adopt a new SDK version, write local launch records, and publish a new build with the scheme; hotd0g-capable devices can still read exact metadata. Existing server launch reports and self-update behavior are unchanged.
- Existing published artifacts gain nullable scheme and inspection-timestamp metadata with no migration-time IPA rewrite. A genuinely new build or a re-sign operation that re-inspects the IPA records the capability; re-uploading identical bytes does not. Re-signing preserves the artifact's version/build and scheme.
- Adding a scheme to an app and rebuilding pkg are additive. Older pkg builds ignore new API fields. Newer pkg builds connected to an older server retain exact local presence/build display and numeric updates, but public-API scheme fallback and publisher scheme-list population are unavailable until the server upgrades.
- Apple's 25-entry limit makes public-API detection a bounded capability. Excess or newly published apps remain Unknown unless exact bundle metadata is available; undeclared schemes and known pre-scheme migration cases never become Not installed.
- No server inventory migration or persisted local observations are introduced. Signing out or replacing the server discards local observations and leaves server history unchanged.

## Implications on adoption

- Exact automatic detection requires a hotd0g-compatible iOS build. Apple may patch it at any time; unsupported devices automatically use URL-scheme or Unknown states.
- SDK apps opt into public-API presence by adding the computed scheme to their host target's `Info.plist` and publishing a build. The operator then publishes a new pkg build containing the query declaration. This is reversible by removing the scheme and publishing both apps again.
- A server can expose at most 25 schemes to one pkg build. Operators with more enabled apps can rely on exact detection for the remainder; no additional service, secret, MDM profile, jailbreak, or separate helper app is required.
- The independent implementation adds private Apple XPC/File Provider interfaces to pkg's device-only code path. Simulator and public-API tests use a fake exact-metadata provider and do not claim device exploit compatibility.

## Scope

- Independent read-only hotd0g installed-bundle inventory and metadata reader, with physical-device validation and resource cleanup.
- Local presence/build evidence model, automatic refresh and fallback, Open action, migration handling, and updated catalog, detail, history, and Updates surfaces in pkg.
- Deterministic SDK URL-scheme convention, local launch records in the existing shared keychain group, server IPA inspection and artifact metadata, pkg build-time query-scheme population with the iOS 27 cap, and dry-run reporting.
- Candidate-free publisher scheme-list operation on Workers and Node/Docker with pkg-build authorization, deterministic cap handling, and local numeric upgrade/downgrade classification tests.
- SDK, CLI, server, and member documentation plus simulator/fake-provider tests and the physical preview below.

### Out of scope

- Copying, translating, vendoring, or dynamically loading hotd0g or Facet GPL source or binaries.
- Writing to other apps' containers or bundles, modifying SpringBoard, reading user content, accessing the Keychain through the exploit, jailbreaking, or installing a persistent helper.
- A server-synchronized device inventory, cross-device local presence, website display of local state, or changes to SDK launch-report retention and website numeric update flags.
- MDM, private `LSApplicationWorkspace` inventory APIs, App Store distribution, silent installation or removal, and automatic opening of apps to obtain a launch report.
- More than 25 public-API query schemes in one pkg build; excess apps use exact detection or Unknown rather than a second selection UI or dynamic `Info.plist` mutation.
- Changing the SDK's own numeric self-update offer algorithm or push-notification publication policy.

## Preview

- Repository shape: multi-target repository with a native iOS app, SDK, Rust publisher, and TypeScript server on two runtimes.
- Artifact: a private preview server deployment and a development-signed pkg build published through pkg, plus new scheme-enabled `UpdatesSample` and non-SDK `PlainSample` builds. This is the cheapest realistic exercise because `canOpenURL`, installed bundle containers, provisioning profiles, deletion, and hotd0g cannot be validated in Simulator.
- Access: Mark's registered, hotd0g-compatible physical iPhone connected to the private preview server; production apps, member data, and signing resources are not used.
- Exercise: verify absent, requested-but-not-installed, installed-without-launch, current, older, newer, deleted, and different-team copies; verify exact version/build for both samples; disable exact access to verify scheme-only Installed/Unknown-build, Open followed by a new local launch record shown as Last ran with no Update, Reinstall, or downgrade treatment, a same-scheme replacement installed after that launch leaving no stale claim, stale-record rejection, false-after-delete with complete-release capability evidence, and Unknown for PlainSample; exercise a pre-scheme installed copy, a rollback to one after a scheme-capable local launch, an unresolved exact-inventory candidate, an undeclared scheme, and the 25-scheme overflow; publish numerically newer releases and verify exact-read badges, Updates inclusion, labels, and actions; make an older build current and verify no update badge plus accurate manual downgrade context; verify external builds use the same local numeric comparison and no observation reaches the server.
- Completion cleanup: remove preview sessions and builds and destroy preview resources only with explicit confirmation. Do not publish the exploit-enabled preview to production or a release without the normal acceptance and release authorization.

## Policies and decisions checked

- `policies/` and `decisions/` contain only their index READMEs; no active policy or decision applies.
- [`VISION.md`](../VISION.md) — honors **The server decides who may download; Apple decides who may install** by observing local state without changing installation authorization. Extends **Say only what is known** so presence, exact installed build, launch history, and requests remain distinct and failed detection becomes Unknown.
- [`LICENSE`](../LICENSE) and the repository's MIT-only licensing rule — the implementation is independent and copies no GPL source or binary; upstream projects receive research acknowledgment only.

## Future directions

- A server-side operator preference for prioritizing which apps occupy the 25 query-scheme slots could supplement deterministic catalog order if larger catalogs need it.
- A future iOS API that exposes installed bundle metadata publicly could replace both private metadata access and launch-dependent identification without changing the evidence model.
- A separately proposed relaxation of forward-only publication could introduce intentional numeric downgrade releases; that would require revisiting update semantics and artifact-provenance evidence rather than assuming this proposal's local numeric rule still suffices.

## Alternatives considered

- **Keep launch reports as the only installation evidence** — preserves the current simplicity but leaves non-SDK apps at Requested and cannot distinguish a deleted app or another device's report from current local presence.
- **URL schemes for every app, with no hotd0g path** — uses public APIs and supplies Open, but the iOS 27 limit is 25, existing apps need migration, and presence alone cannot read version/build. Mark selected it as the SDK fallback rather than the sole mechanism.
- **Treat an old launch report plus current scheme presence as the exact installed build** — rejected because replacement without a later launch makes the pair stale.
- **Treat a fresh local launch after positive presence as the current installed build and compare it** — rejected by Mark. A same-scheme replacement installed after the accepted launch is undetectable until it runs, so Update, Reinstall, or downgrade claims derived from the launch could go stale. The selected model shows the launch as Last ran and keeps update availability Unknown until exact bundle metadata confirms the installed build.
- **Transient server chronology comparison** — rejected after Mark chose to keep publication forward-only. Under that rule chronology and numeric ordering agree for retained releases, so an API would add network and privacy surface without changing results. Local numeric comparison also handles external builds without claiming artifact provenance.
- **Persist a device inventory and synchronize it to every client** — rejected in favor of current-device display and local comparisons with no observation records sent to or stored by the server.
- **Vendor hotd0g or Facet, or require Facet as a helper** — rejected because of GPL incompatibility with pkg's MIT licensing and the setup and broad-token persistence a helper would add.
- **Read SpringBoard Home Screen state as the inventory** — rejected because App Library-only and otherwise hidden apps are absent and icon state contains no installed version/build.

## Open questions

None.

## Acknowledgments

hotd0g's authors published the vulnerability mechanics and proof of concept; Facet demonstrated integration in a sideloaded SwiftUI application. Mark supplied the URL-scheme presence approach, selected the hashed pkg scheme, accepted its controlled-app trust boundary, chose local numeric update comparison, and limited it to exact installed-bundle evidence so a local launch is shown only as Last ran.
