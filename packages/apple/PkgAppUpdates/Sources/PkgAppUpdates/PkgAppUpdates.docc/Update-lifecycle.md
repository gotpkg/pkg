# Update lifecycle

Understand when the SDK checks, requests installation, records a local launch, and reports launches.

## Overview

``UpdateController`` does network work only while the app is active, shares one request among concurrent checks, and discards any result that arrives after the lifecycle that started it has ended.

### Activity

The controller follows an ``AppActivityObserving`` source; by default ``ApplicationActivityObserver`` reports `UIApplication`'s become-active and resign-active notifications, starting with the current application state. Every activation, including a return from the background, writes a new local launch record when the server origin is known. Becoming active also checks immediately, evaluates a server launch report, and retries a pending report. Resigning active cancels checks, server reports, and installation requests that have not reached iOS yet.

### Checks

A check happens when the app becomes active, when the app calls ``UpdateController/checkForUpdates()``, and every ``UpdateConfiguration/checkInterval`` while the app stays active. While the app is inactive, ``UpdateController/checkForUpdates()`` returns without checking.

Each check reads pkg's shared keychain item, verifies its origin against ``UpdateConfiguration/pinnedOrigin`` and its expiry, and sends the app's team, bundle identifier, version, build, and iOS version to the server. A credential problem settles the status without contacting the server.

Concurrent checks share one request and return after its result is applied. Cancelling a caller ends that caller's wait at once; the request itself is cancelled, and its result discarded, once neither a caller nor polling still waits for it. A result that finishes after the app resigned active is discarded, even if the app has become active again and started a newer check.

When the server answers `429` or `503` with `Retry-After`, the SDK sends nothing to it until that time: requested checks return immediately, launch reports stay pending, and installation requests fail with ``UpdateFailure/serviceUnavailable(retryAfter:)``. Polling resumes after the later of the interval and the retry time.

Responses over 256 KiB, malformed JSON, missing or mistyped members, duplicate member names, and offers that are not newer than the running build produce ``UpdateStatus/failed(_:)``. Unknown members are ignored so the server can add fields without breaking older releases of the SDK.

### Installation

Polling never creates an installation grant. ``UpdateController/requestInstallation()`` and automatic installation follow the same steps:

1. Confirm that the release is still the controller's current offer and the app is active.
2. Confirm that the release's provisioning profile has not expired and that this iOS version meets its minimum. If either fails, the status becomes ``UpdateStatus/updateUnavailable(_:_:)``.
3. In automatic mode only: skip a release already prompted for this server origin, bundle identifier, and artifact ID; record the prompt; run the preparation handler; and confirm steps 1 and 2 again.
4. Request a grant for exactly that artifact. If the server refuses because the offer is no longer current, check again and return ``InstallationOutcome/offerChanged``.
5. Confirm step 1 again, then hand the `itms-services` URL to ``InstallationHandling``.

A request returns ``InstallationOutcome/handedOff`` when iOS accepted the URL. That is not evidence of installation: the app learns that a new build is running only when that build launches. After the handoff, iOS typically shows a confirmation that makes the app resign active; this does not change the outcome.

### Local launch records

Each activation with an origin from ``UpdateConfiguration/pinnedOrigin`` or a readable shared update credential writes a local record with a fresh random ID, origin, team, bundle identifier, version, build, launch time, and registered presence scheme or null. No known origin means no record, even if the presence URL scheme is registered. The record is a nonsynchronizing, this-device-only generic-password item in the existing `dev.gotpkg.pkg.updates` shared group, keyed by server origin and hashed bundle identity. It contains no credential, grants no operation, and can be read or written by apps already trusted with that group. ``UpdateConfiguration/reportsLaunches`` affects network reports only.

pkg shows a record's build as the one that last ran on this device only when its ID changes after a successful URL-scheme presence observation and its origin, team, and bundle ID match. No record identifies the currently installed build, because a same-scheme replacement writes nothing until it runs, so pkg compares no launch record with the current release. Signing out clears pkg's derived observations; the SDK-owned keychain record may remain, but a later connection uses only records for its origin. Exact bundle reads identify an installed build without a launch or SDK adoption.

### Server launch reports

When ``UpdateConfiguration/reportsLaunches`` is `true`, the controller sends a server launch report the first time each process becomes active, whenever its build differs from the last delivered report, and otherwise when it becomes active at least 24 hours after the last delivered report. The installation ID is random, kept in the app's `UserDefaults`, and therefore regenerated after the app is reinstalled. Undeliverable reports stay pending, the newest replacing any older one, and are retried when the app becomes active or checks again. A report the server refuses as invalid is dropped. Server reports remain history across the member's devices, not current-device presence or build evidence.
