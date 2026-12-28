---
id: guide.pkg-server
title: Run a pkg server
---

# Run a pkg server

## What it does

A pkg server is a private website and service you host at your own domain, such as `https://pkg.example.com`, for the iOS apps you build. People you invite by email sign in to the website, enroll their iPhone there, get the pkg iOS app, and in pkg browse your apps and install them over the air. pkg also tells members about new builds and, where the iPhone lets it tell, shows whether each app is installed on that iPhone and which build. The website is where members manage their account and devices and where administrators run the server. On your Mac, `pkg server publish` builds, signs and uploads each app, as [Publish iOS Apps](publishing-ios-apps.md) explains. With an App Store Connect API key, the server registers each enrolled iPhone with Apple itself, and `pkg server resign` on your Mac re-signs the current builds to include it, so nobody has to look up or send a UDID.

Two separate permissions decide who can use a build. The server decides who may see and download it: members only, nobody becomes a member without an invitation, and each app names the groups of members that may download it. Apple decides which iPhones may install and run it: only devices listed in the build's provisioning profile. An account on the server never makes an app installable on an iPhone your Apple account has not registered, and the website says which devices your current build of pkg covers rather than promising it installs.

The server runs on Cloudflare Workers, with D1, a private R2 bucket and a small Container that sends notifications, or as one Docker container with SQLite and a persistent volume behind an HTTPS proxy. Members, sign-in and the pkg app behave the same on both. The [server contract](../services/api/README.md) says who may do what and how publication, download links and notifications behave; the [API reference](../services/api/openapi.json) lists every operation; the [website contract](../apps/web/README.md) and the [pkg app contract](../apps/apple/README.md) describe what members see and do.

## How to use it

### Before you start

You need:

