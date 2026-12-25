# Adopting in-app updates

Let an app signed by pkg's team find, offer, and request its own updates.

## Overview

An app can adopt PkgAppUpdates when it runs on iOS 17.0 or later and is signed by the same Apple development team as the operator's pkg build. Its first build with the SDK reaches the phone through pkg, the server's website, or Xcode; later builds can then update in place. Removing the SDK from a later build returns the app to updating through pkg.

### Decide whether to trust the app

pkg keeps one shared update credential in the keychain access group `dev.gotpkg.pkg.updates`. Every app with that access group can read the credential and use it to check for updates, request installation grants for current builds of apps signed by the team, and send launch reports. The server cannot tell which app sent a request: the bundle identifier in each request is the app's claim.

Adding an app to the access group is therefore an operator trust decision. Only add apps you sign and would trust with the same update access as pkg itself.

### Add the keychain-sharing entitlement

In Xcode, add the Keychain Sharing capability to the app target and add the group `$(AppIdentifierPrefix)dev.gotpkg.pkg.updates`. Xcode writes it to the entitlements file:

```xml
<key>keychain-access-groups</key>
<array>
    <string>$(AppIdentifierPrefix)dev.gotpkg.pkg.updates</string>
</array>
```

Swift code does not expand `$(AppIdentifierPrefix)`. Either write the expanded group, such as `ABCDE12345.dev.gotpkg.pkg.updates`, or copy it into the app's `Info.plist` under a key of your choice and read it from there:

```xml
<key>PkgUpdatesAccessGroup</key>
<string>$(AppIdentifierPrefix)dev.gotpkg.pkg.updates</string>
```

Without the entitlement, the controller's status is ``UpdateStatus/keychainEntitlementMissing``.

### Register a presence URL scheme

The SDK is optional for exact installed-bundle detection. For presence detection through public iOS APIs, add a `CFBundleURLTypes` entry to the host app target's `Info.plist`. Compute the scheme as `pkg-` followed by lowercase hexadecimal SHA-256 over the bundle identifier's exact UTF-8 bytes. Do not normalize or lowercase the bundle identifier first. The URL type registers the scheme without `://`; pkg queries and opens `<scheme>://` with no parameters or credentials. Swift Package Manager cannot modify the host target's `Info.plist` for you.

Publish a build with that URL type, then rebuild and publish pkg so its generated `LSApplicationQueriesSchemes` declares the scheme. iOS 27 allows at most 25 query schemes in a pkg build: pkg includes its own first, then the server's enabled schemes in catalog order. A scheme added after pkg was built or excluded by the cap remains Unknown through this fallback unless pkg can read exact installed-bundle metadata. A successful URL query offers Open and establishes presence within the operator-controlled-app trust boundary, without revealing the installed version/build or authenticating the handler's signing team. Another app could register the publicly computable scheme. If accessible catalog apps share a bundle ID across different teams, this scheme cannot disambiguate them and both remain Unknown until exact metadata is read. An unsuccessful query means Not installed only if the scheme was declared, every retained release was inspected and enabled it, and no unresolved candidate was found by exact inventory. A pre-scheme release or a failed exact read can leave the state Unknown.

### Create one controller

Create one ``UpdateController`` for the life of the app. It starts following the app's activity when it is created and checks each time the app becomes active.

```swift
import PkgAppUpdates
import SwiftUI

@main
struct BoxieApp: App {
    @State private var updates = UpdateController(configuration: .boxie)

    var body: some Scene {
        WindowGroup {
            ContentView()
                .environment(updates)
        }
    }
}

extension UpdateConfiguration {
    static let boxie = try! UpdateConfiguration(
        keychainAccessGroup: "ABCDE12345.dev.gotpkg.pkg.updates"
    )
}
```

``UpdateConfiguration/init(keychainAccessGroup:pinnedOrigin:checkInterval:installationMode:reportsLaunches:bundle:)`` throws ``UpdateConfigurationError`` only for a malformed access group or pinned origin, an interval under 60 seconds, or a bundle without a numeric version and build. Each is a mistake in the app itself, so the example stops at launch rather than ship a build that cannot update; handle the error instead where that is unacceptable.

