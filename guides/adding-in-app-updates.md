---
id: guide.adding-in-app-updates
title: Add In-App Updates
---

# Add In-App Updates

## What it does

`PkgAppUpdates` is an optional Swift package for apps you publish to your pkg server. An app that embeds it notices a newer build while it is open, offers it in place, asks iOS to install it, and tells the server which build is running, without the member opening pkg. It uses a limited credential that pkg, signed in on the same iPhone, shares with apps signed by the same Apple team, so the app never shows a sign-in of its own. Apps without the package lose nothing: members install and update them through pkg and the server's website.

The [package's README](../packages/apple/PkgAppUpdates/README.md) and its DocC documentation own the API and the update lifecycle. The `/api/updates/v1` operations in the [API reference](../services/api/openapi.json) own the wire protocol, and the [pkg app contract](../apps/apple/README.md) says how pkg keeps the shared credential. Publishing the app is covered in [Publish iOS Apps](publishing-ios-apps.md).

## How to use it

### Check the requirements

- The app's deployment target is iOS 17.0 or later. The package supports every public release from iOS 17.0 through the newest 27.x.
- The app is signed by the same Apple team as the server's build of pkg, the team in the server's `PKG_SERVER_PKG_TEAM_ID`. Apps from any other team cannot read pkg's credential.
- The app has the Keychain Sharing entitlement for `$(AppIdentifierPrefix)dev.gotpkg.pkg.updates`.
- The app is published to the server with `pkg server publish`, and the member has pkg installed and signed in to that server.

### Decide whether to trust the app

Every app in the `dev.gotpkg.pkg.updates` keychain group can read pkg's update credential, and the server cannot tell those apps apart: the bundle identifier an app sends is its own claim. An app with the entitlement can therefore check for and request installation of the current build of any app your team publishes to the server, and send launch reports, as the member signed in to pkg. It cannot list the catalog, read other members' data, change the account, publish, withdraw builds or register for notifications. Give the entitlement only to apps you build and trust as much as pkg itself.

### Add the package

In Xcode, choose File > Add Package Dependencies, enter `https://github.com/gotpkg/pkg`, and add the `PkgAppUpdates` library to your app target. The repository's root package exposes only that library, so the dependency brings no CLI or server code, and the package has no third-party dependencies. Choose a version rule that starts at the first pkg release whose release notes list `PkgAppUpdates`; the package follows pkg's version numbers, and a breaking change gets a new major version.

### Add the keychain group

In the app target's Signing & Capabilities, add the Keychain Sharing capability and add the group `dev.gotpkg.pkg.updates`. Xcode stores it with your team prefix, as `$(AppIdentifierPrefix)dev.gotpkg.pkg.updates`. If the list already holds your app's own group, keep that one first: the first group is where the app's own new keychain items go, and a shared group in first place would expose them to every app in it.

### Create the update controller

Create one `UpdateController` when the app starts and keep it for the app's lifetime. The keychain group is the same one with your team ID written out:

```swift
import PkgAppUpdates

let configuration = try UpdateConfiguration(
    keychainAccessGroup: "ABCDE12345.dev.gotpkg.pkg.updates",
    installationMode: .automatic()
)
let updates = UpdateController(configuration: configuration)
```

The controller follows the app's activity by itself. It checks when the app becomes active and every 15 minutes while it stays active, or at the `checkInterval` you set, at least 60 seconds. It stops checking while the app is inactive. Its observable `status` tells the app what to show: up to date, a newer build with its version, build and notes, a newer build that is expired or needs a newer iOS, an app the server does not know, or one of the connection problems below. `isRunningBuildWithdrawn` says whether the server withdrew the build that is running. The app owns all copy and appearance; `UpdateAction` and `UpdateActionButton` supply the actions and their enabled state for SwiftUI and UIKit.

### Choose manual or automatic installation

Installation is manual unless you choose otherwise. The app shows the offer, and when the person asks, it calls `await updates.requestInstallation()`. The SDK checks again that the offer is still current, that its profile has not expired and that the iPhone's iOS version is new enough, then requests a fresh download link for exactly that build and hands it to iOS. A result of `.handedOff` means iOS accepted the request; iOS installs the build and reports nothing back.

With `installationMode: .automatic()`, the SDK also asks iOS to prompt once per server, app and build, and remembers that in the app's own defaults. It never prompts while the app is inactive, and dismissing the prompt does not bring it back; the manual action stays available. Pass `.automatic(preparation:)` to save work before the prompt: if that handler fails or is cancelled, nothing reaches iOS. The SDK never forces an update, quits the app or deletes data.

### Handle pkg not being connected

When the member has not installed pkg, has signed out of it, or has not opened it for 30 days, the shared credential is missing, revoked or expired. `status` is then `.pkgMustConnect`, and `await updates.openPkg()` asks iOS to open pkg, which signs in or renews the credential; the next check picks it up. It returns whether iOS opened the link, which it cannot do when pkg is not installed, so offer the server's website as the way to get pkg. The SDK never shows the server's sign-in itself. Separate states cover a missing keychain entitlement, an unreadable credential, a server other than the one you pinned with `pinnedOrigin`, and an app signed by a team other than pkg's. None of them crashes.

### Understand launch reports

Unless you pass `reportsLaunches: false`, the SDK tells the server which build is running: the first time each process becomes active, whenever the build changes, and otherwise at most once a day. A report holds a random installation ID that the app keeps in its own container, plus the team, bundle identifier, version, build and iOS version. Deleting and reinstalling the app creates a new ID. The server links the report to the member whose pkg sent it and keeps the latest one per member and installation, with when it was first and last seen.

Members see their own installations and can delete them; administrators see each member's latest reported build of each app. Records unseen for 180 days, and all records of a removed member, are deleted. A report is the server's only evidence that a build ran, and it says nothing about whether the app's data survived. With reporting off, the server knows only that installation was requested, as for apps without the SDK. Reporting is on by default, so tell your members that the app reports its build, or turn it off.

### Ship the first SDK build

The first build that contains the SDK reaches each iPhone the usual way: through pkg, the server's website or Xcode. A build without the SDK cannot gain in-app updates afterwards. From the first SDK build on, later builds can arrive in place.

Adding the keychain group changes the app's keychain access groups, which the server treats as a compatibility change. Publish that build with `--allow-compatibility-changes` and `--notes` that tell members the app can now update itself through pkg, as [Publish iOS Apps](publishing-ios-apps.md#keep-builds-compatible) describes.

### Remove the SDK later

Publish a build without the package. Once members install it, through the SDK build's own offer or through pkg, the app updates through pkg again, and the server needs no change. Remove the Keychain Sharing group in the same build so the app no longer reads pkg's credential; that is again a compatibility change, published with `--allow-compatibility-changes` and notes.

## Worked example

Boxie is signed by team `ABCDE12345`, the same team as the server's pkg, and its members already run build 1796751000 from the server. In Boxie's project, the developer adds the `PkgAppUpdates` library, adds the `dev.gotpkg.pkg.updates` keychain group below Boxie's own, creates an `UpdateController` with the configuration above when the app launches, and shows an `UpdateActionButton` for `.installUpdate` in the settings screen. They publish that build with `pkg server publish --allow-compatibility-changes --notes "Boxie can now update itself."`, and members install it from pkg.

A week later the developer publishes the next build. Sam opens Boxie, the controller checks the server and finds the new build, and iOS asks Sam whether to install it. Sam accepts, iOS replaces Boxie and keeps its data, and the next launch reports the new build, so the server shows that it ran on Sam's iPhone.

## Limits and edge cases

- The SDK supports iOS 17.0 through the newest 27.x. It has no macOS version.
- It checks only while the app is active: no background checks, no notifications to the app, and no forced updates. pkg's own notifications still announce new builds of every app.
- Apps signed by a team other than pkg's cannot use it, because iOS lets only apps from one team share a keychain group.
- pkg renews the shared credential while it is in use, and a credential lasts 30 days. Signing out of pkg, switching it to another server, removal from the server and an administrator's revocation each revoke the credential at once.
- Deleting pkg leaves the shared keychain item behind, and its credential keeps working until it expires or is revoked. When pkg is reinstalled and signs in, it replaces the item and revokes the credential it found there.
- Download links are created only when installation is requested, never while checking, and the server refuses one for a build that is no longer current; the SDK then checks again and shows the new offer.
- With `pinnedOrigin`, the SDK ignores a credential from any other server. Moving the server to a new domain needs a new app build with the new origin.

<!-- device-evidence: In-app updates on iOS 27.0 are verified on a simulator only. -->
<!-- device-evidence: In-app updates on iOS 17, 18 and 26 are verified on a simulator only. -->
