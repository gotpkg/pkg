---
id: guide.adding-in-app-updates
title: Add In-App Updates
---

# Add In-App Updates

## What it does

`PkgAppUpdates` is an optional Swift package for apps you publish to your pkg server. An app that embeds it notices a newer build while it is open, offers it in place, asks iOS to install it, and tells the server which build is running, without the member opening pkg. It uses a limited credential that pkg, signed in on the same iPhone, shares with apps signed by the same Apple team, so the app never shows a sign-in of its own. Apps without the package lose nothing: members install and update them through pkg and the server's website.

The app can also let pkg see that it is installed. pkg shows, for each app, whether it is on the iPhone in the member's hand and which build it is. Where pkg can read installed app bundles directly, it shows the exact version and build of every app, with or without the package. Where it cannot, an app that registers its presence URL scheme tells pkg only that it is installed, and a new launch of the app on that iPhone then tells pkg which build last ran there, not which build is installed now. Anything else is Unknown. pkg works out updates on the iPhone and sends the server nothing about which apps are installed.

The [package's README](../packages/apple/PkgAppUpdates/README.md) and its DocC documentation own the API, the update lifecycle, the presence scheme and the local launch record. The `/api/updates/v1` operations in the [API reference](../services/api/openapi.json) own the wire protocol, and the [pkg app contract](../apps/apple/README.md) says how pkg keeps the shared credential and how it decides what is installed. [Presence schemes for pkg](../crates/pkg/docs/server.md#presence-schemes-for-pkg) says how a build of pkg chooses the schemes it can ask about. Publishing the app is covered in [Publish iOS Apps](publishing-ios-apps.md).

## How to use it

### Check the requirements

- The app's deployment target is iOS 17.0 or later. The package supports every public release from iOS 17.0 through the newest 27.x.
- The app is signed by the same Apple team as the server's build of pkg, the team in the server's `PKG_SERVER_PKG_TEAM_ID`. Apps from any other team cannot read pkg's credential.
- The app has the Keychain Sharing entitlement for `$(AppIdentifierPrefix)dev.gotpkg.pkg.updates`.
- The app is published to the server with `pkg server publish`, and the member has pkg installed and signed in to that server.

### Decide whether to trust the app

Every app in the `dev.gotpkg.pkg.updates` keychain group can read pkg's update credential, and the server cannot tell those apps apart: the bundle identifier an app sends is its own claim. An app with the entitlement can therefore check for and request installation of the current build of any app your team publishes to the server, and send launch reports, as the member signed in to pkg. It can also read and write the local launch records that other apps in the group keep on the iPhone, described below. It cannot list the catalog, read other members' data, change the account, publish, withdraw builds or register for notifications. Give the entitlement only to apps you build and trust as much as pkg itself.

### Add the package

In Xcode, choose File > Add Package Dependencies, enter `https://github.com/gotpkg/pkg`, and add the `PkgAppUpdates` library to your app target. The repository's root package exposes only that library, so the dependency brings no CLI or server code, and the package has no third-party dependencies. Choose a version rule that starts at the first pkg release whose release notes list `PkgAppUpdates`; the package follows pkg's version numbers, and a breaking change gets a new major version.

### Add the keychain group

In the app target's Signing & Capabilities, add the Keychain Sharing capability and add the group `dev.gotpkg.pkg.updates`. Xcode stores it with your team prefix, as `$(AppIdentifierPrefix)dev.gotpkg.pkg.updates`. If the list already holds your app's own group, keep that one first: the first group is where the app's own new keychain items go, and a shared group in first place would expose them to every app in it.

### Register the presence scheme

The presence scheme is `pkg-` followed by the lowercase hexadecimal SHA-256 of the app's bundle identifier, hashed as its exact UTF-8 bytes. Use the identifier exactly as it appears in the target's `PRODUCT_BUNDLE_IDENTIFIER`, with the same capitals; do not lowercase or otherwise change it first. In Terminal:

```sh
printf 'pkg-%s\n' "$(printf '%s' 'com.example.boxie' | shasum -a 256 | cut -d' ' -f1)"
```

For `com.example.boxie` this prints `pkg-fe200b850034a808c981e0c0c9b2293efc64053cf4e66c20cfc0dacfe241f94f`, and `Com.Example.Boxie` gives a different scheme. Use `printf '%s'` rather than `echo`, which would hash a trailing newline too.

A Swift package cannot add a URL type to the app that uses it, so this step is yours: adding `PkgAppUpdates` registers nothing. In the app target's Info tab, add a URL Type and put the scheme in URL Schemes, or add it to the target's `Info.plist` directly, without `://`:

```xml
<key>CFBundleURLTypes</key>
<array>
    <dict>
        <key>CFBundleURLSchemes</key>
        <array>
            <string>pkg-fe200b850034a808c981e0c0c9b2293efc64053cf4e66c20cfc0dacfe241f94f</string>
        </array>
    </dict>
</array>
```

An app that already registers other URL types keeps them and adds this one. Nothing else changes: the scheme does not affect update checks or installation. pkg's Open button launches `pkg-…://` with no path, parameters or credentials, so the app should treat such a URL as a plain launch. The scheme is fixed by the bundle identifier, so an app whose identifier changes needs the new scheme.

### Publish the app, then rebuild pkg

iOS answers pkg's question about a scheme only when that build of pkg declares the scheme in its `LSApplicationQueriesSchemes`, and that list is fixed when pkg is built. So the order is:

1. Publish a build of the app that registers the scheme. The server inspects each IPA it receives and records whether it registers the app's exact scheme.
2. Publish a new build of pkg. In your checkout, in `apps/apple`, run `pkg server publish --team ABCDE12345 --dry-run` with your team ID: its `pkg-server.toml` asks the server for the schemes of apps whose current build registers one, and the dry run lists the schemes it would declare and any it would leave out. Then run the same command without `--dry-run`. [Sign and publish pkg itself](pkg-server.md#sign-and-publish-pkg-itself) covers the rest of that build.
3. Members install the new pkg build. From then on, that pkg can tell whether the app is installed.

An app that adopts or changes its scheme after that pkg build stays Unknown, wherever pkg cannot read installed bundles, until a later pkg build includes it.

iOS 27 lets an app declare at most 25 schemes. pkg takes its own scheme first, then the server's in catalog order, and leaves out the rest; the receipt and the dry run name those it left out. An app left out shows Unknown, never Not installed, unless pkg can read its bundle directly.

### Know what presence says

A presence scheme says that something registered for it is installed. It does not say which version or build, or which team signed it. pkg shows the app as installed with an unknown build and offers Open. After the app launches again on that iPhone, as [Understand launch records and reports](#understand-launch-records-and-reports) describes, when the member taps Open or opens the app themselves, pkg adds "Last ran" with that version and build. A launch from before pkg looked, or a launch report the server holds, does not count.

Even a new launch says only which build ran, not which build is there now: another build with the same bundle identifier, and so the same scheme, can replace it afterwards, and pkg cannot tell until that build runs. So with presence and Last ran alone, pkg offers Install without calling it a reinstall, an upgrade or a downgrade, and gives the app no update badge.

Only when pkg reads the build from the installed bundle does it compare it with the current build on the server, version first and then build number. A newer current build is an update and gets a badge; the same build offers Reinstall; an older one is offered as a downgrade, with no badge.

When the query says nothing is registered, pkg shows Not installed only if every build of the app the server keeps registers the scheme. While the server keeps any build without it, including builds published before the server could inspect schemes, the member could have that build installed, so pkg shows Unknown instead. `pkg server resign` re-inspects the current build, as [Presence schemes for pkg](../crates/pkg/docs/server.md#presence-schemes-for-pkg) describes; publishing the same IPA again does not.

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

### Understand launch records and reports

Each time the app becomes active, including every return from the background, the SDK writes a local launch record on the iPhone. It does so whenever it knows the server: from `pinnedOrigin`, or from a shared credential it can read, even an expired one. It writes it without waiting for the server, and also while the server has asked it to hold off. When there is no pin and pkg has never left a credential, it writes none, and pkg can still see that the app is installed but not which build.

The record holds a new random ID, the server's address, the team, bundle identifier, version and build, the launch time, and the app's presence scheme, or none when the app does not register it. It holds no credential and allows nothing. It stays on this iPhone, in the shared keychain group, is never synchronized to other devices, and replaces the app's previous record for that server. pkg uses it to show which build last ran after it has seen the app through its scheme, never to decide whether an update is available, and it sends neither the record nor what it learns from it to the server. `reportsLaunches: false` does not turn the record off; it controls only the reports below.

Unless you pass `reportsLaunches: false`, the SDK also tells the server which build is running: the first time each process becomes active, whenever the build changes, and otherwise at most once a day. The local record does not change that cadence. A report holds a random installation ID that the app keeps in its own container, plus the team, bundle identifier, version, build and iOS version. Deleting and reinstalling the app creates a new ID. The server links the report to the member whose pkg sent it and keeps the latest one per member and installation, with when it was first and last seen.

Members see their own installations and can delete them; administrators see each member's latest reported build of each app. The website lists these reports, not what is installed on any one iPhone. Records unseen for 180 days, and all records of a removed member, are deleted. A report is the server's only evidence that a build ran, possibly on another of the member's devices, and it says nothing about whether the app is still installed or whether its data survived. With reporting off, the server knows only that installation was requested, as for apps without the SDK. Reporting is on by default, so tell your members that the app reports its build, or turn it off.

### Ship the first SDK build

The first build that contains the SDK reaches each iPhone the usual way: through pkg, the server's website or Xcode. A build without the SDK cannot gain in-app updates afterwards. From the first SDK build on, later builds can arrive in place.

Adding the keychain group changes the app's keychain access groups, which the server treats as a compatibility change. Publish that build with `--allow-compatibility-changes` and `--notes` that tell members the app can now update itself through pkg, as [Publish iOS Apps](publishing-ios-apps.md#keep-builds-compatible) describes. The presence scheme can ship in the same build; a URL type is not a compatibility change. Then publish pkg again, as above.

### Remove the SDK later

Publish a build without the package. Once members install it, through the SDK build's own offer or through pkg, the app updates through pkg again, and the server needs no change. Remove the Keychain Sharing group in the same build so the app no longer reads pkg's credential; that is again a compatibility change, published with `--allow-compatibility-changes` and notes.

Without the package, the app writes no new launch records, so pkg learns its build only by reading the bundle directly. Records it wrote before stay in the keychain, but pkg never treats a record as the installed build. If the build still registers the presence scheme, pkg can still see that the app is installed. To stop that too, remove the URL type, publish the app, then publish pkg again so it no longer asks; publishing both again with the scheme restores it.

## Worked example

Boxie, bundle identifier `com.example.boxie`, is signed by team `ABCDE12345`, the same team as the server's pkg, and its members already run build 1796751000 from the server. In Boxie's project, the developer adds the `PkgAppUpdates` library, adds the `dev.gotpkg.pkg.updates` keychain group below Boxie's own, creates an `UpdateController` with the configuration above when the app launches, and shows an `UpdateActionButton` for `.installUpdate` in the settings screen. They compute Boxie's presence scheme with the `printf` command above and add `pkg-fe200b850034a808c981e0c0c9b2293efc64053cf4e66c20cfc0dacfe241f94f` as a URL type. They publish that build with `pkg server publish --allow-compatibility-changes --notes "Boxie can now update itself."`, then, in `apps/apple`, publish a new pkg build, whose dry run lists Boxie's scheme after pkg's own. Members install both from pkg.

On Sam's iPhone, where pkg cannot read app bundles directly, pkg now shows Boxie as installed with an unknown build. Sam taps Open; Boxie launches and writes a new launch record, and when Sam returns, pkg shows that build as the one that last ran. It shows no Update or Reinstall for Boxie, because a launch does not prove which build is installed now. Boxie's earlier build 1796751000 has no scheme and the server still keeps it, so if Sam deletes Boxie, pkg shows Unknown rather than Not installed.

A week later the developer publishes the next build. Sam opens Boxie, the controller checks the server and finds the new build, and iOS asks Sam whether to install it. Sam accepts, iOS replaces Boxie and keeps its data, and the next launch writes a local record and reports the new build to the server, so the server shows that it ran on one of Sam's devices. That report stays history on the website; pkg on Sam's iPhone relies on what it observes there, not on the report.

## Limits and edge cases

- The SDK supports iOS 17.0 through the newest 27.x. It has no macOS version.
- It checks only while the app is active: no background checks, no notifications to the app, and no forced updates. pkg's own notifications still announce new builds of every app.
- Apps signed by a team other than pkg's cannot use it, because iOS lets only apps from one team share a keychain group.
- pkg renews the shared credential while it is in use, and a credential lasts 30 days. Signing out of pkg, switching it to another server, removal from the server and an administrator's revocation each revoke the credential at once.
- Deleting pkg leaves the shared keychain item behind, and its credential keeps working until it expires or is revoked. When pkg is reinstalled and signs in, it replaces the item and revokes the credential it found there.
- Download links are created only when installation is requested, never while checking, and the server refuses one for a build that is no longer current; the SDK then checks again and shows the new offer.
- With `pinnedOrigin`, the SDK ignores a credential from any other server. Moving the server to a new domain needs a new app build with the new origin.
- A pkg build can ask about at most 25 schemes, its own included. Apps beyond that, and apps that registered their scheme after that pkg build, are Unknown unless pkg can read their bundles directly.
- Reading installed bundles directly depends on the iPhone's iOS build and can stop working with any iOS update; pkg then falls back to presence schemes, or Unknown.
- Anyone can compute an app's presence scheme, and any app can register it. pkg trusts a positive answer because the apps on your server are yours; it is not proof of which app answered. When the server has apps of different teams with the same bundle identifier, their schemes are the same, so pkg shows both as Unknown unless it can read their bundles.
- Launch records stay on the iPhone after the app is deleted or reinstalled and after pkg signs out. pkg only uses a record written after it saw the app through its scheme, for the server it is signed in to, and only to show the build that last ran.
- Without reading bundles directly, pkg cannot tell when another build of the app replaces the one that last ran, so it offers no update badge, Update or Reinstall from presence and launches. Members who turned on notifications still hear about new builds, and can install the current build at any time.

<!-- device-evidence: In-app updates on iOS 27.0 are verified on a simulator only. -->
<!-- device-evidence: In-app updates on iOS 17, 18 and 26 are verified on a simulator only. -->
