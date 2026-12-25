---
title: A Vision for pkg
updated: 2026-12-09
---

# A Vision for pkg

## Introduction

pkg is a package manager front end for one person's machines. mise already installs Homebrew formulae and casks, App Store apps, other system packages and developer tools, and records them in a config that rebuilds a machine with `mise bootstrap`. But using it day to day means remembering long commands (`mise -C ~ bootstrap packages use -g --yes brew-cask:iina`) and translating every `brew install` instruction by hand. pkg makes the everyday operations short and familiar: install, remove, find, describe, list, and keep current, with every change recorded in the dotfiles config mise reads. It also makes a new machine one command away: the installer gets pkg, and pkg gets mise and restores the configuration. Its main user is a person at a terminal; agents and scripts drive the same commands with `--output json`.

pkg also gives one person a private server for the iPhone apps they build. Sharing a build with a relative should not need a cable, a Mac running at download time, a VPN, or App Store review. `pkg server publish` builds, signs and publishes an app from the terminal to a pkg server the operator hosts under their own domain, on Cloudflare Workers or in a Docker container. The people they invite sign in to that server's website and the pkg iOS app, and install and update the apps their registered iPhones can run; the operator chooses which groups of them may download each app. Nobody has to look up a UDID: a member enrolls their iPhone from the website, the server can register it with Apple through the operator's App Store Connect API key, and `pkg server resign` on the operator's Mac re-signs the current builds to include it.

## Goals

- Turn any install instruction into one short command that installs the software and records it, so the config always describes the machine.
- Cover the whole life of a package from one tool: find it, learn what it is, install it, see what is outdated, update it, and remove it cleanly.
- Get a new machine from nothing to restored: `curl -fsSL https://gotpkg.dev | sh`, then one command that installs mise and applies the person's dotfiles, or prepares a machine that has none.
- Never surprise the person: say what changed and where, preview any change with `--dry-run`, and refuse rather than do more than was asked.
- Keep mise the single owner of package installation and of the config, pkg itself included once mise exists, so pkg's package operations add no state, no second source of truth, and nothing to migrate.
- Share an iOS app with the people whose iPhones are registered to the operator's Apple developer account: publish from the terminal, then let them install and update it from the pkg iOS app, which a private website hands them, with an optional Swift package that lets an app offer its own updates.

## Minimum viable product

On a Mac set up with Mise Bootstrap, `pkg install <manager>:<name>` installs any bootstrap package or tool and declares it in the file mise writes to; `pkg remove` takes it out and uninstalls it without touching anything else; `pkg search` and `pkg info` find and describe packages from Homebrew, mise's registry and the App Store; `pkg list`, `pkg outdated`, `pkg update` and `pkg sync` keep the machine current, mise included. Each has readable text output and an equivalent JSON contract.

On a new Mac or Linux machine, `curl -fsSL https://gotpkg.dev | sh` installs pkg without Rust, Homebrew or mise. `pkg bootstrap --from <dotfiles repository>` installs mise and applies that configuration through `mise bootstrap`; `pkg setup` gets a machine with no configuration ready for `pkg install`. Both hand pkg to mise, which updates it from then on.

The same package operations are available through the unpublished `pkg-core` Rust library. Other frontends can share the CLI's behavior through typed requests, results, errors, and progress without invoking the executable; foreign-language bindings are not part of the current product.

Each operator runs one pkg server: a website and API that run unchanged on Cloudflare Workers or Node in Docker, an invitation-only membership with passkeys, magic links, or a password with mandatory TOTP, groups of members that decide who may download each app, `pkg server` commands that publish an Xcode project or an existing signed IPA, short-lived download links the iOS installer can fetch, opt-in notifications of new builds, and the pkg iOS app (iOS 27), which connects to any pkg server. Apps that embed the `PkgAppUpdates` Swift package (iOS 17 and later) can offer their own updates through pkg's sign-in; apps without it lose nothing. Members enroll their devices from the website; with an App Store Connect API key the server registers them with Apple and generates provisioning profiles, and `pkg server resign` re-signs and refreshes current builds in place on the operator's Mac.

## Design principles