- A paid Apple Developer Program membership. Apps install only on iPhones registered in it, at most 100 per product family per membership year, and disabling or removing a device does not give its slot back.
- A domain for the server, such as `pkg.example.com`, served over publicly trusted HTTPS. Its host name becomes the domain members' passkeys belong to, so pick one you will keep.
- A domain to send invitations and sign-in links from. On Workers, onboard it to Cloudflare Email Service in the same Cloudflare account, which needs the domain on Cloudflare DNS. On Docker, verify it with [Resend](https://resend.com) and create an API key.
- An Apple Push Notification service authentication key (a `.p8` file) from the same Apple team, for new-build notifications.
- A Mac with Xcode 27.2, or the later version pkg pins, to build and sign apps. The server needs neither macOS nor Xcode.
- For Workers, a Cloudflare account on the Workers Paid plan, which Containers require, and Docker with Buildx on the machine you deploy from, which builds the notification Container's image. For Docker, a Linux host with persistent storage and ports 80 and 443 reachable from the internet.
- Optionally, an App Store Connect API key, so the server registers enrolled devices and generates provisioning profiles itself. Open App Store Connect's API page, [appstoreconnect.apple.com/access/integrations/api](https://appstoreconnect.apple.com/access/integrations/api), as the Account Holder or an Admin, choose Team Keys, and generate a key with the Admin role. Download its `.p8` file, which Apple offers only once, and note its key ID and the issuer ID shown above the keys. The key must belong to the team in `PKG_SERVER_PKG_TEAM_ID`. It cannot sign apps: signing stays on your Mac.

### Configure the server

Both deployments read the same settings and report any missing or invalid one by name. The server's origin, its passkey domain and its sign-in callback addresses come only from these settings, never from request headers.

| Setting                                                                                                                                    | Kind   | What it holds                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------ | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PKG_SERVER_ORIGIN`                                                                                                                        | public | The server's HTTPS origin, such as `https://pkg.example.com`. Its host is also the passkey domain and the sign-in issuer.                                                                                                                    |
| `PKG_SERVER_PKG_TEAM_ID`                                                                                                                   | public | The Apple team ID that signs your build of pkg. In-app updates work only for apps signed by this team.                                                                                                                                       |
| `PKG_SERVER_PKG_BUNDLE_ID`                                                                                                                 | public | The bundle identifier of your build of pkg, which notifications are addressed to. Bundle identifiers are unique across all Apple accounts, so choose one under a domain you control, such as `com.example.pkg`, instead of `dev.gotpkg.pkg`. |
| `PKG_SERVER_STORAGE`                                                                                                                       | public | Where builds are kept: `r2` on Workers, `filesystem` or `s3` on Docker.                                                                                                                                                                      |
| `PKG_SERVER_AUTH_SECRET`                                                                                                                   | secret | A random value of at least 32 characters, such as the output of `openssl rand -base64 32`. It signs sessions and encrypts authenticator secrets in the database.                                                                             |
| `PKG_SERVER_ADMIN_EMAIL`                                                                                                                   | secret | The address of the first administrator.                                                                                                                                                                                                      |
| `PKG_SERVER_EMAIL_FROM`                                                                                                                    | public | The sender of invitations and sign-in links, such as `pkg <pkg@pkg.example.com>`, on your sending domain.                                                                                                                                    |
| `PKG_SERVER_RESEND_API_KEY`                                                                                                                | Docker | Docker only, and secret: your Resend API key. Workers sends through Cloudflare Email Service and needs no key.                                                                                                                               |
| `PKG_SERVER_APNS_KEY_ID`, `PKG_SERVER_APNS_TEAM_ID`, `PKG_SERVER_APNS_PRIVATE_KEY`                                                         | secret | The push key's ID, the team that owns it, and the full contents of its `.p8` file.                                                                                                                                                           |
| `PKG_SERVER_APP_STORE_CONNECT_ISSUER_ID`, `PKG_SERVER_APP_STORE_CONNECT_KEY_ID`, `PKG_SERVER_APP_STORE_CONNECT_PRIVATE_KEY`                | secret | Optional, all three or none: the App Store Connect API key's issuer ID, key ID, and the full contents of its `.p8` file. Without them the server records enrolled devices and you register them yourself.                                    |
| `PKG_SERVER_PROFILE_SIGNING_CERTIFICATE`, `PKG_SERVER_PROFILE_SIGNING_KEY`                                                                 | secret | Optional, both or neither: a PEM certificate chain and its PEM private key, such as your domain's TLS certificate, to sign the enrollment profile so iOS shows it as verified. Without them the profile is unsigned and still works.         |
| `PKG_SERVER_DEVICE_LIMIT`                                                                                                                  | public | How many devices each member may enroll, 5 unless you set another number from 1 to 100.                                                                                                                                                      |
| `PKG_SERVER_S3_ENDPOINT`, `PKG_SERVER_S3_BUCKET`, `PKG_SERVER_S3_REGION`, `PKG_SERVER_S3_ACCESS_KEY_ID`, `PKG_SERVER_S3_SECRET_ACCESS_KEY` | secret | Docker with `PKG_SERVER_STORAGE=s3` only: a private bucket and a key that can read and write it.                                                                                                                                             |
| `PKG_SERVER_DATA_DIR`                                                                                                                      | Docker | The directory holding the SQLite database and, with `filesystem` storage, the builds. The image sets `/data`.                                                                                                                                |
| `PORT`                                                                                                                                     | Docker | The port the server listens on inside the container, 3000 by default.                                                                                                                                                                        |
| `PKG_SERVER_TRUSTED_PROXIES`                                                                                                               | Docker | The addresses of your reverse proxy. The server believes `X-Forwarded-*` headers only from these addresses; left empty, it believes none.                                                                                                    |

Create the push key for the push environment your build of pkg uses, or for both. A development export of pkg uses Apple's development environment and an ad hoc export uses production.

### Deploy on Cloudflare Workers

1. In a checkout of the pkg repository, run `mise run setup` once to install the toolchain.
2. Add your domain to the Cloudflare account as a zone, if it is not there already. The deployment attaches the host of `PKG_SERVER_ORIGIN` to the Worker as its custom domain.
3. Onboard your sending domain, the domain of `PKG_SERVER_EMAIL_FROM`, in Cloudflare Email Service (Email → Email Sending → Onboard domain), which needs the domain on Cloudflare DNS in the same account. The Worker may send only from the address in `PKG_SERVER_EMAIL_FROM`.
4. Create a Cloudflare API token for the account that can edit Workers scripts, Workers routes on your domain's zone, D1, R2 and Containers.
5. Put `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` and the settings above in `.env.local` at the root of the checkout, which Git ignores, or in the environment. `PKG_SERVER_WORKER_NAME` names the Worker, its D1 database and its R2 bucket, `pkg-server` unless you choose another name.
6. Run `mise run server:deploy:check`. It validates the settings and the Worker upload and deploys nothing.
7. Run `mise run server:deploy` and confirm. It creates the D1 database and the R2 bucket the first time, applies the database migrations, then deploys the Worker, its assets, its secrets and the notification Container together. The bucket stays private, with no public access and no `r2.dev` address: builds and profile images are served only through the server, which checks membership on every request. The Worker's scheduled handler sends queued notifications through the Container, which accepts requests only from the Worker and sends only to your pkg app.
8. The deploy finishes by checking `https://pkg.example.com/api/health`, which reports the status `ok` and the version you deployed. The rest of the site shows only its sign-in pages until you sign in.

`mise run server:deploy:preview` deploys a separate preview with its own Worker, database and bucket, named with `-preview`, at `https://<worker>-preview.<your subdomain>.workers.dev`, which must then be its `PKG_SERVER_ORIGIN`. A preview never uses production's domain, database or bucket.

### Deploy with Docker

The image `ghcr.io/gotpkg/pkg-server` runs on amd64 and arm64 Linux as a non-root user. The example in `apps/server/compose.example.yaml` runs it behind Caddy, which obtains and renews the HTTPS certificate.

1. On the host, copy `apps/server/compose.example.yaml` to `compose.yaml` and `apps/server/server.env.example` to `server.env`, in the same directory.
2. Fill in `server.env` with the settings above. Use `PKG_SERVER_STORAGE=filesystem` to keep builds on the volume, or `PKG_SERVER_STORAGE=s3` with the S3 settings to keep them in a private bucket.
3. In `compose.yaml`, replace `pkg.example.com` in the Caddyfile with the host of your `PKG_SERVER_ORIGIN`, and point that host name's DNS record at the machine. Only Caddy publishes ports, 80 and 443; the server listens on port 3000 inside the compose network.
4. Replace `latest` in the server's image with the release you run, such as `ghcr.io/gotpkg/pkg-server:0.2.0`. Every pkg release publishes the image under its version.
5. Leave `PKG_SERVER_TRUSTED_PROXIES` as the example sets it, to Caddy's pinned address on the compose network. Add no other address: a client that reaches the server directly could then claim any host or protocol.
6. Run `docker compose up -d`. The server applies database migrations before it accepts requests. Everything it keeps lives in the `server-data` volume mounted at `/data`: the database in `server.sqlite` and, with filesystem storage, the builds under `artifacts/`.
7. Open `https://pkg.example.com/api/health`. It reports the status `ok` and the version you run.

To upgrade, back up, change the image tag in `compose.yaml`, and run `docker compose up -d` again. Stopping the container lets a publication the server has already acknowledged finish before the process exits.

The Docker deployment is a single instance. Run exactly one server container per volume, on a local disk: SQLite cannot safely share its database file between containers or over a network file system. If you need more than one instance, use the Workers deployment.

### Become the first administrator

The server has no registration page. Only the address in `PKG_SERVER_ADMIN_EMAIL` can become the first administrator, by proving it receives mail.

1. Open the server's sign-in page, enter that address, and ask for a sign-in link. The email arrives with a link that works once, for 10 minutes.
2. Open the link, enter your name and, if you like, a profile image. You are signed in as an administrator.
3. In your account settings, add a passkey, or a password with an authenticator app.

### Sign and publish pkg itself

Members install pkg from your website. Each operator signs pkg with their own team for their own registered iPhones, so there is no public build of pkg that would install on your members' phones.

1. In your Apple developer account, register an explicit App ID for your pkg bundle identifier with the Push Notifications capability, and one for the same identifier followed by `.notifications`, pkg's notification service extension, with no capabilities. Register the iPhones you will install on yourself for this first build; members' devices can be enrolled later, as [Enroll members' devices](#enroll-members-devices) describes.
2. In your checkout, copy `apps/apple/Config/Identity.local.xcconfig.example` to `apps/apple/Config/Identity.local.xcconfig` and set `DEVELOPMENT_TEAM` and `PKG_BUNDLE_ID` to the values of `PKG_SERVER_PKG_TEAM_ID` and `PKG_SERVER_PKG_BUNDLE_ID`. The [pkg app contract](../apps/apple/README.md) describes the other settings.
3. Sign in from the Mac with `pkg server login https://pkg.example.com` as an administrator. To build pkg from CI instead, use an automation credential that may publish pkg's app.
4. In `apps/apple`, run `pkg server publish --team ABCDE12345 --dry-run` with your team ID, then the same command without `--dry-run`. The directory's `pkg-server.toml` generates the Xcode workspace and archives the `Pkg` scheme; [Publish iOS Apps](publishing-ios-apps.md) explains the rest.

Once a build with that team and bundle identifier is current, the website's home page offers it to every signed-in member.

Building pkg also sets up how it finds installed apps. Its `pkg-server.toml` sets `presence-schemes-from-server = true`, so before it generates the workspace, publishing asks the server for the presence schemes of every app whose current build registers one, and the new pkg build declares them, so pkg can ask iOS whether those apps are installed ([What members see in pkg](#what-members-see-in-pkg)). You do nothing for this; the generated project changes on its own. The server's answer holds scheme names only, with no app name, version or build, and the server gives it only to an administrator or to an automation credential allowed to publish pkg. A credential limited to other apps is refused with `PERMISSION_DENIED` before anything is built, and a server too old to list presence schemes stops the publish with `PRECONDITION_FAILED` until you upgrade it.

pkg declares its own scheme first, even when the current build of pkg registers none, then the server's schemes in catalog order, by app name, and keeps the first 25, the most iOS 27 lets one app declare. The dry run and the receipt list the schemes included and any left out over that limit.

A pkg build knows only the schemes the server listed when it was built. Publish pkg again after an app first publishes a build that registers its presence scheme, or after you add a new app that registers one; members get the new pkg build like any other pkg update. Until then pkg cannot use that app's scheme, and the app shows Unknown on iPhones where pkg cannot read installed apps directly. [Add In-App Updates](adding-in-app-updates.md) shows how an app registers its scheme.

### Invite members

Administrators invite people from the website's member list or from the terminal:

```sh
pkg server members add sam@example.com --dry-run
pkg server members add sam@example.com
```

The invitation email says what Sam is joining and that installing apps also needs their iPhone registered with you. Its link works once, only for that address, for 7 days. Adding an address that is already listed sends a new invitation and makes the earlier link unusable. To send the link another way, add `--print-link`. It is the only output that ever shows an invitation link, so give it only to that person. On Workers, Cloudflare Email Service is in beta, so an outage or its daily sending quota can stop invitations and sign-in links until it recovers; passkeys, passwords and `--print-link` keep working. Add `--admin` to make the new member an administrator.

`pkg server members` lists every address with its state (invited, active or disabled), its role and its custom groups. `pkg server members remove sam@example.com` withdraws a pending invitation, or disables the account and revokes its website sessions, its sign-ins in pkg, its in-app update credentials, its unexpired download links and its notification subscriptions, and takes the address out of every custom group. The last administrator cannot be removed. The [server command reference](../crates/pkg/docs/server.md) shows each command's output and errors.

### Choose who can download each app

Every member can see and download every app until you decide otherwise. Groups let you give one app to your family, another to a few close friends and a third to a small circle of testers, all on one server.

Every server has the group All members, which always holds every invited or active address and cannot be renamed, deleted or changed. You add custom groups of addresses, and each app names the groups that may download it. An app starts with All members. A member may see and download an app when it names All members or a custom group that lists their address; belonging to one of its groups is enough. Administrators always see and download every app.

Create a group and put people in it, before or after they join:

```sh
pkg server groups create "Beta Testers" --description "Early builds" --dry-run
pkg server groups create "Beta Testers" --description "Early builds"
pkg server groups members add "Beta Testers" sam@example.com
pkg server members add jo@example.com --group "Beta Testers"
```

Group names are unique without regard to case, and any command that takes a group accepts its name or its ID. A custom group holds only addresses that are invited or active: an unlisted or disabled address is refused, and removing an address from the allow list takes it out of every group. `pkg server groups` lists every group with how many addresses and apps it has, `pkg server groups members "Beta Testers"` lists its addresses, and `pkg server groups members remove "Beta Testers" sam@example.com` takes one out.

Then choose the app's groups:

```sh
pkg server apps access com.example.boxie
pkg server apps access com.example.boxie --group "Beta Testers" --dry-run
pkg server apps access com.example.boxie --group "Beta Testers"
```

Without `--group`, the command shows the app's groups. With one or more `--group`, it replaces them, and `--group "All members"` gives the app back to everyone. All members already holds everyone a custom group can, so it is never combined with a custom group: pkg refuses `--group "All members" --group "Beta Testers"`. `--clear` leaves the app to administrators only. The first publication of a new app can choose its groups too, with `pkg server publish --group "Beta Testers"`; after that, publishing never changes an app's groups. The website does the same under Settings: Groups to create groups and manage their addresses and apps, Members to choose an address's groups, and an app's page under Apps to choose who can download it. Adding an app to a custom group on the group's page keeps the app's other custom groups, but an app that had All members is then limited to that group, after the page asks. Adding an app to All members takes it out of its custom groups.

Two rules keep this safe:

- pkg itself always keeps All members, because members install every other app through it. The server refuses to take All members off pkg.
- An app never opens up by accident. An app with no group, after `--clear` or after you delete the only group it had, is available to administrators only; it never falls back to All members. `pkg server groups delete "Beta Testers" --dry-run` names every app that would be left that way.

A change applies at once. A member who loses access to an app stops seeing it in pkg, gets no notifications about it, cannot request it, and finds that a download link they already had stops working. An app with the update SDK on their iPhone hears that the server has no such app and offers no update. Copies already on their iPhone keep working until their profiles expire, as when you remove a member.

### Enroll members' devices

A member enrolls their iPhone on the website: on the home page, before installing pkg, or under Devices in their account settings, where they can also enroll a replacement iPhone or an iPad, rename a device, and remove one. Enrolling downloads a short-lived profile in Safari; once the member installs it in Settings, iOS sends the server the iPhone's identifier (UDID), model, iOS build and name, returns to the website and leaves nothing installed. A member who knows their iPhone is already registered in your developer account can skip enrollment and install pkg right away.

With App Store Connect credentials, the server takes it from there:

1. It registers the device in your developer account, or adopts it, without a new slot, when you registered it already. Its name there is the member's name and the device's label.
2. On new and renewed memberships, Apple holds each device beyond a platform's first 10 in a processing state for 24 to 72 hours, and no profile can include it until then. The website tells the member, and the server checks with Apple every 30 minutes.
3. Once Apple enables it, the server finds the current builds that do not cover it, among the apps the member may download, and emails every administrator a list. It also sends a `reprovision.needed` webhook, which `pkg server resign` can act on, as [Re-sign builds automatically](#re-sign-builds-automatically) describes.
4. After the builds are re-signed, the website shows the member that pkg is ready, and they get one email saying so.

When Apple refuses a registration permanently, for example because the year's 100 devices are used up or the key lacks access, the device's registration shows Apple's explanation under Provisioning in your account settings and in `pkg server devices`. Fix the cause and choose "Retry registration". A transient failure, such as Apple being unreachable, is retried on its own.

Without App Store Connect credentials, enrollment still saves the member a trip: Provisioning in your account settings and `pkg server devices` list every enrolled device's UDID. Add each under Devices in your Apple developer account, then publish new builds of pkg and of the apps that member should get, adding `--allow-provisioning-updates` so Xcode updates the provisioning profiles to include the new device. `pkg server publish` never registers a device itself. For a device that cannot open the enrollment profile, record its UDID for the member under Provisioning.

A member who removes a device keeps it registered in your developer account, since Apple never gives a slot back and you may still use it from Xcode; builds the server prepares from then on leave it out. Removing a member removes their devices the same way. `pkg server info com.example.boxie` shows which devices each Boxie build covers.

### Re-sign builds automatically

`pkg server resign` re-signs the current builds that miss an enabled device on your Mac, with fresh `pkg-managed` profiles the server generates, and replaces them on the server in place: same version, same build number, no new-build notification. It needs the Mac that holds your signing identity in its Keychain and your `pkg server login`. Run it once to catch up:

```sh
pkg server devices --pending
pkg server resign --dry-run
pkg server resign
```

To react without being asked, keep it running. `--poll 15m` checks the server every 15 minutes and needs no network setup. For an immediate reaction, also expose a local port with a tunnel, such as Cloudflare Tunnel or Tailscale Funnel, add the tunnel's HTTPS URL as a webhook endpoint under Webhooks in your account settings with the `reprovision.needed` event, and start the listener with the secret the website shows once:

```sh
PKG_SERVER_WEBHOOK_SECRET=pkgw_… pkg server resign --listen 127.0.0.1:8787 --poll 1h
```

"Send test" under Webhooks checks that a delivery arrives and is accepted. The listener rejects deliveries without a valid signature. The [server command reference](../crates/pkg/docs/server.md#re-signing-automatically) has a `launchd` example that keeps it running.

### Help a member get started

Send new members these steps, or go through them together.

1. Open the invitation email within 7 days and follow its link. Enter your name and, if you like, a profile image cropped to a square. You are now signed in on the website.
2. Optionally add a passkey, or a password with an authenticator app, in your account settings. A link sent to your email address always works for signing in as well.
3. On the iPhone, open the server's address in Safari and sign in. pkg needs iOS 27.0 or later. Choose "Enroll this iPhone", allow the download, then open Settings, tap Profile Downloaded and Install. Safari comes back to the website, which says how far your iPhone is: being registered, waiting for Apple (up to 72 hours), waiting for a new build of pkg, or ready. You get an email when pkg is ready. If your iPhone is already registered with the operator, choose "My iPhone is already registered" instead.
4. Install pkg from the home page once it says pkg is ready. iOS asks you to confirm. If iOS says the app needs Developer Mode when you open it, turn it on in Settings > Privacy & Security > Developer Mode; the iPhone restarts and asks you to confirm.
5. Back on the server's website in Safari, follow the link that connects pkg. pkg opens and shows the server's address; check that it is the server you expect and confirm. If the link does not open pkg, type the address into pkg instead.
6. Sign in when pkg asks. The server's sign-in page opens inside pkg: use your passkey, your password and authenticator code, or an emailed link, then allow pkg to access your account. A link you open from Mail returns you to the same sign-in.
7. Allow notifications if you want to hear about new builds. pkg works without them.

After that, members choose an app in pkg and install it, as [What members see in pkg](#what-members-see-in-pkg) describes.

A member who lost the invitation enters their address on the sign-in page and gets a sign-in link, valid for 10 minutes, that accepts the invitation the same way. An expired invitation link offers to send a new one while the address is still on the list.

Email access is an authentication method on this server. Anyone who can read a member's email can request a sign-in link and sign in as them, even after the member adds a passkey or password, so members should protect their email account as carefully as their account on the server. Password sign-in always asks for an authenticator code. Resetting a password signs out every session and leaves the authenticator in place; a member who loses their authenticator signs in with a passkey or an emailed link and sets up a new one.

### What members see in pkg

Each app in pkg shows whether it is on the iPhone the member is holding and, when pkg can tell, which build. pkg works this out on that iPhone alone. It looks again each time pkg comes to the foreground, when the member refreshes, and for a short while after an installation request, so an app updated or deleted while pkg was closed is caught the next time pkg opens.

| pkg shows                                    | It means                                                                                                                                                                             |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Installed, with a version and build          | pkg read that version and build from the app installed on this iPhone.                                                                                                               |
| Installed, Last ran with a version and build | The app is installed, and pkg saw that build start on this iPhone after it found the app. A build installed since then may not have run yet, so this is not the build installed now. |
| Installed, build unknown                     | An app that answers to the app's presence scheme is installed. pkg offers Open.                                                                                                      |
| Not installed                                | pkg has enough evidence that no copy of the app is on this iPhone.                                                                                                                   |
| Unknown                                      | pkg has no way to tell on this iPhone. This says nothing about whether the app is there.                                                                                             |

pkg has two sources, and uses the better one it has for each app.

On iPhones where it works, pkg reads the version and build from the installed apps themselves. That covers every app, with or without the update SDK, even one nobody has opened since it was installed, and it notices when an app is deleted. It counts an installed app as yours only when both its bundle identifier and the team in its provisioning profile match; a copy with the same bundle identifier signed by another team counts as another team's copy, never as your build. pkg shows the version and build exactly as the app states them. This source depends on the iOS release, as [Installed-app detection](#installed-app-detection) explains, and when it fails for an app, pkg moves on to the second source for that app.

The second source uses only public iOS features. An app built with the [update SDK](adding-in-app-updates.md) can register a presence scheme: `pkg-` followed by the lowercase hexadecimal SHA-256 of its bundle identifier's exact UTF-8 bytes, without lowercasing the identifier first. When this build of pkg declares that scheme, pkg asks iOS whether an app handles it. A yes shows Installed with the build unknown, because iOS says nothing about which build answered. Open launches the app with nothing attached to the link. Each time the app comes to the foreground, the SDK writes a small record on the iPhone naming the build that is running, as long as the app knows your server, from its own configuration or from pkg's sign-in. It writes the record even when the app is set not to send launch reports to the server; without a known server it writes none, and the build stays unknown. A record written after pkg found the app shows that build as the one that last ran on this iPhone. A record from before then does not count. Even a newer record does not say which build is installed now: another build of the app answers to the same scheme and writes no record until it runs, so pkg cannot see the replacement. That is why pkg labels it Last ran and makes no update claim from it.

A no from iOS shows Not installed only when all three of these hold:

- This build of pkg declares the app's scheme. An app published after this pkg build, or left out over the limit of 25, shows Unknown.
- Every build the server holds for the app, withdrawn and expired ones included, registers the scheme. Otherwise a copy of an older build without the scheme could still be on the iPhone, so pkg shows Unknown, even after a build with the scheme ran there.
- Reading installed apps directly did not turn up a copy it could not settle, such as one with a missing or unreadable profile.

A scheme cannot tell teams apart. When the catalog has the same bundle identifier under two teams, both apps show Unknown unless pkg can read the installed apps directly. On an iPhone where direct reading does not work, an app without the update SDK, or without its presence scheme, always shows Unknown.

The button follows from what pkg found:

- pkg read the installed build from the app, and it is older than the current build: the app gets an update badge, appears under Updates, and offers Update.
- pkg read the installed build, and it is the current build: Reinstall.
- pkg read the installed build, and it is newer than the current build, for example after you make an older build current or after a newer build was installed from Xcode: no badge, and Install, described as a downgrade with the warning that an older build may not work with newer app data.
- Not installed, Installed with the build unknown, Installed with only a Last ran build, or Unknown: Install, with no badge and no claim that it reinstalls, upgrades or downgrades anything.

pkg compares versions and builds as numbers on the iPhone, version first, then build, so 1.2 and 1.2.0 are the same version. A build installed from Xcode or anywhere else is compared the same way. A version or build that is not made of numbers is still shown, but pkg then cannot say whether an update is available, and offers Install. When pkg cannot reach the server to refresh the catalog, it keeps showing what it last found on the iPhone, with the time it found it, and makes no update claim until the catalog loads again. New-build notifications work as before.

Requesting installation hands the build to iOS and shows Installation requested, because iOS reports nothing back. The request alone never marks the app installed. pkg keeps checking for a short while afterwards and changes the app's state only when one of its sources sees the new copy.

Installation requests and the server's launch reports stay as history, each with its time, apart from what pkg found on the iPhone. A launch report means the build ran on one of the member's devices at that time; it does not mean that build is still installed, or that it is on this iPhone. Installations, in members' account settings on the website, lists their launch reports and says for each whether an update is available, as it always has, and members can delete reports there. The website never shows what pkg found on an iPhone, because pkg never sends it: no installed version or build, no installed or not-installed result and no list of apps reaches the server. Signing out of pkg, or switching servers, discards what pkg found.

## Worked example

Alex runs a pkg server for their family at `https://pkg.example.com` on a small Linux machine, with `PKG_SERVER_ADMIN_EMAIL=alex@example.com`. After `docker compose up -d`, Alex requests a sign-in link for that address, joins as the first administrator and adds a passkey. On their Mac:

```sh
pkg server login https://pkg.example.com
cd ~/Developer/pkg/apps/apple
pkg server publish --team ABCDE12345
pkg server members add sam@example.com
```

Sam accepts the invitation and, on their iPhone, chooses "Enroll this iPhone" and installs the profile. The server has Alex's App Store Connect key, so it registers the iPhone, finds that pkg and Boxie do not cover it, and emails Alex. `pkg server resign --poll 15m`, running on Alex's Mac, re-signs both builds within a quarter of an hour; Sam gets an email that pkg is ready, installs it from the website, connects it, signs in with a passkey and allows notifications. Boxie embeds the update SDK and registers its presence scheme, and the server holds no Boxie build without it, so the pkg build Alex published declares Boxie's scheme. Sam installs Boxie from pkg. Sam's iPhone runs an iOS release where pkg cannot read installed apps directly, so Boxie shows Installed with the build unknown, and an Open button. Sam taps Open, Boxie starts, and back in pkg it shows Boxie 2.3 (410) as the build that last ran on this iPhone. The next time Alex publishes Boxie, 2.4 (418), Sam's iPhone shows a notification and Boxie gets an update badge; Update replaces Sam's copy and keeps its data. Had Sam deleted Boxie instead, pkg would show Not installed the next time it opened.

## Limits and edge cases

### Supported iOS versions

- pkg supports every public iOS release from 27.0 through the newest 27.x. Betas and release candidates are outside that range. iOS refuses to install pkg on anything older, and the website says so before offering it. iOS 28 and later are not blocked, but they are unsupported until a later pkg release verifies them.
- The apps you publish keep their own minimum iOS versions, but members install them only through pkg, so a member whose iPhone cannot run iOS 27 cannot install anything from the server. The website tells such an iPhone so.
- The update SDK has its own range, iOS 17 and later; see [Add In-App Updates](adding-in-app-updates.md).

<!-- device-evidence: Over-the-air installation and in-app updates on iOS 27.0 are verified on a simulator only. -->

### Profile expiry and re-provisioning

- Every build carries its provisioning profile's expiry date, and the server shows it. Rebuilding can reuse a profile, so a new build may expire on the same day as the previous one.
- When a profile expires, iOS stops opening that build on every device, and the server stops offering it. Before that happens, renew the profile in your developer account, or let Xcode do it with `--allow-provisioning-updates`, and publish a new build. Members install it over the old copy and keep their data. With App Store Connect credentials, `pkg server resign --app <bundle id>` also renews it: the fresh `pkg-managed` profiles carry a new expiry date.
- pkg expires the same way. If its profile runs out, members reinstall pkg from the website once you have published a renewed build.

### Devices and re-signing

- Enrollment works in Safari on the device itself. Without a profile-signing certificate, Settings shows the enrollment profile as Not Verified; it still works, and installing it installs nothing permanent.
- An enrollment expires 15 minutes after the member starts it and works once. A device already enrolled to another member is refused rather than moved; the other member removes it, or you remove that member.
- Each member may enroll `PKG_SERVER_DEVICE_LIMIT` devices, 5 by default. Your Apple account's limit of 100 devices per product family per membership year applies to every device the server registers, and removing a device or a member never gives a slot back.
- Re-signing changes nothing but the provisioning profiles and signatures: the version, build number, entitlements and app extensions must stay the same, and the server refuses an IPA that changes them. Download links issued before a re-sign keep serving the earlier IPA until they expire 15 minutes later.
- The server never touches profiles you or Xcode manage. It creates and replaces only profiles named `pkg-managed …`, which you can delete in your developer account at any time; the next re-sign creates them again.

<!-- device-evidence: Enrollment through the Profile Service profile, its return to Safari, and installing a re-signed pkg with its notification service extension are not yet verified on a physical iOS 27 iPhone. -->

### Installed-app detection

- Reading installed apps directly relies on a sandbox escape in iOS that Apple has not fixed. Whether it works depends on the iOS release on each iPhone, and Apple can close it in any update. Where it fails, pkg falls back to presence schemes or shows Unknown, and never treats the failure as Not installed. Every build of pkg includes this reader.
- What pkg reads that way is limited: each installed app's `Info.plist` and provisioning profile, nothing else. It reads no documents and no app's data, writes nothing, and keeps no access once it has read.
- One build of pkg declares at most 25 presence schemes, pkg's own included. Apps past the limit, by name, show Unknown on iPhones where direct reading does not work.
- An app adopting its presence scheme needs a new build of the app and then a new build of pkg, as [Sign and publish pkg itself](#sign-and-publish-pkg-itself) describes.
- The server reads whether a build registers its presence scheme when it receives the IPA. Builds published before your server could do that are unknown, which counts the same as a build without the scheme, until something re-reads them. `pkg server resign` re-reads an app's current build when it re-signs it, keeping its version and build; publishing the same IPA again does not. Withdrawn and expired builds are never re-read, so an app that has one of those unread builds never shows Not installed through its scheme, only Installed or Unknown.
- Anyone can work out an app's presence scheme, and any app can register it. pkg trusts that the app answering is yours, as you already trust the apps you give pkg's keychain group. If a different app registers the scheme, pkg shows your app as Installed, and Open launches that other app.
- The records the update SDK writes on the iPhone live in pkg's shared keychain group, never leave the iPhone and carry no credential. Any app in that group can read or write them. They can remain after pkg signs out or an app is deleted, and pkg never takes one written before it found the app as proof of the build installed now.
- A newer pkg connected to an older server still reads installed apps directly where it can and compares builds on the iPhone, but cannot use presence schemes until the server is upgraded.

<!-- device-evidence: Reading installed apps directly, presence-scheme answers, Open and the SDK's on-device launch record are not yet verified on a physical iOS 27 iPhone. -->

### Storage

- An IPA can be up to 4 GiB. Uploads travel in parts and resume after an interruption; an upload that never finishes is deleted after 24 hours.
- The server keeps every build it publishes. Withdrawing a build stops new installations without freeing its space, so storage grows with each release.
- When storage runs out, publication fails before anything becomes visible, and nothing half-published appears in the catalog. On Docker the database shares the volume with the builds, so a full volume also stops sign-ins and installation requests. Grow the volume or bucket before it fills.

### Notifications

- Each notification names the app and build, such as "Boxie 2.4 (418)", over the first line of the release notes. The server encrypts these details for each iPhone with a key pkg sent when it turned notifications on, so Apple's push service carries only ciphertext. An iPhone whose pkg is signed out of your server shows only a generic "New build" alert.
- Publishing a new build queues one notification for each member who turned them on and may download the app. The server retries temporary failures with growing delays, drops subscriptions Apple reports as invalid, for example after pkg is deleted, and lists permanent failures for administrators on the website. A notification can arrive more than once, and Apple accepting it does not mean the iPhone showed it. A notification still queued for a member who has since lost access to the app is never sent.
- The receipt from `pkg server publish` reports the notification state. A delivery failure never undoes the publication: members still find the build in pkg.
- When pkg cannot subscribe an iPhone, it says why. The usual causes are a push key from another team, a key limited to the other push environment, or a `PKG_SERVER_PKG_BUNDLE_ID` that differs from the bundle identifier you built pkg with. Browsing and installation keep working.

### Backups and restore

A complete backup has three parts.

1. The database: D1 on Workers, whose Time Travel restores it to any minute of the last 30 days (export it as well if you need older copies), or `server.sqlite` on Docker. Stop the server container before copying that file, or copy the whole volume while it is stopped; a copy of a database that is being written can be unusable.
2. The stored files, builds and profile images: the R2 bucket, the S3 bucket or the volume's `artifacts` directory. Copy them after the database. Stored files never change once written, so the later copy contains every file the database refers to.
3. The configuration, kept apart from the data: `PKG_SERVER_AUTH_SECRET`, the push key, on Docker the Resend key, and `server.env` or the Worker's settings. A database restored without its original `PKG_SERVER_AUTH_SECRET` signs everyone out and can no longer check authenticator codes.

Restoring the server at the same domain keeps members, passkeys, pkg connections and in-app update credentials working. Moving to a new domain changes more. Passkeys belong to the old domain, so members sign in with an emailed link or their password and add new passkeys. Every pkg app reconnects to the new address, and every Mac runs `pkg server login` with it. Apps that pin the old address in the update SDK need a new build.

### Locked-out administrators

If every administrator loses access, the operator recovery task resets one account. It needs the deployment's own credentials and has no web route.

On Workers, from the checkout you deploy with and with the same configuration loaded:

```sh
mise run server:recover -- --email alex@example.com --dry-run
mise run server:recover -- --email alex@example.com
```

`mise run server:recover:preview` does the same for the preview deployment. Both find the deployment's database and bucket by the name you deploy under (`PKG_SERVER_WORKER_NAME`, `pkg-server` by default) and stop if that database does not exist.

On Docker, in the directory holding `compose.yaml`:

```sh
docker compose exec server pkg-server-recover --email alex@example.com --dry-run
docker compose exec server pkg-server-recover --email alex@example.com
```

Without `--email`, it resets the account for `PKG_SERVER_ADMIN_EMAIL`. The address must belong to an active account. The task deletes the account's passkeys, password and authenticator, revokes its sessions, pkg sign-ins, in-app update credentials and download links, and emails a new sign-in link to the account's own address. The dry run lists what it would revoke and sends nothing. Each run prints an audit receipt and records it in the database. Recovery ends in that mailbox, so keep it secure and reachable.

### Removing access and shutting down

- Removing a member, or taking an app away from them by changing groups, revokes their access at once. Apps already on their iPhone stay and keep working until their profiles expire: the server cannot remove an app from anyone's phone.
- Revoke an automation credential on the website as soon as the CI job that used it no longer needs it.
- To shut the server down, delete the Worker with its D1 database, R2 bucket and Container, or stop the compose project and delete its volume. Then revoke the push key, any automation credentials and, on Docker, the Resend key. Installed apps remain on members' iPhones until their profiles expire.

### Download links

- Requesting installation creates a download link for that one build, valid for 15 minutes, which iOS uses to fetch the manifest and the IPA without the member's session.
- The server checks membership, the member's access to the app, the build's availability and the link's expiry on every request, so removing a member, taking the app away from them or withdrawing a build stops new downloads at once. It cannot recall an IPA already downloaded or a download in progress.
- Anyone who obtains an unexpired link can download that build until the link expires. The server keeps these links out of its own logs; keep them out of any proxy or CDN logs you add, and never put `/dl/` responses in a shared cache. A downloaded IPA still installs only on devices in its profile.
