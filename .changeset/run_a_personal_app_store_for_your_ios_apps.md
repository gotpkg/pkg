---
default: minor
---

# Run a personal app store for your iOS apps

pkg can now run a private store for the iOS apps you build, so the people whose iPhones you have registered can install and update them without a cable, TestFlight or the App Store. You host one store at your own domain, on Cloudflare Workers or with the Docker image `ghcr.io/gotpkg/pkg-store`, and invite people by email. Members sign in on the store's website with a passkey, an emailed sign-in link, or a password with an authenticator app, and get the pkg iOS app there. In pkg they install your builds and hear when a new one arrives. You manage members, builds and notifications from the website's account settings.

From your Mac, `pkg store login <url>` signs you in through the browser. `pkg store publish` archives, signs and uploads the app your `pkg-store.toml` describes, picking a build number newer than anything the store has; `pkg store publish --ipa <path>` publishes an IPA you already built, as in CI with an automation credential in `PKG_STORE_TOKEN`. `pkg store list`, `pkg store info` and `pkg store members` (with `add` and `remove`) show and manage the store. Every one of them has `--dry-run` and `--output json`.

Apps can also offer their own updates through pkg by adding the `PkgAppUpdates` Swift package from this repository. See the guides on running a store, publishing iOS apps and adding in-app updates.
