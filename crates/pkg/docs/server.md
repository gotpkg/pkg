# pkg server

The `pkg server` commands work with a pkg server: a self-hosted service at your own HTTPS address that members use to install the iOS apps you build. These commands read its catalog, manage who may join, list members' devices, and build, sign, publish and re-sign apps. They never run mise and never touch your mise configuration. The [CLI reference](cli.md) lists every option, output field and error code; this page explains how the commands behave together.

## Choosing a server

A server is named by its origin, such as `https://pkg.example.com`. pkg accepts `https://` addresses, and `http://` only for this machine (`localhost`, `127.0.0.1` or `[::1]`), such as a server you run while developing it. A path after the origin is ignored only when it is `/`; anything else is refused.

Each command uses, in order:

1. `--server <url>`, for that command only;
2. the `PKG_SERVER_URL` environment variable;
3. the server `pkg server login` connected last.

`--server` and `PKG_SERVER_URL` never change which server is saved as the default. Without any of the three, server commands fail with `PRECONDITION_FAILED` and say how to choose one.

## Signing in

`pkg server login <url>` asks the server for its sign-in details (`GET /api/server`), checks that it speaks server protocol 1, and signs you in through your browser with the server's `pkg-cli` client: OAuth's authorization code flow with PKCE (S256) and a `state` value, returning to `http://127.0.0.1:<port>/callback` on this machine. pkg opens the sign-in page with the program in the `BROWSER` environment variable when it is set, otherwise with the system's opener (`open` on macOS, `xdg-open` on Linux, the default browser on Windows), and prints the address on stderr in case nothing opens. It waits five minutes for you to finish, refuses an answer whose `state` or issuer does not match, and then saves:

- the server's address and your account's email and role in `servers.json` in pkg's configuration directory: `$XDG_CONFIG_HOME/pkg`, else `~/.config/pkg` (`%APPDATA%\pkg` on Windows). This file never holds a credential.
- the access and refresh tokens in the system's credential store: the macOS Keychain, the Windows Credential Manager, or the Secret Service on Linux, under the service `dev.gotpkg.pkg.server` and the server's origin.

The server you log in to becomes the default. pkg refreshes the access token when it expires; when the server refuses the refresh, commands fail with `UNAUTHENTICATED` and suggest logging in again.

When the system has no usable credential store, such as a Linux server without a Secret Service, login fails with `PRECONDITION_FAILED`. pkg never falls back to keeping tokens in a file. Use an automation credential instead (below).

`pkg server login --dry-run` checks the address, asks the server for its sign-in details, and checks that a browser can be opened and a credential store is available. It opens no browser, signs nothing in and writes nothing.

`pkg server logout` revokes the saved refresh token at the server, then deletes the token from the credential store and the connection from `servers.json`. It deletes them even when the server cannot be reached or refuses, and its receipt then says that the revocation was not confirmed rather than claiming it. After logging out of the default server, no server is the default until you log in again.

### Automation credentials

An administrator creates an automation credential (`pkgp_…`) on the server's website, scoped to publishing and optionally to some apps. Put it in `PKG_SERVER_TOKEN` and the server's address in `PKG_SERVER_URL`, and `pkg server publish` and `pkg server resign` need no login and no credential store, as in CI. While `PKG_SERVER_TOKEN` is set, every server command uses it instead of a saved login. pkg never passes it to the programs it runs.

No command prints a token, in text or JSON, and errors never contain one. `pkg context show` reports the selected server and whether `PKG_SERVER_TOKEN` is set, never its value.

## Reading the catalog

`pkg server list` lists the server's apps a page at a time: each app's name, bundle identifier, team and current build. `pkg server info <app>` describes one app and a page of its releases: version and build, whether each is current, available, withdrawn or expired, its signing mode, minimum iOS version, size, digest, provisioning-profile expiry, release notes, and the entitlements that matter for compatibility. Name the app by the server's app ID or by its bundle identifier; a bundle identifier used by apps of two teams is ambiguous and refused with `INVALID_ARGUMENT`, which lists their IDs. Administrators also see the device identifiers each build's profile covers.

Both pages return `items`, `hasMore` and `nextCursor`. Pass `nextCursor` back as `--cursor` for the next page; `--limit` takes 1 to 100 and defaults to 50.

