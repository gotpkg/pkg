# Store website

`@gotpkg/store-web` is the personal app store's website: the pages a member uses in a browser to join, sign in, browse the catalog, request installations and manage the store. The same build serves Cloudflare Workers and the Node server. This file owns the authenticated web workflows. [services/api/README.md](../../services/api/README.md) owns authorization, membership, publication and notification semantics, and [services/api/openapi.json](../../services/api/openapi.json) owns every API operation the pages call; the pages never decide what a member may do, they ask the API.

## Before sign-in

Three pages render for a visitor without a session: `/sign-in`, `/join` and `/reset-password`. Every other page answers `307` with `Location: /sign-in?redirect=<the page's path and query>`, and that response carries no catalog, member or build data. `/api/health` and `/api/store` are the API's public routes; nothing else under `/api` or a page works without a member credential.

Every page response, signed in or not, carries:

| Header                    | Value                    | Why                                                                               |
| ------------------------- | ------------------------ | --------------------------------------------------------------------------------- |
| `Referrer-Policy`         | `no-referrer`            | Pages show installation links and invitation state; no URL leaves in a `Referer`. |
| `Cache-Control`           | `private, no-store`      | Private pages stay out of shared caches and the back-forward cache's disk.        |
| `Content-Security-Policy` | `frame-ancestors 'none'` | The consent and credential pages cannot be framed.                                |
| `X-Content-Type-Options`  | `nosniff`                |                                                                                   |

The pages load nothing from another origin and send nothing to analytics. A `?redirect=` value is used only when it is a path on this origin (`/…`, not `//…`); anything else goes to the catalog.

## Signing in

`/sign-in` offers the store's sign-in methods (`GET /api/store` `signInMethods`):

- **Passkey.** "Sign in with a passkey" runs a WebAuthn ceremony for the store's relying party, the host of `STORE_ORIGIN`.
- **Sign-in link.** The visitor enters an email address and the page always answers "If this address is on the store's list, a sign-in link is on its way", whether or not the address is listed. The link works once, for 10 minutes. For a listed address with no account yet, the email holds a fresh invitation instead, which `/join` completes.
- **Password.** Email address and password, then the six-digit code from the member's authenticator app. A correct password never signs anyone in without the code. A member without a password and a verified authenticator cannot use this method.

After signing in, the page goes to the `?redirect=` path, or to the catalog.

"Forgot your password?" asks for an address and answers the same way for every address. The store emails a reset link only to an active member who has a password. The link opens `/reset-password`, which sets a new password, signs out every session, leaves the authenticator app as it was, and does not sign anyone in.

