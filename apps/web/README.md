# pkg server website

`@gotpkg/server-web` is the pkg server's website: where a member gets pkg onto their iPhone and manages their account, and where administrators run the server. Members browse, inspect and install apps in pkg ([apps/apple/README.md](../apple/README.md)); the website lists no apps for members and requests installation of no app but pkg. The same build serves Cloudflare Workers and the Node server. This file owns the website's workflows. [services/api/README.md](../../services/api/README.md) owns authorization, membership, publication and notification semantics, and [services/api/openapi.json](../../services/api/openapi.json) owns every API operation the pages call; the pages never decide what a member may do, they ask the API.

Every page is rendered on the server, and every form submits to the server, so what a member types counts even before the page's scripts have loaded. A form that changes the server's members, credentials, builds, devices, webhooks or the member's own account, emails a sign-in or reset link, starts a device enrollment or requests an installation leads to a fresh page that says what happened, so reloading it repeats nothing. Browser code runs only where a task needs the browser: reading an invitation token from the link's fragment, passkey ceremonies, cropping a profile photo, copying text, handing a requested installation or an enrollment profile to iOS, and showing times in the visitor's own time zone.

## Before sign-in

Three pages render for a visitor without a session: `/sign-in`, `/join` and `/reset-password`. Every other page answers `307` with `Location: /sign-in?redirect=<the page's path and query>`, and that response carries no member, app or build data. `/api/health` and `/api/server` are the API's public routes; nothing else under `/api` or a page works without a member credential.

Every page response, signed in or not, carries:

| Header                    | Value                    | Why                                                                               |
| ------------------------- | ------------------------ | --------------------------------------------------------------------------------- |
| `Referrer-Policy`         | `no-referrer`            | Pages show installation links and invitation state; no URL leaves in a `Referer`. |
| `Cache-Control`           | `private, no-store`      | Private pages stay out of shared caches and the back-forward cache's disk.        |
| `Content-Security-Policy` | `frame-ancestors 'none'` | The consent and credential pages cannot be framed.                                |
| `X-Content-Type-Options`  | `nosniff`                |                                                                                   |

The pages load nothing from another origin and send nothing to analytics. A `?redirect=` value is used only when it is a path on this origin (`/…`, not `//…`); anything else goes to the home page. A form posted from another origin is refused.

## Signing in

`/sign-in` offers the server's sign-in methods (`GET /api/server` `signInMethods`):

- **Passkey.** "Sign in with a passkey" runs a WebAuthn ceremony for the server's relying party, the host of `PKG_SERVER_ORIGIN`.
- **Sign-in link.** The visitor enters an email address and the page always answers "If this address is on this server's list, a sign-in link is on its way", whether or not the address is listed. The link works once, for 10 minutes. For a listed address with no account yet, the email holds a fresh invitation instead, which `/join` completes.
- **Password.** Email address and password, then the six-digit code from the member's authenticator app. A correct password never signs anyone in without the code. A member without a password and a verified authenticator cannot use this method.

After signing in, the page goes to the `?redirect=` path, or home.

"Forgot your password?" asks for an address and answers the same way for every address. The server emails a reset link only to an active member who has a password. The link opens `/reset-password`, which sets a new password, signs out every session, leaves the authenticator app as it was, and does not sign anyone in.