## Managing members

Administrators manage the server's allow list of email addresses.

- `pkg server members` lists the addresses, each with its state (`invited`, `active` or `disabled`), its role (`member` or `administrator`), the account's name once it has joined, when an outstanding invitation expires, and the custom groups it belongs to.
- `pkg server members add <email>` adds an address and emails it an invitation, or sends a new invitation when the address is already listed, which makes the earlier link stop working. `--admin` makes the address an administrator. `--print-link` sends no email and prints the invitation link instead, so you can deliver it another way. Anyone holding that link can join as that address until it is used, expires after seven days, or is replaced, so pkg prints it only with `--print-link`. `--group <group>`, which can be repeated, also adds the address to those custom groups in the same change, so its access is in place before it joins; it keeps the groups it already belongs to. The receipt says whether an email was sent and, if sending failed, why, and lists the address's custom groups.
- `pkg server members remove <email>` withdraws a pending invitation, or disables the account and revokes its sessions, sign-ins, update credentials, download links and notification subscriptions. The address leaves every custom group. The receipt counts what was revoked. The server refuses to remove its last administrator with `CONFLICT`.

Addresses are matched without regard to case or surrounding spaces. `--dry-run` reads the allow list, and with `--group` the server's groups, reports what would happen, and sends no email.

## Groups and app access

Groups decide which members may see and download each app. Every server has the built-in group All members, ID `all-members`, which always holds every invited or active address and cannot be renamed, deleted or changed. Administrators add custom groups of invited or active addresses, and each app names the groups that may download it. A member may see and download an app when it names All members or a custom group that lists their address; administrators always can. A new app starts with All members.

Every command that takes a group, as `<group>` or `--group`, accepts its ID or its name. Names are unique without regard to case or surrounding spaces, All members included, and are matched the same way. A group the server does not have is `NOT_FOUND`. Only administrators manage groups and app access; anyone else, and any automation credential, gets `PERMISSION_DENIED`. Every one of these commands that changes something accepts `--dry-run`, which reads what it needs and changes nothing.