A visitor who is already signed in and opens `/sign-in` goes straight to the redirect target, unless the page was opened to sign in again (`?reauthenticate=true`, see [Credentials](#credentials)).

## Joining

An invitation link is `<STORE_ORIGIN>/join#token=<token>`. The token sits in the fragment, so it never reaches a server log or a `Referer`; the page reads it in the browser and asks the API what it is (`POST /api/auth/invitation/inspect`).

| Invitation state     | What the page shows                                                                                                                                                          |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| valid                | The store's name, the invited address, and a form: name (required) and a profile photo (optional).                                                                           |
| expired              | That the link expired, and "Send a fresh link", which always answers that a new invitation is on its way if the address is still listed (`POST /api/auth/invitation/renew`). |
| superseded           | That a newer invitation replaced this link, and that a sign-in link from `/sign-in` brings a fresh one.                                                                      |
| used                 | That the invitation was already used, with a link to sign in.                                                                                                                |
| withdrawn, not found | That the link no longer works, and to ask the store's administrator.                                                                                                         |

The valid form explains what joining does and does not do: the person joins this store, and installing an app also needs their iPhone registered with the operator's Apple developer account, which joining does not do.

The optional photo is a file the browser can open. The page shows it in a square frame the person can zoom and move, then sends the cropped square as a JPEG of at most 1024 by 1024 pixels and 2 MB (`PUT /api/me/image`), lowering the JPEG quality until it fits. The store strips the photo's metadata. Without a photo, the store shows the member's initials.

Submitting accepts the invitation (`POST /api/auth/invitation/accept`), which creates the account and signs the person in, then uploads the photo. The page then offers how to sign in next time: create a passkey, or set up an authenticator app and then a password. Both are optional; a member who skips them signs in with a sign-in link.

### The first administrator

There is no setup page and no first-visitor account. While the store has no administrator, a sign-in link requested for the operator's `STORE_ADMIN_EMAIL` lists that address as an invited administrator and emails it an invitation; any other address gets the usual answer and no email. The operator requests that link on `/sign-in` and joins as above. Only someone who can read that mailbox can finish.

## Profile

`/profile` shows the member's name, email address and photo or initials. The member can change the name, choose a new photo (cropped as in [Joining](#joining)) or remove the photo.

### Credentials

The profile's credentials section manages how the member signs in:

- Passkeys: list, add, and remove. A sign-in link to the member's address always remains, so removing every passkey never locks the member out.
- Authenticator app: set up (scan the QR code or enter the setup key, then confirm with a code), or remove. Removing it turns password sign-in off until a new authenticator is confirmed. A member who has a password enters it to set up or remove an authenticator app.
- Password: offered only after an authenticator app is confirmed. Adding one (`POST /api/auth/password/set`) or changing it signs the member's other sessions out.

Changing a credential needs a recent sign-in, at most 10 minutes old. When the API refuses a change for that reason (`SESSION_NOT_FRESH`), the page says so and offers "Sign in again", which opens `/sign-in?reauthenticate=true&redirect=/profile`.

"Sign out" ends the browser session and clears every cached page.

## Catalog

`/` lists the store's apps with artwork (or a placeholder), name, and the current build's version and build number. "Update available" appears on an app only when the member's own launch reports show an older running build (`caller.updateAvailable`); without launch reports the catalog claims nothing about the member's copy.

`/apps/<appId>` shows the app's description and its current build:

- version and build, minimum iOS version, device families, publication time, size, signing mode, and the provisioning profile's real expiry
- release notes
- compatibility notices for every entitlement change from the build it replaced, for example that data synced in the previous iCloud environment will not appear
- "Installing this build replaces a copy of the same app already on your iPhone and keeps its data." The page never says the build is newer than the member's copy.

Below it, the build history lists every retained build with the same facts and its state: current, available, withdrawn or expired. Withdrawn and expired builds have no install action. History does not promise that an older build can safely replace newer data, and the page says so.

### Requesting an installation

"Request installation" on an available build asks the API for a grant for that build (`POST /api/artifacts/<artifactId>/installation-grants`) and hands its `itms-services` URL to the browser. The page then says the installation was requested, never that it was installed, and keeps an "Install again" link until the grant's expiry. It also explains what happens next and the recovery paths:

- iOS asks to confirm, then the app downloads on the Home Screen.
- Nothing happens: open this page in Safari on the iPhone; other browsers and computers cannot install iOS apps.
- The link expired: request the installation again.
- iOS says it cannot install the app: the likely cause is that this build's provisioning profile does not cover the iPhone. The operator must register the device and publish a new build. The existing copy on the phone is untouched.

## Getting pkg

`/get-pkg` installs pkg itself and connects it to this store. Before offering anything it states that pkg needs iOS 27.0 or later. When the operator has published pkg (the app whose team and bundle identifier are `STORE_PKG_TEAM_ID` and `STORE_PKG_BUNDLE_ID`), the page requests its installation through the same grant path as any other app. There is no public download of pkg.

The page then offers the connection link `pkg-store://connect?origin=<percent-encoded STORE_ORIGIN>&protocol=1`. It carries no credential. When pkg is already installed, the link alone configures it, with no second installation. The page also shows the origin to type into pkg when the browser cannot open the link.

## Connecting pkg and the command line

pkg on iOS (client `pkg-ios`) and the `pkg` command line (client `pkg-cli`) sign in through the store's OAuth authorization endpoint in a browser. The website supplies two pages for that flow:

- `/sign-in` with a signed authorization request in its query. Any sign-in method continues the authorization once it succeeds. A sign-in link requested from this page continues the same authorization in whatever browser opens it, for example Safari when Mail opens the link while pkg waits in its own browser sheet; the callback then hands pkg its one-time code.
- `/oauth/consent`, which requires a session. It names the client ("pkg on iPhone" or "pkg on the command line"), the store, and the signed-in address, and asks "Allow" or "Don't allow". Allowing sends the browser to the client's registered callback with a code bound to the client's PKCE challenge. The page never shows or forwards a token.

## Installations

`/installations` lists the member's own launch reports: app, version and build, iOS version, first and last seen, and whether an update is available. A report means only that the build ran. The member can delete each one.

## Administration

Administrators see an "Administration" section. A member who is not an administrator gets the not-found page at these paths, and the API refuses their requests anyway.

- `/admin/members`, the allow list: each address with its state (invited, active, disabled), role, name and invitation expiry. Add an address as a member or administrator, delivering the invitation by email or as a link to copy. Adding a listed address resends its invitation. "Copy a new link" warns that it replaces the earlier link. Change a role. Remove an address after confirming what removal revokes; the store refuses to remove the last administrator and the page says why.
- `/admin/automation`, publishing credentials for `pkg store publish` in CI: name, expiry and an optional set of apps. The secret appears once, right after creation, with the hint to store it as `PKG_STORE_TOKEN`; afterwards only its prefix shows. Revoke.
- `/admin/notifications`, notification deliveries that failed permanently or whose device token APNs invalidated.
- On an app's page: withdraw a build (installed copies are unaffected), make an available build current, the registered devices each build's profile covers, and each member's latest reported build. Making a build current names the build the page last saw as current; when someone else changed it meanwhile, the page says so and reloads the builds instead of overwriting their choice.

## Runtimes

The same source builds twice. Both builds serve every page through TanStack Start with server rendering, and both mount the store API in the same process.

| Build                             | Command                  | Output                                                                        |
| --------------------------------- | ------------------------ | ----------------------------------------------------------------------------- |
| Workers                           | `vite build`             | `dist/client/`, `dist/server/` (the Worker and its generated `wrangler.json`) |
| Workers, for the end-to-end suite | `vite build --mode e2e`  | `dist/e2e/`                                                                   |
| Node                              | `vite build --mode node` | `dist/node/client/`, `dist/node/server/server.js`                             |

During server rendering the pages call the API in process through a fetcher the runtime supplies for that request, with the visitor's cookie; there is no network hop and no token in client JavaScript. In the browser the pages call same-origin `/api`.

### Workers

`src/server.ts` is the Worker. Its `fetch` serves `/api/*` and `/dl/*` from `@gotpkg/store-api` and every other path from TanStack Start. Its `scheduled` handler, triggered every minute, drains the notification outbox through the APNs sender and runs the store's maintenance. It exports `ApnsSender`, the Durable Object that runs the Node APNs sender built from [apps/server/Dockerfile](../server/Dockerfile) in a Cloudflare Container; the Worker reaches it only through its Durable Object binding, and always the same instance, so the store runs one sender.

The Container uses the `durable_object` scheduling policy. `wrangler.jsonc` names its image (`sender`), and `ApnsSender` starts it through the Durable Object Container API as a `lite` instance with Internet access and the sender's environment. Before forwarding a delivery request it waits for the sender's `/health` to answer, for at most 30 seconds. A sender that does not become ready answers `503`, which the outbox counts as nothing sent and retries on a later run. The Container stops after 5 minutes without requests.

Configuration comes from Worker variables and secrets with the names in [Configuration](#configuration); the origin and relying party never come from the request. D1 holds the database and a private R2 bucket the artifacts, through the API's Workers adapters. `wrangler.jsonc` holds no operator-specific value: `tools/worker-config.ts` writes the deploy configuration for production or for a preview from the environment, and a preview never names a production database, bucket, route or Worker.

`tools/deploy.ts` deploys a build (`mise run store:deploy`, `store:deploy:preview`, and `store:deploy:check` for a dry run). It reads `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, the store's variables and secrets, and `STORE_WORKER_NAME` (default `pkg-store`) from the environment or the repository's `.env.local`. Production's Worker, D1 database and R2 bucket are all named `STORE_WORKER_NAME`, and it serves only the host of `STORE_ORIGIN`, as a custom domain in a zone of the same account; a preview's names end in `-preview` and it serves only its own `workers.dev` host, which must be its `STORE_ORIGIN`. The tool creates the database and the bucket when the account has none by those names, applies the migrations, deploys the Worker with its secrets and the Container, and fails unless `/api/health` at `STORE_ORIGIN` then answers.

### Node

The Node build exports, from `dist/node/server/server.js`:

```ts
export function handlePage(request: Request, context: PageContext): Promise<Response>;

interface PageContext {
    /** Calls the store API in process for this request. */
    fetchApi(request: Request): Promise<Response>;
    store: { origin: string; name: string; pkgTeamId: string; pkgBundleId: string };
}
```

[`apps/server`](../server) mounts it after `/api` and `/dl`. It serves the built static files from `dist/node/client/`, resolved next to `server.js`, and every page.

## Configuration

The Worker reads the store's shared configuration (validated by `@gotpkg/store-core`):

| Name                                                                                         | Kind     |
| -------------------------------------------------------------------------------------------- | -------- |
| `STORE_ORIGIN`, `STORE_NAME`, `STORE_PKG_TEAM_ID`, `STORE_PKG_BUNDLE_ID`, `STORE_EMAIL_FROM` | variable |
| `STORE_AUTH_SECRET`, `STORE_ADMIN_EMAIL`                                                     | secret   |
| `STORE_APNS_KEY_ID`, `STORE_APNS_TEAM_ID`, `STORE_APNS_PRIVATE_KEY`                          | secret   |

`STORE_STORAGE` is `r2` on Workers. The APNs Container's own secret is derived from `STORE_AUTH_SECRET`, so it needs no separate setting.

The Worker sends email through Cloudflare Email Service's `send_email` binding `EMAIL`, so it needs no email credential and never reads `STORE_RESEND_API_KEY`. The deploy configuration allows the binding to send only from the address in `STORE_EMAIL_FROM`, and refuses a `STORE_EMAIL_FROM` without a valid address. That address's domain must be onboarded to Email Service in the same Cloudflare account.

## Tests

Vitest covers the pages' pure parts and components (`src/**/*.test.{ts,tsx}`) and the deploy-configuration tool (`tools/*.test.ts`). Playwright (`e2e/`) runs the built app twice, once in workerd through `vite preview` with local D1 and R2, and once in the Node server, each on its own fresh database and on ports other than the website's 4327 and 4328.

Email in the end-to-end runs goes to a sink: a small HTTP server the suite starts, which the tests read to follow invitation and sign-in links. On Node the suite starts apps/server's harness itself (`startStoreServer`) with the sink's `EmailSender`; on Workers it builds with `--mode e2e` into `dist/e2e/`, which swaps the one module that creates the email sender (`#email-sender`) for the sink's. Production builds contain only the Email Service sender. `vite dev` swaps it for one that prints each message in the terminal, so a local store can be joined without an email provider.

Publishing in the suite goes through the API, as `pkg store publish` would, with a tiny generated IPA (`buildFixtureIpa` from `@gotpkg/store-core/testing`).
