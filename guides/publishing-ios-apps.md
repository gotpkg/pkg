---
id: guide.publishing-ios-apps
title: Publish iOS Apps
---

# Publish iOS Apps

## What it does

`pkg server publish` turns an Xcode project into a build the members of your pkg server can install. On your Mac it archives the scheme you name, signs it with your team's development or ad hoc profile, checks the signed IPA, uploads it to the server and makes it the app's current build, which queues a notification for every member who turned them on. `pkg server publish --ipa <path>` uploads an IPA built elsewhere, such as in CI. Signing happens only on your machine; the server never receives a private key.

The [server command reference](../crates/pkg/docs/server.md) and the [CLI reference](../crates/pkg/docs/cli.md) give every option, output field and error code. The [server contract](../services/api/README.md) says what the server checks and how publication behaves, and the [pkg for iOS contract](../apps/apple/README.md#catalog) says what pkg on a member's iPhone shows about installed apps. Setting up a server is covered in [Run a pkg server](pkg-server.md).

## How to use it

### Sign in to the server

```sh
pkg server login https://pkg.example.com
```

pkg opens the server's sign-in page in your browser. After you sign in and allow access, pkg keeps the credential in your system's credential store, such as the macOS Keychain, and the server's address in its configuration. `pkg context show` includes the connected server and never a credential. `pkg server logout` revokes the credential and deletes it; when the server cannot be reached, it says the revocation was not confirmed. Only administrators can publish.

`--server <url>`, or the `PKG_SERVER_URL` environment variable, points one command at another server without changing the saved one.

### Describe the project in pkg-server.toml

Put a `pkg-server.toml` next to your Xcode project:

```toml
workspace = "Boxie.xcworkspace" # or project = "Boxie.xcodeproj"; exactly one
scheme = "Boxie"
configuration = "Release"
team = "ABCDE12345"
export-method = "development" # or "ad-hoc"
icloud-environment = "Development" # required when the app's entitlements use iCloud
description = "Shared photo boxes" # optional catalog description
prepare = ["tuist", "generate", "--no-open"] # optional argv, run before archiving
```

pkg builds exactly what the file says. It never picks among several schemes, runs a preparation step only when `prepare` lists one, and never edits your project files. Options on the command line override the file: `--workspace`, `--project`, `--scheme`, `--configuration`, `--team`, `--export-method` and `--icloud-environment`.

The file accepts one more key, `presence-schemes-from-server`, which only pkg's own project uses. Leave it out of your apps' files; [Publish pkg with the server's presence schemes](#publish-pkg-with-the-servers-presence-schemes) explains what it does.

### Choose development or ad hoc signing

`export-method = "development"`, the default, signs the app the way Xcode does when it runs it on your iPhone: a development certificate and a development profile that lists your registered devices. Use it to replace copies you installed from Xcode. iOS asks members to turn on Developer Mode before it opens a development-signed app.

`export-method = "ad-hoc"` uses Xcode's ad hoc export: a distribution certificate and an ad hoc profile, which also lists registered devices. Ad hoc builds use Apple's production push environment. Either kind installs only on devices in its profile, and either expires on its profile's date.

### Get Xcode ready on the Mac that builds

pkg archives with `xcodebuild`, so the project must build on that Mac the way it does in Xcode. The only build settings pkg sets are the team and the build number; everything else, signing included, comes from the project.

Xcode runs a Swift package's macros only after you trust them on that Mac. Open the project in Xcode, build it once, and choose Trust & Enable for each macro Xcode asks about. Until you do, publishing stops with `BUILD_FAILED`, names each macro and its package, and says how to trust them. pkg never skips Xcode's macro validation: whether a package's code runs on your Mac is your decision.

A project that turns off signing for everyday builds, for example with `CODE_SIGN_STYLE = Manual` and `CODE_SIGN_IDENTITY = -`, archives unsigned, and pkg cannot publish the result. Instead of changing the project, supply signing overrides. pkg runs `xcodebuild` with your environment, so `XCODE_XCCONFIG_FILE` can name a file of build settings that override the project's, such as this `Signing.xcconfig`:

```text
CODE_SIGN_STYLE = Automatic
CODE_SIGN_IDENTITY = Apple Development
```

```sh
XCODE_XCCONFIG_FILE="$PWD/Signing.xcconfig" pkg server publish
```

Leave `DEVELOPMENT_TEAM` and `CURRENT_PROJECT_VERSION` out of that file: its settings override even the ones pkg passes on the command line.

### Preview, then publish

```sh
pkg server publish --dry-run
pkg server publish --notes "Boxes can be shared from Photos."
```

The dry run reads `pkg-server.toml` and asks the server, without changing anything, whether it would accept the release. It builds nothing, registers no device, changes no provisioning, starts no upload, writes no configuration and sends no notification. It reports the build number it would use, and that the IPA's digest, size and artwork are unknown until it is built. A dry run with `--ipa` reports the artwork it would send instead.

The real run prepares the project, archives it with the chosen build number, exports it, verifies its signature and embedded profile, checks the release with the server, uploads the IPA in parts and publishes it, with the app's icon as its artwork in the catalog. Progress goes to stderr. The receipt names the app, its version and build, the IPA's SHA-256 digest, the artwork's size, whether the server published it or already had it, whether it became the current build, and the notification state. It never contains a download link. `--output json` prints the same receipt as JSON.

### Choose who can download a new app

A new app can be downloaded by every member, the server's All members group, unless its first publication names other groups:

```sh
pkg server publish --group "Beta Testers" --dry-run
pkg server publish --group "Beta Testers"
```

`--group` takes a group's name or ID and can be repeated; members of any of the groups, and administrators, can then see and download the app. `--group "All members"` stands alone, since it already includes everyone. It applies only when the server does not have the app yet. For an app it already has, pkg refuses before building or uploading anything and points you to `pkg server apps access`, which changes an app's groups at any time, so publishing never changes who can download an app. Only an administrator's login can choose groups; an automation credential cannot. [Run a pkg server](pkg-server.md#choose-who-can-download-each-app) explains groups.

### Build numbers

When pkg builds from Xcode, it sets the build number to the current Unix time in seconds, or to one more than the newest build the server has published for the app if that is larger. The server accepts only releases newer than the newest one it has, and this rule keeps every publish newer than earlier builds on the server and than a copy installed from Xcode with a small build number such as 1. The marketing version stays whatever the project says.

pkg hands the number to Xcode as `CURRENT_PROJECT_VERSION`. If the project writes `CFBundleVersion` into `Info.plist` some other way, the archive carries a different number and the publish stops with an explanation. Set the bundle version in `Info.plist` to `$(CURRENT_PROJECT_VERSION)` to fix it.

`--build-number <n>` uses a number you choose and is refused if it is not newer. An existing IPA keeps its own numbers and is refused if they are not newer.

Version and build numbers have one to three numeric parts and compare as numbers, version first: 1.10 is newer than 1.9, and 2 equals 2.0. Each version and build pair of an app belongs to one build for good, even after that build is withdrawn, so publishing different bytes under numbers already used is refused. Only `pkg server resign` replaces a build's IPA, with the same build signed again for more devices.

### Publish from CI

1. An administrator creates an automation credential on the server's website, optionally limited to some apps. It expires after 90 days unless they choose another lifetime of up to 366 days, and the website shows its secret once.
2. Save the secret in your CI's secret store as `PKG_SERVER_TOKEN`, and the server's address as `PKG_SERVER_URL`.
3. Build and export the IPA the way your CI already does, then publish it:

```sh
pkg server publish --ipa build/Boxie.ipa --notes "Nightly build"
```

With those two variables set, CI needs no `pkg server login` and no credential store. `--ipa` cannot be combined with the build options. pkg runs the same structural checks on any operating system and says when Apple's signature verification could not run on that host, such as Linux. It never re-signs an IPA, and the server checks the bytes again either way. On a machine without a usable credential store, `PKG_SERVER_TOKEN` is also how you supply a credential. An automation credential publishes without changing who can download the app: a new app gets All members, and `--group` is refused.

### Replace a copy installed from Xcode

A build from the server replaces an app already on an iPhone, keeping its data, when:

- it has the same bundle identifier and signing team as the installed copy;
- the iPhone is in the build's provisioning profile;
- the iPhone runs at least the build's minimum iOS version.

That covers copies installed from Xcode, Apple Configurator or another over-the-air host. Automatic build numbers make the server's build newer than the Xcode copy. If the app uses iCloud, a copy Xcode installed uses the Development environment; set `icloud-environment = "Development"` so the build from the server keeps showing the data it synced.

A copy from the App Store or TestFlight cannot be replaced. The member has to delete it first, and deleting an app deletes the data it keeps on the iPhone.

### What members see on their iPhone

pkg on a member's iPhone works out for itself whether each app in the catalog is installed there, and which build, from the best evidence it has for that app. It looks again whenever pkg becomes active, when the member refreshes, and for a short while after the member requests installation. A request only hands the build to iOS: pkg shows it as requested while the handoff is under way, and never takes it as proof that the app is installed.

| What pkg can tell on this iPhone                                                                                                                                     | What the member sees                                       |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| It read the installed app's bundle, with the catalog app's bundle identifier and signing team                                                                        | Installed, with the exact version and build                |
| It read every installed app and none is this one                                                                                                                     | Not installed                                              |
| It found the bundle identifier signed by another team                                                                                                                | A copy from another team, never this app's build           |
| It could not read the bundle, but the app registers its presence scheme, this build of pkg declares it, and iOS says an app handles it                               | Installed, build unknown, with an Open button              |
| As in the row above, and the member then opened the app, whose update SDK recorded that launch on this iPhone                                                        | Installed, Last ran with the version and build that opened |
| This build of pkg declares the scheme, iOS says no app handles it, every build the server holds for the app registers it, and reading bundles found no possible copy | Not installed                                              |
| Anything else                                                                                                                                                        | Unknown                                                    |

Reading installed bundles needs nothing from your app, so it covers apps with and without the update SDK, before they are ever opened. It works only on iOS versions where pkg's read-only reader can reach installed apps, and Apple may stop it in any update. When it cannot finish, pkg falls back to the presence scheme for that app, and an incomplete read never counts as Not installed. [Let pkg see that an app is installed](#let-pkg-see-that-an-app-is-installed) explains the scheme. No launch record or launch report on the server counts as the build installed now. A record written after pkg saw the app shows the build that last ran there, but another build of the app answers to the same scheme and writes no record until it runs, so pkg cannot tell when it has been replaced.

When pkg reads the installed version and build from the bundle, it compares them with the app's current build as numbers, version first and then build, so 1.10 is newer than 1.9:

- a newer current build gets a notification, a badge, an entry in Updates and an Update button;
- the same build offers Reinstall;
- an older current build gets no badge and offers Install, marked as a downgrade with the warning that an older build may not read data a newer one wrote;
- Not installed offers Install.

Installed with the build unknown, or with only a Last ran build, offers Install with no badge, without saying whether it reinstalls, upgrades or downgrades, and Unknown leaves update availability unknown. A version or build that is not numeric is shown exactly as the app has it, with update availability unknown.

The comparison happens on the iPhone and works the same for builds from your server, from Xcode or from anywhere else. pkg sends the server nothing it observes on the iPhone: no presence, no installed version or build and no list of apps. The website keeps showing the launch reports that apps with the update SDK send, which say that a build ran on one of the member's devices at some time, and the installation requests; it never shows what is installed on an iPhone now.

### Let pkg see that an app is installed

An app's presence scheme is `pkg-` followed by the lowercase hexadecimal SHA-256 of the exact UTF-8 bytes of its bundle identifier, which is not lowercased or changed in any way first. For Boxie:

```sh
printf '%s' com.example.boxie | shasum -a 256
```

An app that registers that scheme as one of its URL types lets pkg ask iOS whether it is installed. The answer says nothing about the version or build; an app that also embeds the update SDK records each launch on the iPhone, so pkg can show the build once the member opens it. That record stays on the iPhone and is written even when the app turns off launch reports to the server. [Add In-App Updates](adding-in-app-updates.md) shows how to add the scheme to an app with the SDK.

1. Add the scheme to the app's `CFBundleURLTypes` and publish a new build. The server reads every IPA it receives and records whether the app registers its scheme. Publishing an IPA the server already has returns the existing build unchanged and records nothing, so it must be a new build.
2. Publish a new build of pkg, as [Publish pkg with the server's presence schemes](#publish-pkg-with-the-servers-presence-schemes) describes. iOS answers pkg only about schemes declared when pkg was built, so members' iPhones find the app this way once they have a pkg build that includes it. Changing or removing the scheme needs a new pkg build too.

Builds published before the server read presence schemes count as unknown. `pkg server resign --app com.example.boxie` re-signs the app's current build in place, with the same version and build and no notification, and the server records its scheme then; a build already read keeps what was recorded. Re-signing reaches only the current build, so a withdrawn or expired build that was never read stays unknown.

pkg treats "no app handles the scheme" as Not installed only when every build the server holds for the app, withdrawn and expired ones included, is known to register the scheme, because a member could still have an older build without it. An app whose every build has the scheme gets that from its first publication; an app with older builds that lack it, or were never read, shows Unknown instead.

Any app can register any scheme, so an answer identifies neither the app nor its team. Relying on it is the same trust you place in the apps you sign and publish yourself.

### Publish pkg with the server's presence schemes

pkg's own project in `apps/apple` asks for the server's schemes in its `pkg-server.toml`:

```toml
prepare = ["tuist", "generate", "--no-open"]
presence-schemes-from-server = true
```

No other app needs this key. It must be `true` or `false`, and is `false` when absent; `true` needs `prepare`, the only step that receives the schemes. No command-line option sets it. pkg refuses a file that breaks these rules with `INVALID_ARGUMENT` before running anything. `--ipa` never reads `pkg-server.toml`, so publishing an IPA reads no schemes.

With the key set, pkg asks the server for its presence schemes before `prepare` runs, using the same login or automation credential it publishes with. The server answers an administrator, or an automation credential allowed to publish the server's pkg app. The answer is a list of schemes that names no app, version or build. pkg then chooses:

1. pkg's own scheme, even when the pkg build the server has now registers none;
2. the schemes of the apps whose current build registers one, in catalog order, leaving out repeats;
3. the first 25 of those, the most iOS lets pkg declare.

pkg passes them to `prepare` alone, separated by commas, as `PKG_PRESENCE_SCHEMES`; Xcode never receives it. pkg's Tuist manifest declares them as schemes pkg may query and registers the first, pkg's own, as pkg's URL scheme. Generating the project without the variable declares no query schemes, and a project generated earlier keeps what it declared until it is generated again.

```sh
cd apps/apple
pkg server publish --team ABCDE12345 --dry-run
pkg server publish --team ABCDE12345
```

The dry run reads the schemes the same way and lists the ones it would include and the ones it would leave out, without running `prepare`, building anything or writing any file. The real run's receipt lists the schemes it gave `prepare` and the ones it left out. With `--output json` they are `presenceSchemes.included` and `presenceSchemes.omitted`; `presenceSchemes` is null for a project that does not ask for them.

An app left out, because it came after the 25th or was published after this pkg build, cannot be found installed through its scheme until a later pkg build includes it; reading installed bundles still works where it can. Publish pkg again after any app adopts or changes its scheme.

When the read fails, pkg stops before `prepare` runs, before anything is built or uploaded, and a dry run fails the same way:

| Error                 | Cause                                                                                   | What to do                                                                         |
| --------------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `INVALID_ARGUMENT`    | `presence-schemes-from-server` is not `true` or `false`, or is `true` without `prepare` | Fix `pkg-server.toml`.                                                             |
| `PERMISSION_DENIED`   | The account, or an automation credential limited to other apps, may not publish pkg     | Sign in as an administrator, or use an automation credential that may publish pkg. |
| `UNAUTHENTICATED`     | The server no longer accepts your login                                                 | Run `pkg server login` again.                                                      |
| `PRECONDITION_FAILED` | The server is too old to list presence schemes                                          | Upgrade the server.                                                                |
| `UNAVAILABLE`         | The server answered with something other than presence schemes                          | Check the server's version and logs, then try again.                               |

### Keep builds compatible

Each publish compares the new IPA with the app's current build: iCloud container identifiers, iCloud environment, push environment, app groups, keychain access groups and associated domains. A change to any of them is refused. To publish it anyway, add `--allow-compatibility-changes` with `--notes` that explain the change; the catalog then tells members what it affects, such as data synced in the previous iCloud environment no longer appearing. Switching an app between development and ad hoc signing changes its push environment and counts as such a change.

For an app whose entitlements use iCloud, `pkg-server.toml` or `--icloud-environment` must name `Development` or `Production`. pkg never picks the environment for you.

### Register devices separately

Publishing never registers a device or uses one of your Apple device slots. Members enroll their devices on the server's website, and the server registers them in your developer account when it has App Store Connect credentials; otherwise you register them there yourself, as [Run a pkg server](pkg-server.md#enroll-members-devices) explains. By default pkg uses the profiles Xcode already has. `--allow-provisioning-updates` lets Xcode create or update profiles while it archives and exports, so a build picks up newly registered devices, and the dry run shows that it will. `pkg server info com.example.boxie` shows administrators which devices each Boxie build covers; it accepts the app's bundle identifier or the server's app ID. A member whose iPhone a build does not cover finds out when iOS refuses the installation, and the server tells them that this is the likely cause.

### Re-sign current builds for new devices

A device registered after you published a build is not in that build's profile. Instead of building a new release, re-sign the current one on your Mac:

```sh
pkg server resign --dry-run
pkg server resign
```

For every app whose current build misses an enabled device, pkg downloads the build, signs the app and its extensions again with fresh `pkg-managed` profiles the server generates through App Store Connect, and replaces the build on the server in place. The version and build number stay the same, so members get no new-build notification. `--app com.example.boxie` re-signs one app even when no device is missing, which also renews a profile that is about to expire, or lets the server record the presence scheme of a build published before it read them. Re-signing needs the server's App Store Connect credentials and, on the Mac, the signing identity that signed the build, or the one `--identity` names. [Run a pkg server](pkg-server.md#re-sign-builds-automatically) shows how to keep it running so it reacts to new devices by itself.

### Withdraw a build or choose the current one

Administrators withdraw builds and choose the current build in the website's account settings, under Apps. A withdrawn build is no longer offered, its unexpired download links stop working, and apps with the update SDK learn that the build they run was withdrawn. Copies already installed stay.

Choosing a different current build succeeds only if the current build is still the one you saw; if someone changed it in the meantime, the server refuses and shows the new state. The server keeps older builds, but an app may not be able to read data that a newer build wrote.

Publication itself stays forward-only: a new build is always newer than every build the server has. Choosing an older build as current does not make it an update. When pkg knows that a member's iPhone has a newer build, the member sees no badge, and installing the current build is marked as a downgrade.

## Worked example

Boxie 1.2 is on Sam's iPhone, installed from Xcode as build 1 and syncing with the Development iCloud environment. Its `pkg-server.toml` is the one shown above.

```sh
cd ~/Developer/Boxie
pkg server publish --dry-run
pkg server publish --notes "Boxes can be shared from Photos."
```

The dry run reports the build number it would use, such as 1796751000, the Unix time at that moment, and that the IPA's digest, size and artwork are not yet known. The real run archives, signs, uploads and publishes; its receipt reports Boxie 1.2 (1796751000) as published and current, with notifications queued. Sam opens the notification, pkg shows the new build, and requesting installation replaces the Xcode copy. Sam's boxes are still there, because the bundle identifier, team and iCloud environment all match.

Where pkg can read installed bundles on Sam's iPhone, it showed Boxie 1.2 (1) installed with an update available before the request, and shows 1.2 (1796751000) installed with nothing to update once iOS has replaced it. Where it cannot, Boxie shows Unknown until it registers its presence scheme and Sam has a pkg build that declares it.

## Limits and edge cases

- When another administrator publishes the same app or chooses its current build while your publish runs, the server refuses with a conflict. Nothing is published, no notification goes out, and the upload stays staged. The error gives the new current build's ID and the path of the IPA pkg built. To publish that IPA against the new state without rebuilding, run `pkg server publish --ipa <path> --expect-current <artifact-id>`, which resumes the staged upload. Running the Xcode command again builds again with a new build number.
- pkg retries a failed part. When a run with `--ipa` is interrupted, the same command resumes the upload: the server accepts parts it already has if their bytes match and refuses parts that differ. If pkg cannot tell whether a publication finished, it asks the server before trying again, so a retry never publishes twice.
- Publishing an IPA whose bytes and metadata the server already has returns the existing build. The current build does not change, no second notification goes out, and the server does not read the presence scheme of a build it never read before.
- One pkg build declares at most 25 presence schemes, pkg's own first. Apps past the limit rely on reading installed bundles, and show Unknown where that does not work.
- When the catalog has apps with the same bundle identifier from different teams, their presence scheme is the same, so the scheme cannot tell them apart and both show Unknown unless pkg can read the installed bundle.
- When notifications fail, the receipt still says the build was published, with the notification state. Do not publish again; members already see the build.
- The server refuses unsigned and simulator builds, expired profiles, missing metadata, unsafe archive entries, and IPAs whose contents contradict what was declared. A failed build or publish leaves the catalog unchanged.
- An IPA can be up to 4 GiB. Uploads that never finish are deleted after 24 hours.
- The server limits the size of an app's artwork. When the icon is too large, pkg halves its width and height until it fits, down to 128 pixels on a side; when even that is too large, it publishes the build without artwork and warns.
- An app whose entitlements use iCloud is refused until `pkg-server.toml` or `--icloud-environment` names its iCloud environment.
- Signing out of pkg or switching servers discards everything pkg observed about installed apps on that iPhone; the server's launch reports and installation requests stay.