- `pkg server groups` lists the groups a page at a time, All members first and then the custom groups by name, each with whether it is built in, how many addresses it holds and how many apps it may download. `--limit` and `--cursor` page as in [Reading the catalog](#reading-the-catalog).
- `pkg server groups create <name>` creates a custom group with no addresses and no apps; `--description <text>` describes it. A name another group already has is refused with `CONFLICT`.
- `pkg server groups rename <group> <new-name>` renames a custom group, and `--description <text>` replaces its description; an empty one removes it. A name another group already has is refused with `CONFLICT`.
- `pkg server groups delete <group>` deletes a custom group: it loses its addresses, and every app stops naming it. An app it was the only group of is left with none and becomes available to administrators only; it never falls back to All members. The receipt lists every app the group could download and marks those. Its dry run reads the group and names the same apps.
- `pkg server groups members <group>` lists the group's addresses a page at a time; for All members, every invited or active address on the allow list.
- `pkg server groups members add <group> <email>...` adds invited or active addresses to a custom group, before or after they join. pkg first reads the allow list and changes nothing when any address is not on it (`NOT_FOUND`) or is disabled (`CONFLICT`). The receipt says, address by address, whether it was `added` or `already-in-group`.
- `pkg server groups members remove <group> <email>...` takes addresses out of a custom group. pkg changes nothing when any address is not on the allow list (`NOT_FOUND`). The receipt says, address by address, whether it was `removed` or `not-in-group`.

Renaming, deleting, or adding to or removing from All members is refused with `CONFLICT` before anything changes.

`pkg server apps access <app>` shows which groups may download an app, named by its app ID or bundle identifier as `pkg server info` names it, and whether only administrators can. `--group <group>`, which can be repeated, replaces the app's groups with the ones named, and `--group "All members"` gives the app back to everyone. An app has All members alone, one or more custom groups, or no group: All members already includes everyone a custom group can, so naming it together with a custom group is refused with `INVALID_ARGUMENT` before anything changes, in a dry run too. `--clear` leaves the app to administrators only. `--group` and `--clear` together are refused with `INVALID_ARGUMENT`. Groups that are already exactly the app's are left as they are, and the receipt says the access is `unchanged`. The server's own pkg app must keep All members, because members install every other app through it: taking All members off it is refused with `CONFLICT`. A dry run reports the change and writes nothing. It cannot tell which app is the server's pkg app, so when the change takes All members away, it says that the server refuses that for pkg.

A change applies at once. A member who loses access to an app stops seeing it, gets no notifications about it and finds that download links they already had stop working. Copies already on their iPhone keep working until their profiles expire.

## Publishing

`pkg server publish` builds an app from an Xcode project on a Mac and publishes it; `pkg server publish --ipa <path>` publishes an IPA that is already built and signed, on any operating system.

### pkg-server.toml

Building from Xcode reads `pkg-server.toml` in the current directory:

```toml
workspace = "Boxie.xcworkspace" # or project = "Boxie.xcodeproj"; exactly one
scheme = "Boxie"
configuration = "Release" # Release when absent
team = "ABCDE12345"
export-method = "development" # or "ad-hoc"; development when absent
icloud-environment = "Development" # or "Production"; required when the app uses iCloud
description = "Shared photo boxes" # optional catalog description
prepare = ["tuist", "generate", "--no-open"] # optional program and arguments, run before archiving
presence-schemes-from-server = true # optional; only for building pkg itself; false when absent
```

`--workspace`, `--project`, `--scheme`, `--configuration`, `--team`, `--export-method` and `--icloud-environment` override the file, and with all the required ones given no file is needed. No option sets `presence-schemes-from-server`; only the file does, it must be `true` or `false`, and `true` needs `prepare`, which is the only step that receives the schemes. Paths are relative to the current directory. pkg refuses a file with unknown keys, both or neither of `workspace` and `project`, no scheme or team, or `presence-schemes-from-server = true` without `prepare`; it never picks among several schemes, never runs a preparation step the file does not list, and never edits project files. `--ipa` cannot be combined with any of these options or with `--build-number`, `--allow-provisioning-updates`, and it does not read `pkg-server.toml`.

### Building

1. With `presence-schemes-from-server = true`, pkg reads the server's presence schemes and chooses the ones to declare, as [Presence schemes for pkg](#presence-schemes-for-pkg) describes.
2. `prepare`, when listed, runs in the current directory.
3. `xcodebuild archive` archives the scheme for `generic/platform=iOS` with `DEVELOPMENT_TEAM=<team>` and `CURRENT_PROJECT_VERSION=<build number>` into pkg's cache directory (`$XDG_CACHE_HOME/pkg/server/builds`, else `~/.cache/pkg/server/builds`).
4. pkg reads the archived app's `Info.plist`. When `CFBundleVersion` is not the chosen build number, because the target sets it without `$(CURRENT_PROJECT_VERSION)`, publishing stops with `PRECONDITION_FAILED`. When the app's entitlements use iCloud and no iCloud environment is configured, it stops the same way.
5. `xcodebuild -exportArchive` exports the IPA with Xcode's `debugging` method for `development` or `release-testing` for `ad-hoc`, and the configured iCloud environment for an app that uses iCloud.

Xcode's own output goes to stderr. Only `--allow-provisioning-updates` passes `-allowProvisioningUpdates` to `xcodebuild`, letting Xcode create or update provisioning profiles; pkg never registers devices. A failing tool stops the publish with `BUILD_FAILED` and leaves the server unchanged. Building needs `xcodebuild` on `PATH`; without it, publishing from Xcode fails with `PRECONDITION_FAILED` and `--ipa` remains available.

The tools run with pkg's own environment, less `PKG_SERVER_TOKEN`, in the current directory; `prepare` alone also gets `PKG_PRESENCE_SCHEMES` when pkg chose presence schemes. The only build settings pkg passes are `DEVELOPMENT_TEAM` and `CURRENT_PROJECT_VERSION`; signing otherwise follows the project, so a project that signs everyday builds with `CODE_SIGN_IDENTITY = -` archives unsigned unless the environment supplies overrides, such as an `XCODE_XCCONFIG_FILE`, whose settings take precedence over the project's and over pkg's.

Xcode runs a Swift package's macros only once they are trusted on the Mac that builds. When `xcodebuild` refuses one (`Macro "<name>" from package "<package>" must be enabled before it can be used`), the `BUILD_FAILED` error names every macro and package it refused, wherever the refusal appears in Xcode's output, and suggests opening the project in Xcode, building once, and choosing Trust & Enable for each macro. pkg never passes `-skipMacroValidation`.

### Presence schemes for pkg

The pkg app on an iPhone can tell that an app is installed when the app registers its presence scheme: `pkg-` followed by the lowercase hexadecimal SHA-256 of the exact UTF-8 bytes of its bundle identifier. iOS answers that question only for schemes pkg declares in its `LSApplicationQueriesSchemes`, at most 25 of them, and they are fixed when pkg is built. `presence-schemes-from-server = true` in pkg's own `pkg-server.toml` puts the server's schemes into the next pkg build; no other app needs it.

Before `prepare` runs, and before a dry run reads the build settings, pkg asks the server (`GET /api/publishing/presence-schemes`) with the same login or automation credential it publishes with. The server answers only an administrator, or an automation credential allowed to publish the server's pkg app; any other account or credential is refused with `PERMISSION_DENIED`, and a login the server no longer accepts with `UNAUTHENTICATED`, before anything runs. The answer holds pkg's own scheme, computed from the bundle identifier the server is configured with, and the schemes of the apps whose current build registers one, in catalog order; it names no app, version or build. A server too old to offer the list is refused with `PRECONDITION_FAILED`, and an answer holding anything other than presence schemes with `UNAVAILABLE`.

pkg chooses its own scheme first, even when the build of pkg the server has now registers none, then the server's schemes in the order given, leaving out repeats, and keeps the first 25. It passes them, separated by commas, to `prepare` as `PKG_PRESENCE_SCHEMES`; `xcodebuild` never gets it. pkg's Tuist manifest declares them as query schemes and registers the first one, pkg's own, as a URL scheme of pkg. Generating the project without `PKG_PRESENCE_SCHEMES` declares no query scheme and registers no presence scheme. A project generated earlier keeps whatever it declared until it is generated again.

An app whose scheme was left out, because it was over the limit or published after this pkg build, cannot be found installed this way until it is in a later build. An app that adopts or changes its scheme needs a new build of pkg too.

The server reads the presence scheme of every IPA it receives, from publication or re-signing, and records whether its `CFBundleURLTypes` register it. Publishing an IPA whose bytes the server already has records nothing new. `pkg server resign` re-signs an app's current build in place, keeping its version and build, and lets the server record the scheme of a build published before the server could.

### Build numbers

Building from Xcode sets the build number to the current Unix time in seconds, or to one more than the first part of the newest build the server has published for the app when that is larger. `--build-number <n>` uses `n` instead and is refused with `PRECONDITION_FAILED` unless the release would be newer than the newest one published. The marketing version is the project's. An existing IPA keeps its own version and build and is refused the same way when they are not newer.

Versions and builds have one to three numeric parts compared as numbers, version first, with missing parts counting as zero: 1.10 is newer than 1.9, and 2 equals 2.0.0.

### Checks before uploading

pkg checks every IPA itself before uploading it, on any operating system:

- the archive is a ZIP with a reasonable number of entries, no unsafe paths, and one app in `Payload/`;
- `Info.plist` names the bundle identifier, version, build and minimum iOS version, and the app is built for iOS devices, not the simulator;
- the embedded provisioning profile names a team, has not expired, and its signing mode is development or ad hoc;
- the executable is signed, and its entitlements give the iCloud containers and environment, push environment, app groups, keychain access groups and associated domains.

On macOS it also runs `codesign --verify --deep --strict` on the app and `security cms -D` on the profile. Where those tools are missing, as on Linux, the receipt says that Apple's signature verification did not run; the server checks the bytes again either way. `pkg server publish` never re-signs an IPA.

It then asks the server (`POST /api/publishing/preflight`), which reports the app's newest release, its current build, and every reason it would refuse the release:

- a version and build the app already published with different bytes: `CONFLICT`;
- a release not newer than the newest one: `PRECONDITION_FAILED`;
- an automation credential not allowed to publish the app: `PERMISSION_DENIED`;
- a change of iCloud containers or environment, push environment, app groups, keychain access groups or associated domains since the current build: `PRECONDITION_FAILED` without `--allow-compatibility-changes`, and `INVALID_ARGUMENT` naming `notes` when that option comes without `--notes` that explain the change.

When any of these applies, pkg uploads nothing and fails with the error of the first that applies: a reused version and build first, then the server's other refusals in the order it reports them, then a compatibility change. That error lists every refusal that applies, each with its reason and message: as `details.refusals` with `--output json`, and one line each in text when there are several.

An app whose entitlements use iCloud must carry its iCloud environment; pkg refuses an IPA that does not before it asks the server.

### Choosing who can download a new app

A new app gets All members unless its first publication names other groups with `--group <group>`, which can be repeated and takes a group's ID or name as in [Groups and app access](#groups-and-app-access). `--group "All members"` stands alone: naming it together with a custom group is refused with `INVALID_ARGUMENT` before anything is built or uploaded, in a dry run too. pkg reads the server's groups before it builds anything and refuses one the server does not have with `NOT_FOUND`. Only an administrator's login can choose groups: with an automation credential, `--group` is refused with `PERMISSION_DENIED` before anything is built. Publishing never changes an existing app's groups, so when the server's preflight reports that it already has the app, `--group` is refused with `PRECONDITION_FAILED` before anything is built or uploaded, and the error points to `pkg server apps access`, which changes them. The server's own pkg app must keep All members on its first publication too; the server refuses it otherwise with `CONFLICT`.

### Uploading and publishing

pkg uploads the IPA in the parts the server asks for, each with its SHA-256 digest. It sends a part again, a few times at most and waiting as long as the server asks, when the request got no answer, when the server is overloaded, or when the server is still writing an earlier request for the same part, such as one whose answer was lost. The upload is keyed by the IPA's digest, so running the same `--ipa` command again resumes it: the server keeps the parts it has. pkg uploads the app's icon as the catalog artwork, as a standard PNG: on a Mac, the full 1024-pixel icon from the app's compiled asset catalog, and otherwise, or when the catalog cannot be read, the largest icon file in the app, converted from Xcode's optimized PNG.

The artwork must fit the largest size the server's preflight reports. When the icon's PNG is larger, pkg halves the icon's width and height, averaging each two-by-two block of pixels, and tries again, down to 128 pixels on a side. An icon file the app carries as a standard PNG is sent as it is. When no size fits, or the server refuses the artwork, pkg publishes the build without artwork and warns.

Publication makes the new build the app's current build only if the current build is still the one pkg saw when it started, or the one `--expect-current <artifact-id>` names (`none` for an app with no current build). Otherwise the server refuses with `CONFLICT`: nothing is published, no notification is queued, the upload stays staged, and the error gives the new current build and the IPA's path. `pkg server publish --ipa <path> --expect-current <artifact-id>` then publishes the same bytes without rebuilding.

When pkg cannot tell whether publication finished, for example because the connection dropped, it asks the server about the upload before trying again, so a retry never publishes twice. Publishing bytes and metadata the server already has returns the existing build without changing the current build or notifying anyone again.

### The receipt

The receipt names the server, the app (ID, name, team and bundle identifier), the release (version, build and notes), the IPA's SHA-256 digest and size, the artwork pkg sent (its width and height in pixels and its size in bytes; none when it sent none), whether the server published it or already had it, whether it became the current build, the groups a new app was given with `--group`, the presence schemes pkg chose for `prepare` and those it left out over the limit, whether Apple's signature verification ran, and the notification state: `queued` with the number of recipients, `none`, or `unknown`. A queued notification is not yet delivered; a delivery that fails later never undoes the publication, so do not publish again. `unknown` means the server's answer to the publication was lost and pkg, asking about the upload afterwards, found the build published, so it cannot tell whether a notification was queued; pkg has no command that shows it, and publishing the same IPA again notifies no one. The receipt never contains a download link.

### Dry runs

`pkg server publish --dry-run` reads `pkg-server.toml` and the project's build settings (`xcodebuild -showBuildSettings`), or the IPA, reads the server's presence schemes when `pkg-server.toml` asks for them, and asks the server's read-only preflight. It runs no preparation step, builds nothing, updates no provisioning, uploads nothing, writes no file and sends no notification. It reports the build number it would use, the artwork it would send, sized to fit the server's limit, whether it would let Xcode update provisioning, the presence schemes it would pass to `prepare` and those it would leave out, and, with `--group`, the groups the new app would get. It refuses a presence-scheme read the same way the real run does. When the real run would be refused for a reason the dry run can see, the dry run fails the same way, with the first refusal's error listing every refusal, as [Checks before uploading](#checks-before-uploading) describes; before a build from Xcode exists, those are the version and build and the credential's permission, not a change of entitlements. For a build that does not exist yet it reports that the digest, size and artwork are unknown, and it cannot read the app's identity when the workspace is created by `prepare` and does not exist yet.

## Devices

Members enroll their devices on the server's website, and the server can register them with Apple through an App Store Connect API key. `pkg server devices` lists one page of every member's enrolled devices, newest first: the label, the UDID, the member, the device's registration with Apple (`manual`, `pending`, `processing`, `enabled` or `failed`, with Apple's explanation of a failure), whether pkg's current build covers it, and the apps whose current build does not cover it yet. `--pending` lists only enabled devices that some current build misses, which is what `pkg server resign` would fix. Administrators only. It never changes anything.