Pass `pinnedOrigin` to accept only the credential of one server, `checkInterval` to check more or less often than every 15 minutes (never under 60 seconds), and `reportsLaunches: false` to send no server launch reports. The SDK writes a separate local record on every activation with a known origin, regardless of `reportsLaunches`.

### Show the state

``UpdateController/status`` is an ``UpdateStatus``. Every case is something the app can show; choose your own copy for each.

```swift
struct UpdateSection: View {
    @Environment(UpdateController.self) private var updates

    var body: some View {
        switch updates.status {
        case let .updateAvailable(release):
            Text("Version \(release.version) (\(release.build)) is available.")
            UpdateActionButton(.installUpdate, controller: updates) {
                Text("Install")
            }
        case .pkgMustConnect:
            Text("Open pkg to sign in to your server.")
            UpdateActionButton(.openPkg, controller: updates) {
                Text("Open pkg")
            }
        case .upToDate:
            Text("This is the newest build.")
        default:
            EmptyView()
        }
    }
}
```

``UpdateActionButton`` disables itself while its action cannot run. Use ``UpdateController/isAvailable(_:)`` to decide whether to show an action and ``UpdateController/isEnabled(_:)`` for enabled state in custom controls.

### Integrate with UIKit

Keep the controller in an object that outlives individual view controllers, such as the app delegate. Create actions with ``UpdateController/makeAction(for:title:image:)`` and update controls with ``UpdateController/observe(_:)``, which calls its handler immediately and again after every change:

```swift
final class SettingsViewController: UIViewController {
    private let updates: UpdateController
    private var observation: UpdateObservation?
    private lazy var installButton = UIButton(
        configuration: .filled(),
        primaryAction: updates.makeAction(for: .installUpdate, title: "Install Update")
    )

    init(updates: UpdateController) {
        self.updates = updates
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.addSubview(installButton)
        observation = updates.observe { [installButton] updates in
            installButton.isHidden = !updates.isAvailable(.installUpdate)
            installButton.isEnabled = updates.isEnabled(.installUpdate)
        }
    }
}
```

The observation ends when ``UpdateObservation`` is deallocated or cancelled.

### Understand local launch evidence

On every activation, including a return from the background, the SDK writes a fresh nonsecret launch record when it knows the server origin from `pinnedOrigin` or a readable shared update credential. The nonsynchronizing, this-device-only generic-password item lives in the existing `dev.gotpkg.pkg.updates` shared keychain group, keyed by origin and hashed bundle identity. Its new random identifier, origin, team, bundle ID, version, build, launch time, and registered scheme or null describe a launch on this device; the item authorizes no operation. An app with access to the group can read or write it. Without a known origin, the SDK writes no record; scheme detection still proves presence, but not build.

After pkg observes a positive presence query, it can use only a later record with a different identifier and matching origin, team, and bundle ID, and shows that build as the one that last ran on this device. No launch record or server launch report proves which build is installed now: a later build with the same bundle ID and scheme can replace it without writing a record until it runs. pkg therefore offers no update, reinstall, or downgrade comparison from launch evidence; only an exact bundle read supplies one. pkg discards its derived observations at sign-out, although the SDK-owned record can remain; a later connection uses only records for its own origin. This local record does not change the SDK's existing network reporting cadence.

### Choose manual or automatic installation

By default, installation is ``InstallationMode/manual``: nothing is requested until your app calls ``UpdateController/requestInstallation()``. With ``InstallationMode/automatic(preparation:)``, the SDK also asks iOS to prompt once for each new release while the app is active. Save state in the preparation handler; if it throws or is cancelled, nothing is handed to iOS.

```swift
let configuration = try UpdateConfiguration(
    keychainAccessGroup: accessGroup,
    installationMode: .automatic(preparation: {
        try await documentStore.save()
    })
)
```

iOS asks the person to confirm every installation. Dismissing that prompt does not bring it back automatically; the manual action stays available.

### Test your integration

``UpdateController/init(configuration:credentialSource:loader:installationHandler:promptStore:clock:activityObserver:)`` accepts replacements for the keychain, the network, the URL handoff, prompt persistence, time, and app activity. Supply your own ``UpdateServiceLoading`` and ``AppActivityObserving`` to drive the controller through each state in unit tests.
