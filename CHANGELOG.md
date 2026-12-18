## 0.1.5 (2026-12-18)

### Fixes

#### App rows in pkg on iPhone and iPad keep their icons apart

In pkg's list of apps, a row for an app without a description was only as tall as its icon, so the icons of two such rows touched. Every row is now at least as tall as its icon plus the padding around its text.

#### `pkg outdated` and `pkg update --dry-run` list apt and Flatpak packages

On Linux, `pkg outdated` and `pkg update --dry-run` left out declared `apt:`, `flatpak:` and `flatpak-user:` packages, although `pkg update` upgrades them, so they looked current. They now list each one that has a newer version, with the installed and the newest version, and neither needs root. apt packages come from a simulation of the upgrade mise would run, which reads apt's package lists as they were last refreshed, and a warning says so: refreshing them needs root, and `pkg update` does it first. Flatpak apps and runtimes come from their remote; when its AppStream data names no newer version, as for a rebuild of the same version, the installed and the new commit are shown instead. Installed packages of a manager pkg cannot check yet, such as dnf, pacman or snap, are named in a warning, and so is a manager or Flatpak remote that could not answer.

#### pkg search leaves out packages this machine cannot install

On Linux, `pkg search` no longer offers App Store apps or casks other than fonts, which mise cannot install there, and no longer asks the App Store on every search. On Windows it searches mise's registry alone, since mise has no Homebrew managers there. macOS results are unchanged. Name a source with `--manager` to search all of it anyway, for example `pkg search <words> --manager mas` to find a Mac app to declare from a Linux machine. The first search after upgrading downloads Homebrew's catalog again.

#### pkg servers on Cloudflare publish IPAs of several gigabytes

Publishing an IPA of a few gigabytes to a pkg server on Cloudflare Workers stopped at "Publishing" with "A Worker script configured by the website owner exceeded its resource limits (CPU time or memory) and was terminated." Before it publishes, the server reads the whole IPA back to check its SHA-256, which takes about 16 seconds of CPU time per GiB there, so an IPA of about 2 GiB or more needed longer than the 30 seconds Cloudflare allows a request by default. The server's Worker now deploys with Cloudflare's maximum of 5 minutes, enough for the largest IPA a pkg server accepts (4 GiB). Deploy the server again to get it. An IPA that failed this way publishes when you run the same `pkg server publish` command again within a day, without uploading it again. Servers running the Docker image were not affected.

## 0.1.4 (2026-12-10)

### Fixes

#### pkg server publish shrinks an app icon the server would refuse, so the app still gets artwork

An app whose icon was larger than the server accepts as artwork got the placeholder icon, and `pkg server publish` warned that the icon was not used. pkg now writes a smaller PNG of the icon, with per-row filters that compress better and without an alpha channel when the icon is opaque. When it is still too large, pkg halves the icon's width and height until it fits, down to 128 pixels on a side. When no size fits, pkg publishes the build without artwork and warns, as before. The receipt gives the artwork's size in pixels and bytes, as `artwork` with `--output json`, and `pkg server publish --ipa <path> --dry-run` reports the artwork it would send.

#### pkg servers accept a full-size app icon as artwork

The largest artwork a pkg server accepts grows from 1 MiB to 5 MiB, enough for any 1024-pixel app icon, so `pkg server publish` sends the icon at full size. The pkg app on iPhone and iPad loads artwork of that size too.

## 0.1.3 (2026-12-10)

### Features

#### Choose which members can download each app on your pkg server

A pkg server can now give each app to a different group of people. Every server has the group All members, which always holds everyone you have invited, and you can add your own groups, such as Family or Beta Testers. Each app is available to All members, to the custom groups you choose, or to administrators only; members outside its groups never see the app in pkg, get no notifications about it, cannot install it, and get no in-app updates for it. Administrators always see every app.

Nothing changes when you upgrade: every existing app starts with All members, and so does each new app unless its first `pkg server publish --group <group>` names other groups. pkg itself always stays with All members, and an app left without any group is available to administrators only rather than to everyone. Taking someone out of a group, or a group off an app, applies at once, even to download links they already have; apps already on their iPhone keep working until their profiles expire.