## Re-signing builds

When an enabled device is missing from the current build of an app its member may download, `pkg server resign` fixes it on your Mac without rebuilding from source: it re-signs the current build with fresh provisioning profiles that include the device, and replaces the build on the server in place. The version and build number stay the same, members get no new-build notification, and a member whose device pkg's current build now covers for the first time gets an email that pkg is ready. Re-signing needs macOS, its `codesign` and `security` tools, and the signing identity in your Keychain; on another system the command fails with `PRECONDITION_FAILED`. The server must have App Store Connect credentials, since it generates the profiles; without them it fails with `PRECONDITION_FAILED`.

For each app the server lists as pending (`GET /api/provisioning/pending`), or only the app `--app` names (its app ID or bundle identifier, re-signed even when no device is pending), pkg:

1. downloads the current build's IPA and checks its SHA-256 against the server's;
2. unpacks it under pkg's cache directory (`$XDG_CACHE_HOME/pkg/server/resign`, else `~/.cache/pkg/server/resign`) and finds the app and the app extensions in its `PlugIns` and `Extensions` folders;
3. chooses the signing identity: `--identity`, which names one in the Keychain by its SHA-1 hash, its name, or part of its name (as `codesign -s` takes it), or else the identity in the Keychain whose certificate signed the build; when the Keychain has none, it stops with `PRECONDITION_FAILED`;
4. asks the server for fresh `pkg-managed` profiles for the app and each extension, stops with `PRECONDITION_FAILED` before signing anything when a profile does not allow the identity's certificate, and writes each into its bundle as `embedded.mobileprovision`;
5. signs each extension, then the app, with that identity, keeping the entitlements each one was signed with (`codesign --force --sign <identity> --entitlements <its own> --generate-entitlement-der --timestamp=none`), and checks the result with `codesign --verify --deep --strict`;
6. packs the IPA again, uploads it in parts like a publish, and asks the server to replace the build in place (`POST /api/uploads/{uploadId}/reprovisioning`).

