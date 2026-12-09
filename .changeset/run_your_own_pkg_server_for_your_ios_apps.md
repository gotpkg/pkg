---
default: minor
---

# Run your own pkg server for your iOS apps

pkg can now run a private server for the iOS apps you build, so the people whose iPhones you have registered can install and update them without a cable, TestFlight or the App Store. You host one pkg server at your own domain, on Cloudflare Workers or with the Docker image `ghcr.io/gotpkg/pkg-server`, and invite people by email. Members sign in on the server's website with a passkey, an emailed sign-in link, or a password with an authenticator app, and get the pkg iOS app there. In pkg they install your builds and get a notification naming the app, its version and what changed when a new one arrives; the details are encrypted for each iPhone, so Apple's push service never sees them. You manage members, builds and notifications from the website's account settings.

From your Mac, `pkg server login <url>` signs you in through the browser. `pkg server publish` archives, signs and uploads the app your `pkg-server.toml` describes, picking a build number newer than anything the server has; `pkg server publish --ipa <path>` publishes an IPA you already built, as in CI with an automation credential in `PKG_SERVER_TOKEN`. `pkg server list`, `pkg server info` and `pkg server members` (with `add` and `remove`) show and manage the server. Every one of them has `--dry-run` and `--output json`.

Apps can also offer their own updates through pkg by adding the `PkgAppUpdates` Swift package from this repository. See the guides on running a pkg server, publishing iOS apps and adding in-app updates.