Manage groups on the website under Settings (Groups, Members and each app's page) or from the terminal with `pkg server groups`, `pkg server apps access` and `pkg server members add --group`. See "Choose who can download each app" in the guide to running a pkg server.

#### Enroll members' iPhones and re-sign builds for them automatically

Members of a pkg server can now enroll their iPhone from the server's website: Safari downloads a short-lived profile, and installing it in Settings sends the iPhone's identifier to the server and leaves nothing installed. Nobody has to look up or send a UDID anymore. The website then tells the member how far their device is, and in its settings they can enroll a replacement iPhone or an iPad, rename devices and remove old ones.

With an App Store Connect API key in the server's settings, the server registers enrolled devices with Apple itself, waits out Apple's processing delay, and tells administrators by email and signed webhook when current builds miss a device. `pkg server resign` on your Mac then re-signs those builds, app extensions included, with fresh provisioning profiles and replaces them on the server in place: the version and build number stay the same and members get no new-build notification. Run it once, keep it polling with `--poll 15m`, or let it react to webhooks with `--listen`. Signing still happens only on your Mac. `pkg server devices` lists every enrolled device, its registration with Apple and the builds that miss it.

Administrators manage webhook endpoints, enrolled devices and failed registrations under Provisioning and Webhooks in the website's settings. Without an App Store Connect key, the server still collects UDIDs for you to register by hand.

#### Run your own pkg server for your iOS apps

pkg can now run a private server for the iOS apps you build, so the people whose iPhones you have registered can install and update them without a cable, TestFlight or the App Store. You host one pkg server at your own domain, on Cloudflare Workers or with the Docker image `ghcr.io/gotpkg/pkg-server`, and invite people by email. Members sign in on the server's website with a passkey, an emailed sign-in link, or a password with an authenticator app, and get the pkg iOS app there. In pkg they install your builds and get a notification naming the app, its version and what changed when a new one arrives; the details are encrypted for each iPhone, so Apple's push service never sees them. You manage members, builds and notifications from the website's account settings.

From your Mac, `pkg server login <url>` signs you in through the browser. `pkg server publish` archives, signs and uploads the app your `pkg-server.toml` describes, picking a build number newer than anything the server has; `pkg server publish --ipa <path>` publishes an IPA you already built, as in CI with an automation credential in `PKG_SERVER_TOKEN`. `pkg server list`, `pkg server info` and `pkg server members` (with `add` and `remove`) show and manage the server. Every one of them has `--dry-run` and `--output json`.

Apps can also offer their own updates through pkg by adding the `PkgAppUpdates` Swift package from this repository. See the guides on running a pkg server, publishing iOS apps and adding in-app updates.

### Fixes

#### Confirmation dialogs on the pkg server website open in the middle of the window

Dialogs that ask before an action, such as removing a member or deleting a group, opened in the top-left corner of the window.

## 0.1.2 (2026-11-23)

### Fixes

#### Show only the tools pkg update installs, not every version mise looks up

In a terminal, pkg update left one line on stderr for every tool in your mise config, even when you named a single package, and its display counted them as tools being updated ("0/67 tools"). Those lines only report mise looking versions up before it upgrades anything. They now update the display and disappear; a lookup that fails still stays on stderr. Piped output, --output json and CI runs still get every line mise prints.

## 0.1.1 (2026-11-23)

### Features

#### Add pkg shims, which point other package managers' global installs at pkg

pkg shims install writes small executables named brew, apt, npm, pip, winget and the other package managers mise can drive. With their directory first on PATH, a global install through one runs nothing and names the pkg command that does it, so what an agent installs is recorded in your mise config. Everything else runs the real tool, and the mise shim keeps your own mise bootstrap working. pkg shims list shows what each name runs and prints the PATH line to add; pkg shims remove deletes the shims.

#### See progress while pkg changes packages

In a terminal, pkg install, update, sync, remove and prune now show a live display while they work: the step pkg is on and how long it has taken, the package being worked on and how many remain, every formula, cask or tool mise is working on with its last phase, and a bar wherever mise has given a total, such as the formulae a package brings or a tool download's bytes. One line per finished item stays on stderr afterwards, and a failure still leaves every line mise printed. To count formulae, pkg install asks mise for each Homebrew package's plan first, which takes a fraction of a second. With stderr redirected, with --output json, or with CI set, output is exactly as before.

For pkg-core users, Progress gains Step and Plan events and InstallRequest gains report_plans. Code that matches every Progress event or builds an InstallRequest needs the new arm and field; ignoring the new events loses nothing.

### Fixes

#### Install and restore from the pkg website

The website now serves the release installer to command-line clients and includes guides for pkg setup, pkg bootstrap, and pkg update. Browser visits keep the marketing site and searchable documentation.

#### List installed packages without waiting on the network

pkg list, info, install, sync and update no longer wait on mise to fetch every Homebrew cask's definition before saying what is installed. pkg now leaves casks out of mise's check and reads them from Homebrew's Caskroom, so pkg list answers in about 0.2 s instead of 1–3 s and works offline. mise still checks every other package manager, apt included, on the machine. pkg install also stops asking what is installed before it installs a package nothing declares yet.

In JSON output, a package that is not installed now reports its version as null instead of an empty string.

#### Make pkg links shareable without breaking the installer

The homepage serves HTML to sharing crawlers and other clients by default. Standard curl and GNU Wget requests still receive the installer; custom download clients can use /install.sh to request it explicitly.

#### Meet pkg on the web

Explore pkg through a new marketing site and searchable Starlight documentation covering installation, packages, configuration, and automation.

The landing page has light and dark themes that follow your system setting. The documentation has its own theme picker.

Primaries icons give the landing page and documentation controls a consistent style.

Pages include OpenGraph metadata and a pkg-branded image for sharing previews.

## 0.1.0 (2026-11-19)

### Breaking Changes

#### Rename pkg upgrade to pkg update

pkg update updates everything your mise config declares, or the packages you name, exactly as pkg upgrade did. The upgrade command and its JSON receipt's upgraded list are gone: call pkg update and read updated instead.

### Features

#### Install pkg with one command

curl -fsSL https://gotpkg.dev | sh installs pkg at ~/.local/bin/pkg on macOS and Linux without a compiler or another package manager, checks the download against the release's SHA256SUMS, puts ~/.local/bin on PATH in your shell's startup file, and prints the command that loads it in the current terminal. Every release now carries install.sh and SHA256SUMS.

#### pkg update updates mise first

With no package names, pkg update now runs mise self-update before updating packages and tools, and pkg outdated lists a newer mise. A mise installed by Homebrew or another package manager is left to that package manager and listed as skipped. pkg finds mise on PATH, else in ~/.local/bin, and pkg context show works without mise.

#### Restore a machine with pkg bootstrap

pkg bootstrap runs mise bootstrap for your global configuration, a dotfiles repository (--from, --directory, --config-dir), or one config file (--config). It installs mise when it is missing, refuses before changing anything when ~/.config/mise already holds another configuration, moves the installer's PATH lines aside while your dotfiles deploy their own startup files, lets mise ask for passwords and answers in a terminal, and hands pkg to mise when it succeeds. --dry-run previews without running hooks or templated files.

#### Set up a new machine with pkg setup

pkg setup installs mise with mise's own installer when none is found, puts mise's shims on PATH when no mise config exists yet, and hands pkg to mise: it declares github:gotpkg/pkg and links ~/.local/bin/pkg to mise's shim, so pkg update keeps pkg current from then on. pkg context show reports who installed the pkg you are running.

#### Use pkg as a Rust library

Use the unpublished pkg-core crate through a Git or path dependency for typed package operations, explicit execution settings, progress callbacks, and recoverable errors. The pkg executable keeps its existing commands and output. The previous unpublished pkg implementation-module API is replaced.