Signing happens only on your Mac; the server never receives a private key. pkg handles one app at a time and holds a lock in its cache directory while it does, so two runs on one Mac never re-sign at once; a second run waits for the first. When an app fails, pkg stops and the error lists the apps it re-signed before. When the app's current build changed on the server while pkg worked, the server refuses with `CONFLICT` and nothing changes; run the command again.

The receipt lists, for each app, its version and build, the extensions it re-signed, the devices the new profiles added, the new SHA-256 and the number of members emailed. `--dry-run` lists the apps it would re-sign, their missing devices and extensions, and the identity it would use: it downloads and unpacks the IPA but generates no profile, signs nothing, and uploads nothing. With nothing pending, the receipt says that every current build covers every enabled device.

### Re-signing automatically

`pkg server resign` can keep running and re-sign as soon as a device needs it:

- `--poll <interval>` checks the server every interval, such as `15m` or `1h` (at least `1m`). It needs no network setup on the Mac.
- `--listen <address>` accepts the server's signed webhooks on that address, such as `127.0.0.1:8787`, behind a tunnel that gives it a public HTTPS URL, such as Cloudflare Tunnel or Tailscale Funnel. Add that URL as a webhook endpoint on the server's website with the `reprovision.needed` event, and put the secret the website shows in `PKG_SERVER_WEBHOOK_SECRET`. pkg answers `401` to a delivery whose `Pkg-Webhook-Signature` does not match or whose `Pkg-Webhook-Timestamp` is more than 5 minutes off, accepts any other signed `POST` at once with `202`, and starts a run; deliveries that arrive while one runs cause one more run afterwards, and a delivery whose `Pkg-Webhook-Id` it already saw starts nothing. A `webhook.test` delivery is answered with `200` and starts nothing.