A visitor who is already signed in and opens `/sign-in` goes straight to the redirect target, unless the page was opened to sign in again (`?reauthenticate=true`, see [Sign-in methods](#sign-in-methods)).

## Joining

An invitation link is `<PKG_SERVER_ORIGIN>/join#token=<token>`. The token sits in the fragment, so it never reaches a server log or a `Referer`; the page reads it in the browser and asks the API what it is (`POST /api/auth/invitation/inspect`).

| Invitation state     | What the page shows                                                                                                                                                          |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| valid                | The server's host, the invited address, and a form: name (required) and a profile photo (optional).                                                                          |
| expired              | That the link expired, and "Send a fresh link", which always answers that a new invitation is on its way if the address is still listed (`POST /api/auth/invitation/renew`). |
| superseded           | That a newer invitation replaced this link, and that a sign-in link from `/sign-in` brings a fresh one.                                                                      |
| used                 | That the invitation was already used, with a link to sign in.                                                                                                                |
| withdrawn, not found | That the link no longer works, and to ask the server's administrator.                                                                                                        |

The valid form explains what joining does and does not do: the person joins this server, and installing an app also needs their iPhone registered with the operator's Apple developer account, which joining does not do.

The optional photo is a file the browser can open. The page shows it in a square frame the person can zoom and move, then sends the cropped square as a JPEG of at most 1024 by 1024 pixels and 2 MB (`PUT /api/me/image`), lowering the JPEG quality until it fits. The server strips the photo's metadata. Without a photo, the server shows the member's initials.

Submitting accepts the invitation (`POST /api/auth/invitation/accept`), which creates the account and signs the person in, then uploads the photo. The page then offers how to sign in next time: create a passkey, or set up an authenticator app and then a password. Both are optional; a member who skips them signs in with a sign-in link, and continues home.

### The first administrator

There is no setup page and no first-visitor account. While the server has no administrator, a sign-in link requested for the operator's `PKG_SERVER_ADMIN_EMAIL` lists that address as an invited administrator and emails it an invitation; any other address gets the usual answer and no email. The operator requests that link on `/sign-in` and joins as above. Only someone who can read that mailbox can finish.

## Getting pkg

The home page, `/`, enrolls the member's iPhone, installs pkg itself and connects it to this server. It states that pkg needs iOS 27.0 or later before offering anything. When the browser reports an iPhone or iPad on an older iOS, the page says that this device cannot use the server, because pkg is the only way to install the server's apps, and offers neither enrollment nor installation.

### Enrolling a device

A build installs only on devices its provisioning profile lists, so the page first makes sure the operator knows the member's device. When the member has no enrolled device (`GET /api/me/devices`) and has not said their iPhone is already registered (`deviceEnrollmentSkipped` on `GET /api/me`), the page offers enrollment before pkg:

- On an iPhone or iPad, "Enroll this iPhone" (or "Enroll this iPad") starts an enrollment (`POST /api/me/device-enrollments`) and hands its profile to Safari. The page then explains how to finish: allow the download, open Settings, tap Profile Downloaded and then Install. Installing sends the device's identifier to the server, which brings the member back to this page; nothing stays installed on the device. "Download the profile again" remains until the enrollment expires, 15 minutes later.
- In any other browser, the page says to open it in Safari on the iPhone to enroll that iPhone, and offers no enrollment.
- "My iPhone is already registered" records that choice (`PATCH /api/me` with `deviceEnrollmentSkipped: true`) and goes straight to installing pkg. The page does not ask again; Devices in the account settings still enrolls devices.

When iOS brings the member back, the address holds `?enrollment=` and the page says what happened:

| Value           | What the page says                                                                        |
| --------------- | ----------------------------------------------------------------------------------------- |
| `received`      | The device was received, followed by its status below.                                    |
| `expired`       | The enrollment expired before the profile was installed; start again.                     |
| `used`          | That enrollment was already completed; start again to enroll another device.              |
| `unknown`       | The enrollment is not one this server started; start again.                               |
| `taken`         | This device is enrolled to another member; ask the server's administrator.                |
| `limit-reached` | The member already has as many devices as the server allows; remove one in Devices first. |
| `unsupported`   | Only an iPhone, iPad or iPod touch can be enrolled.                                       |

Once the member has devices, the page lists each by label with what it means for pkg (`Device.pkgStatus`):

| Status              | What the page says                                                                                                                   |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `registering`       | The device was received and is being registered with Apple.                                                                          |
| `processing`        | Apple is processing the device, which can take 24 to 72 hours, and no build can include it until then.                               |
| `waiting-for-build` | The device is registered with Apple and waiting for a build of pkg that includes it; the member will get an email when pkg is ready. |
| `ready`             | pkg's current build includes the device.                                                                                             |
| `action-needed`     | The device's identifier reached the server, and the operator needs to finish registering it.                                         |

The page offers installing pkg once one of the member's devices is `ready`, or when the member said their iPhone is already registered. Until then it says that pkg can be installed once a build includes one of their devices, and never claims it is ready before.

### Installing pkg

When the operator has published pkg (the app whose team and bundle identifier are `PKG_SERVER_PKG_TEAM_ID` and `PKG_SERVER_PKG_BUNDLE_ID`), the page shows its current build's version and build number and offers "Install pkg". When they have not, the page says that pkg is not available on this server yet. There is no public download of pkg.

"Install pkg" asks the API for a grant for pkg's current build (`POST /api/artifacts/<artifactId>/installation-grants`) and hands its `itms-services` URL to the browser. The page then says the installation was requested, never that it was installed, and keeps an "Install again" link until the grant's expiry. It also explains what happens next and the recovery paths:

- iOS asks to confirm, then pkg downloads on the Home Screen.
- Nothing happens: open this page in Safari on the iPhone; other browsers and computers cannot install iOS apps.
- The link expired: request the installation again.
- iOS says it cannot install the app: the likely cause is that pkg's provisioning profile does not cover the iPhone. Enroll the iPhone, or ask the operator to register it and publish a new build. A copy already on the phone is untouched.

The page then offers the connection link `pkg-server://connect?origin=<percent-encoded PKG_SERVER_ORIGIN>&protocol=1`. It carries no credential. When pkg is already installed, the link alone configures it, with no second installation. The page also shows the origin to type into pkg when the browser cannot open the link.

## Connecting pkg and the command line

pkg on iOS (client `pkg-ios`) and the `pkg` command line (client `pkg-cli`) sign in through the server's OAuth authorization endpoint in a browser. The website supplies two pages for that flow:

- `/sign-in` with a signed authorization request in its query. Any sign-in method continues the authorization once it succeeds. A sign-in link requested from this page continues the same authorization in whatever browser opens it, for example Safari when Mail opens the link while pkg waits in its own browser sheet; the callback then hands pkg its one-time code.
- `/oauth/consent`, which requires a session. It names the client ("pkg on iPhone" or "pkg on the command line"), the server, and the signed-in address, and asks "Allow" or "Don't allow". Allowing sends the browser to the client's registered callback with a code bound to the client's PKCE challenge. The page never shows or forwards a token.

## Account settings

Every signed-in page shows the member's photo, or initials without one, and that opens the account settings at `/settings`. Each settings page lists the others and has "Sign out", which ends the browser session.

### Profile

`/settings` shows the member's name, email address and photo or initials. The member can change the name, choose a new photo (cropped as in [Joining](#joining)) or remove the photo.

### Sign-in methods

`/settings/sign-in` manages how the member signs in:

- Passkeys: list, add, and remove. A sign-in link to the member's address always remains, so removing every passkey never locks the member out.
- Authenticator app: set up (scan the QR code or enter the setup key, then confirm with a code), or remove. Removing it turns password sign-in off until a new authenticator is confirmed. A member who has a password enters it to set up or remove an authenticator app.
- Password: offered only after an authenticator app is confirmed. Adding one (`POST /api/auth/password/set`) or changing it signs the member's other sessions out.

Changing a credential needs a recent sign-in, at most 10 minutes old. When the API refuses a change for that reason (`SESSION_NOT_FRESH`), the page says so and offers "Sign in again", which opens `/sign-in?reauthenticate=true&redirect=/settings/sign-in`.

### Installations

`/settings/installations` lists the member's own launch reports: app, version and build, iOS version, first and last seen, and whether an update is available. A report means only that the build ran. The member can delete each one. A report from an app the member may no longer access stays listed and deletable, but shows only the bundle identifier the app reported, with no app name and no update availability, as for an app the server does not have.

### Devices

`/settings/devices` lists the member's enrolled devices, newest first: label, model, when it was enrolled, and its status for pkg in the words of [Enrolling a device](#enrolling-a-device). The member can:

- Rename a device's label.
- Remove a device, after confirming. The confirmation says plainly that the device stays registered with the operator's Apple developer account, keeps installing builds that already include it until their profiles expire, and is left out of builds the server prepares from now on.
- Enroll another device, such as a replacement iPhone or an iPad, the same way as on the home page, which brings them back to this page, while they have fewer devices than the server allows (`MyDevices.limit`); the page says how many that is. In a browser that is not on an iPhone or iPad, the page says to open it in Safari on the device to enroll.

### Administration

Administrators' settings also list the administration pages. A member who is not an administrator gets the not-found page at these paths, and the API refuses their requests anyway.

- `/settings/members`, the allow list: each address with its state (invited, active, disabled), role, name, invitation expiry and custom groups. Add an address as a member or administrator, optionally choosing custom groups for it, delivering the invitation by email or as a link to copy; the groups apply before the person joins. Adding a listed address resends its invitation and adds it to any groups chosen. "Copy a new link" warns that it replaces the earlier link. Change a role. Change an invited or active address's custom groups. Remove an address after confirming what removal revokes, including its custom groups; the server refuses to remove the last administrator and the page says why.
- `/settings/groups`, the groups that decide who may download each app: All members, marked built-in, first, then every custom group, each with its number of addresses and apps. Create a custom group with a name and an optional description; a name another group already has, without regard to case, is refused and the page says so.
- `/settings/groups/<groupId>`, one group: its name, description, addresses and the apps it may download, each app marked when this is its only group. Add any app the group does not have yet, except that a custom group never offers the server's pkg app, which keeps All members alone, and says why; remove an app from the group; removing it from an app it is the only group of asks first and says the app becomes administrator-only. All members is never combined with a custom group: adding an app that has All members to a custom group asks first, saying that members outside the group lose the app, and then limits the app to that group; adding an app that has custom groups to All members asks first, naming the groups it leaves, and then gives it to every member. Adding an app to a custom group keeps its other custom groups. For a custom group, rename it or change its description, add an invited or active address, and remove an address. Delete it after a confirmation that says how many apps it is removed from and names every app it is the only group of, which become administrator-only rather than falling back to All members. All members shows every invited or active address and its apps, and says its addresses cannot be changed and it cannot be renamed or deleted; its apps change like any group's, except that the server's pkg app cannot be removed from it, and the page says why.
- `/settings/apps`, every app with its artwork (or a placeholder), name, current build's version and build number, and who may download it: all members, the names of its groups, or administrators only.
- `/settings/apps/<appId>`, an app's builds and who may download it. "Who can download" shows the audience and offers exactly one of three: all members; only the custom groups the administrator checks, at least one; or administrators only. The custom groups are offered only with the second choice, so All members is never combined with them, and with no custom groups the second choice says to create one under Groups. Saving replaces the app's groups, and members outside them lose the app, its download links, notifications and updates at once. On the server's pkg app, all members stays chosen and the other choices are unavailable, and the page says why: members install every other app through pkg. The current build and every retained build show their state (current, available, withdrawn or expired), version and build, minimum iOS version, device families, publication time, size, signing mode, the provisioning profile's real expiry, release notes, and compatibility notices for each entitlement change from the build it replaced. Each build lists the registered devices its profile covers, and the page lists each member's latest reported build. The administrator can withdraw a build (installed copies are unaffected) and make an available build current. Making a build current names the build the page last saw as current; when someone else changed it meanwhile, the page says so and shows the builds as they are now instead of overwriting the other choice.
- `/settings/automation`, publishing credentials for `pkg server publish` in CI: name, expiry and an optional set of apps. The secret appears once, right after creation, with the hint to store it as `PKG_SERVER_TOKEN`; afterwards only its prefix shows. Revoke.
- `/settings/notifications`, notification deliveries that failed permanently or whose device token APNs invalidated.
- `/settings/provisioning`, every member's enrolled devices (`GET /api/devices`): member, label, UDID, model, registration state with Apple's explanation, status for pkg, and the apps whose current build misses the device. A `manual` device says that the server has no App Store Connect key, so the administrator registers the device in their Apple developer account and publishes new builds. "Retry registration" returns a `failed` device to registration once its cause is fixed. "Record a device" adds a device for an active member by email address, UDID, label and optional model, for a device that cannot open the enrollment profile.
- `/settings/webhooks`, the outbound webhook endpoints: URL, events, description, whether it is enabled, and its secret's prefix. Add an endpoint with its URL, events and an optional description; the signing secret appears once, right after creation, with the hint to give it to `pkg server resign` as `PKG_SERVER_WEBHOOK_SECRET`. Change an endpoint's URL, events and description, enable or disable it, rotate its secret (shown once again), send a test delivery and see what the endpoint answered, and delete it. Below the endpoints, the deliveries that failed permanently.

Removing a member, deleting a group, withdrawing a build, removing a passkey, removing the authenticator app, revoking an automation credential, removing a device, rotating a webhook secret and deleting a webhook endpoint each ask for confirmation first.

## Runtimes

The same source builds twice with [Astro](https://astro.build), as the public website in [`site/`](../../site) does: [TanStack Redact](https://tanstack.com/redact/latest/docs/overview) stands in for React and React DOM in the few interactive islands, and controls are native HTML unless one needs behavior HTML lacks, in which case it is a React Aria component that works under Redact. While [TanStack/redact#163](https://github.com/TanStack/redact/issues/163) is open, no page uses React Aria's collection components. Both builds render every page on the server and mount the API in the same process.

| Build                             | Command                                | Output                                                                        |
| --------------------------------- | -------------------------------------- | ----------------------------------------------------------------------------- |
| Workers                           | `mise run server:build:workers`        | `dist/client/`, `dist/server/` (the Worker and its generated `wrangler.json`) |
| Workers, for the end-to-end suite | `PKG_SERVER_WEB_BUILD=e2e astro build` | `dist/e2e/`                                                                   |
| Node                              | `mise run server:build:node`           | `dist/node/client/`, `dist/node/server/entry.mjs`                             |

During server rendering the pages call the API in process through a fetcher the runtime supplies for that request, with the visitor's cookie; there is no network hop and no token in client JavaScript. A form the API answers with a cookie, such as a sign-in, passes that cookie on to the browser. In the browser, islands call same-origin `/api`.

### Workers

`src/server.ts` is the Worker. Its `fetch` serves `/api/*` and `/dl/*` from `@gotpkg/server-api` and every other path from Astro. Its `scheduled` handler, triggered every minute, drains the notification outbox through the APNs sender, runs device registration with Apple and webhook delivery, and runs the server's maintenance. It exports `ApnsSender`, the Durable Object that runs the Node APNs sender built from [apps/server/Dockerfile](../server/Dockerfile) in a Cloudflare Container; the Worker reaches it only through its Durable Object binding, and always the same instance, so the server runs one sender.

The Container uses the `durable_object` scheduling policy. `wrangler.jsonc` names its image (`sender`), and `ApnsSender` starts it through the Durable Object Container API as a `lite` instance with Internet access and the sender's environment. Before forwarding a delivery request it waits for the sender's `/health` to answer, for at most 30 seconds. A sender that does not become ready answers `503`, which the outbox counts as nothing sent and retries on a later run. The Container stops after 5 minutes without requests.

Configuration comes from Worker variables and secrets with the names in [Configuration](#configuration); the origin and relying party never come from the request. D1 holds the database and a private R2 bucket the artifacts, through the API's Workers adapters. `wrangler.jsonc` holds no operator-specific value: `tools/worker-config.ts` writes the deploy configuration for production or for a preview from the environment, and a preview never names a production database, bucket, route or Worker.

`tools/deploy.ts` deploys a build (`mise run server:deploy`, `server:deploy:preview`, and `server:deploy:check` for a dry run). It reads `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, the server's variables and secrets, and `PKG_SERVER_WORKER_NAME` (default `pkg-server`) from the environment or the repository's `.env.local`. Production's Worker, D1 database and R2 bucket are all named `PKG_SERVER_WORKER_NAME`, and it serves only the host of `PKG_SERVER_ORIGIN`, as a custom domain in a zone of the same account; a preview's names end in `-preview` and it serves only its own `workers.dev` host, which must be its `PKG_SERVER_ORIGIN`. The tool creates the database and the bucket when the account has none by those names, applies the migrations, deploys the Worker with its secrets and the Container, and fails unless `/api/health` at `PKG_SERVER_ORIGIN` then answers.

### Node

The Node build exports, from `dist/node/server/entry.mjs`:

```ts
export function handlePage(request: Request, context: PageContext): Promise<Response>;

interface PageContext {
    /** Calls the API in process for this request. */
    fetchApi(request: Request): Promise<Response>;
    server: { origin: string; pkgTeamId: string; pkgBundleId: string };
}
```

[`apps/server`](../server) mounts it after `/api` and `/dl`. It serves the built static files from `dist/node/client/`, resolved next to `entry.mjs`, and every page.

## Configuration

The Worker reads the server's shared configuration (validated by `@gotpkg/server-core`):

| Name                                                                                                                          | Kind     |
| ----------------------------------------------------------------------------------------------------------------------------- | -------- |
| `PKG_SERVER_ORIGIN`, `PKG_SERVER_PKG_TEAM_ID`, `PKG_SERVER_PKG_BUNDLE_ID`, `PKG_SERVER_EMAIL_FROM`, `PKG_SERVER_DEVICE_LIMIT` | variable |
| `PKG_SERVER_AUTH_SECRET`, `PKG_SERVER_ADMIN_EMAIL`                                                                            | secret   |
| `PKG_SERVER_APNS_KEY_ID`, `PKG_SERVER_APNS_TEAM_ID`, `PKG_SERVER_APNS_PRIVATE_KEY`                                            | secret   |
| `PKG_SERVER_APP_STORE_CONNECT_ISSUER_ID`, `PKG_SERVER_APP_STORE_CONNECT_KEY_ID`, `PKG_SERVER_APP_STORE_CONNECT_PRIVATE_KEY`   | secret   |
| `PKG_SERVER_PROFILE_SIGNING_CERTIFICATE`, `PKG_SERVER_PROFILE_SIGNING_KEY`                                                    | secret   |

`PKG_SERVER_STORAGE` is `r2` on Workers. The APNs Container's own secret is derived from `PKG_SERVER_AUTH_SECRET`, so it needs no separate setting.

The Worker sends email through Cloudflare Email Service's `send_email` binding `EMAIL`, so it needs no email credential and never reads `PKG_SERVER_RESEND_API_KEY`. The deploy configuration allows the binding to send only from the address in `PKG_SERVER_EMAIL_FROM`, and refuses a `PKG_SERVER_EMAIL_FROM` without a valid address. That address's domain must be onboarded to Email Service in the same Cloudflare account.

## Tests

Vitest covers the pages' pure parts (`src/**/*.test.ts`) and the deploy-configuration tool (`tools/*.test.ts`). Playwright (`e2e/`) runs the built site twice, once in workerd with local D1 and R2, and once in the Node server, each on its own fresh database and on ports other than the website's 4327 and 4328.

Email in the end-to-end runs goes to a sink: a small HTTP server the suite starts, which the tests read to follow invitation and sign-in links. On Node the suite starts apps/server's harness itself (`startPkgServer`) with the sink's `EmailSender`; on Workers it builds into `dist/e2e/` with the one module that creates the email sender (`#email-sender`) swapped for the sink's. Production builds contain only the Email Service sender. `mise run server:dev` swaps it for one that prints each message in the terminal, so a local server can be joined without an email provider.

Publishing in the suite goes through the API, as `pkg server publish` would, with a tiny generated IPA (`buildFixtureIpa` from `@gotpkg/server-core/testing`).