- **Human-first, agent-complete** — text is the default and `--help` shows only the everyday commands; the JSON contract and the discovery commands are complete but opt-in.
- **mise decides, pkg translates** — for packages, installation, version resolution and config writes go through mise's own commands; pkg edits a config file only to remove an entry mise cannot remove itself, and reads whether a Homebrew cask is installed from Homebrew's Caskroom, which mise answers only over the network.
- **Edit only what you own** — pkg writes to mise's write target and refuses to change a declaration in any other file, such as one shared with other machines.
- **Ask for exactly what was typed** — pkg adds no prompts of its own, and only `pkg bootstrap` in a terminal lets mise and the programs it runs ask for passwords and answers; a command that would do more than asked, like a prune that would take undeclared packages, refuses and explains.
- **The server decides who may download; Apple decides who may install** — membership and an app's groups control who sees a build and receives a download link, while only a device in the build's provisioning profile can install and run it. pkg never presents an account as a way around device registration: enrolling a device records it, registering it with Apple is a separate fact, and a build covers it only when that build's embedded profiles list it.
- **Say only what is known** — handing a build to iOS is a request, not an installation; only a launch report from an app that embeds the SDK shows that a build ran. Current-device bundle metadata establishes the installed build, URL-handler presence establishes only what the operator-controlled scheme convention can prove, and failed or absent local evidence is Unknown rather than Not installed. Every state the server, website and app show matches evidence they actually have.

When principles conflict, safety of the config and of installed software comes before brevity.

## Beyond the minimum

- Routing the shell's `brew install` and `brew uninstall` through pkg, so an instruction pasted unchanged works; today a zsh wrapper in the dotfiles does this separately. `pkg shims` already stops a global install through `brew`, `apt`, `npm`, `pip` and the other managers mise can drive and names the pkg command that does it, which tells an agent what to run but does not run it.
- Searching third-party Homebrew taps, which Homebrew's API does not cover.
- Cleaning up superseded Homebrew kegs, which mise does not remove after an upgrade.

## Non-goals

- Replacing mise's installers or keeping a database of its own for packages — mise already owns both, and a second record would drift. The pkg server keeps its own database because no other tool records its members and builds.
- Managing dotfiles, services or system settings itself — `mise bootstrap` does that. pkg only hands it an explicit `pkg bootstrap`, and its package commands, sync included, stay about packages.
- Installing Homebrew itself or calling `brew` — on these machines Homebrew is not installed; mise pours bottles directly.
- A public marketplace, or installing on iPhones the operator's Apple account has not registered — Apple's device registration decides who can run a build; the server neither bypasses nor sells around it.
- Signing in the cloud or holding signing keys — apps are signed and re-signed on the operator's Mac; the server never receives a private signing key. The only Apple keys it may hold are the push key and an App Store Connect API key, which registers devices and creates provisioning profiles but cannot sign code.

## Revision history

| Date       | Change                                                                                                                                                        | Related proposal                                                     |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| 2026-11-17 | Created this vision.                                                                                                                                          | N/A                                                                  |
| 2026-11-17 | Added the reusable Rust package API.                                                                                                                          | [proposal.0001](proposals/0001-reusable-package-library.md)          |
| 2026-11-18 | Added first-machine setup and bootstrap; `pkg update` replaced `pkg upgrade`.                                                                                 | [proposal.0002](proposals/0002-first-machine-bootstrap.md)           |
| 2026-11-21 | pkg reads whether a Homebrew cask is installed from the Caskroom.                                                                                             | [proposal.0007](proposals/0007-local-package-state.md)               |
| 2026-11-22 | Added shims that point other package managers' global installs at pkg.                                                                                        | [proposal.0005](proposals/0005-package-manager-shims.md)             |
| 2026-12-08 | Added the self-hosted pkg server, its iOS app, and the in-app updates Swift package; narrowed mise ownership and the no-database rule to package operations.  | [proposal.0008](proposals/0008-personal-app-store.md)                |
| 2026-12-09 | Added member groups that decide which members may see, download and update each app on a pkg server.                                                          | [proposal.0010](proposals/0010-member-groups-and-app-permissions.md) |
| 2026-12-09 | Added device enrollment on the website, optional App Store Connect device registration and profile generation, and local re-signing with `pkg server resign`. | [proposal.0009](proposals/0009-automatic-device-provisioning.md)     |