Use both for the quickest reaction that also catches up after the Mac sleeps or the tunnel drops. Either way pkg runs once at startup, then keeps running until it is stopped, for example with Ctrl-C or by `launchd`. Each run prints its receipt to stdout, one JSON line per run with `--output json`; a run that fails prints its error to stderr, and pkg keeps running and tries again at the next trigger. `--app` and `--dry-run` cannot be combined with either option. A minimal `launchd` agent, in `~/Library/LaunchAgents/com.example.pkg-resign.plist`, keeps it running:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.example.pkg-resign</string>
    <key>ProgramArguments</key>
    <array>
        <string>/Users/alex/.local/bin/pkg</string>
        <string>server</string>
        <string>resign</string>
        <string>--poll</string>
        <string>15m</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>StandardErrorPath</key>
    <string>/Users/alex/Library/Logs/pkg-resign.log</string>
</dict>
</plist>
```

Load it with `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.example.pkg-resign.plist`. It uses your saved `pkg server login`, so run it in your own login session, where the Keychain holding the signing identity is unlocked.

## Errors

| Code                  | When                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `INVALID_ARGUMENT`    | A malformed address, email, option combination, interval or `pkg-server.toml`, `--allow-compatibility-changes` without `--notes` for a release that changes compatibility entitlements, an ambiguous bundle identifier, or All members named together with a custom group                                                                                                                                                                                                                    |
| `NOT_FOUND`           | No such app, member or group, an address that is not on the allow list, no current build to re-sign, or no IPA at the path given                                                                                                                                                                                                                                                                                                                                                             |
| `PRECONDITION_FAILED` | No server chosen, no credential store, Xcode missing, a server too old to list presence schemes, a release that is not newer, a change of compatibility entitlements without `--allow-compatibility-changes`, a build number Xcode did not use, a missing iCloud environment, `--group` when publishing an app the server already has, re-signing off macOS, no matching signing identity, a server without App Store Connect credentials, or `--listen` without `PKG_SERVER_WEBHOOK_SECRET` |
| `UNAUTHENTICATED`     | No saved login for the server, or one the server no longer accepts                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `PERMISSION_DENIED`   | The account or automation credential may not do this, such as a member managing the allow list or groups, an automation credential choosing a new app's groups, or reading presence schemes without being allowed to publish the server's pkg app                                                                                                                                                                                                                                            |
| `CONFLICT`            | The current build changed, a version and build were already published with other bytes, the last administrator would be removed, a group name is taken, All members would be changed, a disabled address would join a group, or the server's pkg app would lose All members                                                                                                                                                                                                                  |
| `BUILD_FAILED`        | `prepare`, `xcodebuild`, `codesign` or `security` failed; their output is on stderr                                                                                                                                                                                                                                                                                                                                                                                                          |
| `UNAVAILABLE`         | The server, or Apple behind it, could not be reached or is overloaded, or `--listen` could not open its address; retrying can succeed                                                                                                                                                                                                                                                                                                                                                        |

## Settings

| Variable                    | What it changes                                                              |
| --------------------------- | ---------------------------------------------------------------------------- |
| `PKG_SERVER_URL`            | The server to use instead of the saved default                               |
| `PKG_SERVER_TOKEN`          | An automation credential to use instead of a saved login                     |
| `PKG_SERVER_WEBHOOK_SECRET` | The webhook endpoint's signing secret that `--listen` checks deliveries with |
| `BROWSER`                   | The program that opens the sign-in page                                      |
| `XDG_CONFIG_HOME`           | Where `pkg/servers.json` lives                                               |
| `XDG_CACHE_HOME`            | Where Xcode builds are archived and exported, and builds are re-signed       |
| `HTTPS_PROXY`, `NO_PROXY`   | The proxy for requests to the server                                         |
