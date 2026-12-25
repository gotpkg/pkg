# pkg server API

`@gotpkg/server-api` is the HTTP surface of a pkg server: the operations under `/api`, Better Auth under `/api/auth`, and the download capabilities under `/dl`. It runs unchanged on Cloudflare Workers (D1 and R2) and on Node (SQLite and a directory or S3 bucket); server-core (`packages/server-core`) owns the domain rules it calls.

Two documents own the contract. [`openapi.json`](openapi.json) owns every operation, schema, status, problem code, pagination rule and the upload and download wire formats. This README owns what OpenAPI cannot express: who may call what, how membership and sign-in behave, how a publication moves through its states, what a grant and a notification promise, and what a deployment must keep true. [`openapi.canonical.json`](openapi.canonical.json) is `openapi.json` merged with the Better Auth endpoints the server offers; every client generates from it.

## Credentials and what each may do

Every request carries at most one credential. A bearer token's prefix says which kind it is.

| Credential            | How it is sent                                                              | What it may do                                                                                                                                | Limits                                                                                                                                          |
| --------------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Browser session       | `__Secure-pkg-server.session_token` cookie (Secure, HttpOnly, SameSite=Lax) | Every member operation and Better Auth's account endpoints; administrator operations when the member is an administrator                      | 30 days, renewed daily while used; revoked by sign-out, password reset, password change (other sessions), member removal and operator recovery  |
| OAuth access token    | `Authorization: Bearer pkga_…`, issued to `pkg-ios` or `pkg-cli`            | The same operations as a session; the `/api/clients/…` operations only with a token issued to `pkg-ios`                                       | 1 hour; refresh tokens (`pkgr_…`) rotate on every use and last 30 days; refused unless issued for this server's API audience                    |
| Automation credential | `Authorization: Bearer pkgp_…`                                              | Publishing only: preflight, presence schemes, uploads, publication and re-provisioning, optionally restricted to listed app IDs               | Expires (1 to 366 days, default 90); revocable; stops working when its creator is no longer an active administrator                             |
| Update credential     | `Authorization: Bearer pkgu_…`                                              | Only `/api/updates/v1`: update checks, grants for the current eligible artifact of an app signed by the server's pkg team, and launch reports | 30 days; a rotated credential keeps working for at most 24 hours; revoked by logout, server switch, member removal and administrator revocation |
| Download capability   | The token in `/dl/<token>/…`                                                | GET and HEAD of one artifact's manifest and IPA                                                                                               | 15 minutes; rechecked on every request                                                                                                          |

The server keeps only SHA-256 hashes of OAuth tokens, automation and update credentials, download tokens, invitation tokens, sign-in link tokens and enrollment challenges. Webhook signing secrets are the exception, because the server signs with them: it keeps them encrypted with a key derived from `PKG_SERVER_AUTH_SECRET`.

An operation's `security` in `openapi.json` decides which credentials it accepts. Role names in a requirement narrow it: `administrator` (the member's role at the time of the request), `pkg-ios` (an access token issued to the iOS client) and `publishing` (an automation credential). A request with no credential gets 401 `auth.unauthenticated` (`update.credential-missing` on the update protocol). A credential of a kind the operation does not accept, or a member without the role, gets 403 `auth.forbidden`. Every member credential is checked against current membership on every request: a session or token of a disabled member stops working at once, and a role change applies to the next request.

Nothing is reachable without a member credential except `GET /api/health`, `GET /api/server`, the OAuth authorization server metadata, Better Auth's sign-in and invitation endpoints, `/dl` with a valid capability, and `POST /api/device-enrollments/responses` with a valid enrollment challenge.

Unsafe browser requests must come from the server's own origin: a request with an `Origin` or `Sec-Fetch-Site` header that is not same-origin gets 403 `auth.cross-origin`. The API answers no CORS requests. Native clients and the CLI send neither header.

## Membership

The allow list holds the addresses that may have accounts. Addresses match case-insensitively after trimming and are stored lowercased. Each entry is `invited` (no account yet), `active` or `disabled`, and has the role `member` or `administrator`.

- Adding an address (`PUT /api/members/{email}`) lists it as invited and creates an invitation. Adding a listed address never creates a second entry: it creates a new invitation, and the previous link stops working at once. Re-adding a disabled address invites it again; accepting that invitation reactivates the same account with the same member ID.
- `delivery: "email"` emails the link and the receipt says whether the provider accepted it (`emailSent`, `emailFailure`). `delivery: "link"` sends nothing and returns `invitationUrl`. No other response, log or receipt contains an invitation link.
- An invitation works only for its address, only once, and for 7 days. Accepting it (`POST /api/auth/invitation/accept` with the token and a required name) creates the account and signs the person in. The redemption is one atomic database write, so two concurrent acceptances of one link create one account.
- An expired link can ask for a fresh one (`POST /api/auth/invitation/renew`). The answer is the same whether or not an email went out; one is sent only while the address is still invited.
- A sign-in link requested for an invited address (`POST /api/auth/sign-in/magic-link`) is emailed as a fresh invitation with the sign-in link lifetime, replacing older links. For an address that is not listed, or is disabled, the answer is the same and no email is sent.
- Removing an address (`DELETE /api/members/{email}`) withdraws a pending invitation, or disables the account. Disabling revokes, in one atomic write, the member's sessions, OAuth access and refresh tokens, update credentials, outstanding download grants, push subscriptions and unfinished device enrollments, deletes their launch reports, and removes their enrolled devices, so provisioning profiles the server generates later leave those devices out. Either way the address leaves every custom group in the same write, so re-inviting it starts with none. The receipt counts what was revoked. The last active administrator can be neither removed nor demoted (409 `member.last-administrator`).
- The bootstrap administrator: while the allow list has no administrator, the configured `PKG_SERVER_ADMIN_EMAIL` is listed as an invited administrator. Nothing is emailed at startup. The operator enters that address on the sign-in page and receives a short-lived link that accepts the invitation. There is no first-visitor registration.

No endpoint creates an account any other way: Better Auth's sign-up endpoint is disabled, the magic link refuses sign-up, and the database hook that guards every Better Auth user creation refuses all of them. Only active members get a session, whatever the sign-in method.

Profile images are visible only to signed-in members of the same server. An upload is a square JPEG or PNG of at most 1024 by 1024 pixels and 2 MB, identified by its content; the server removes every metadata block without re-encoding and keeps the result in artifact storage. Removing the image or disabling the account deletes it.

## Groups and app access

Groups decide which members may see and download each app. Every server has one built-in group, All members (ID `all-members`), whose members are always every invited or active address on the allow list. It cannot be renamed, deleted or edited. Administrators create custom groups and manage them through `/api/groups`:

- A custom group has a name of 1 to 100 characters and an optional description of at most 500, both trimmed. Names are unique among the server's groups, All members included, compared without regard to case: a duplicate, or `all-members`, All members' ID, is refused with 409 `group.name-taken`.
- A custom group lists invited or active addresses. An invited address can be added before it joins, so its access is in place when it first signs in. Adding a disabled address is refused (409 `member.disabled`) and an unlisted one is not found (404 `member.not-found`). Adding to or removing from a group is idempotent. Removing an address from the allow list removes it from every custom group.
- An administrator places an address in groups when inviting it (`groupIds` on `PUT /api/members/{email}`, which adds), replaces its custom groups (`groupIds` on `PATCH /api/members/{email}`), or edits one group's addresses (`PUT` and `DELETE /api/groups/{groupId}/members/{email}`).
- Deleting a custom group removes, in one write, its addresses and its place on every app. An app it was the only group of is left with none and becomes administrator-only; it never falls back to All members. The receipt lists the apps the group could download and marks those.
- Any attempt to change All members is refused with 409 `group.built-in`.

Every app names the groups that may download it:

- The apps of a server that predates groups start with All members, so upgrading changes nothing for anyone.
- A newly published app gets All members, unless its first publication names other groups (`groupIds` on the publication). Publishing again never changes an app's groups, and naming groups for an app the server already has is refused (409 `publication.existing-app-groups`).
- `PUT /api/apps/{appId}/groups` replaces an app's groups at any time. An empty list makes the app administrator-only. The server's pkg app, the app with `PKG_SERVER_PKG_TEAM_ID` and `PKG_SERVER_PKG_BUNDLE_ID`, must keep All members, because members install every other app through it: removing it is refused with 409 `app.all-members-required`, and so is a first publication of pkg that names other groups.
- An app has All members alone, one or more custom groups, or no group. All members already holds every address a custom group can hold, so naming it together with a custom group is refused with 422 `app.all-members-combined`, both in `PUT /api/apps/{appId}/groups` and in a first publication.
- Only administrators manage groups and app access. Automation credentials cannot, and a publication from one that names groups is refused (403 `auth.forbidden`). Every change is written with an audit receipt in the same atomic write.

### The app-access rule

A signed-in caller may access an app exactly when they are an administrator, or they are an active member and the app is assigned to All members or to a custom group that lists their address. Membership in several groups is a union: one is enough. The rule lives in one place, server-core's `access` module, and every operation that exposes an app evaluates it against the database at the time of the request, so a change to a group, an app's groups or a role applies to the next request:

| Surface                                                | A caller without access gets                                                                           |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| `GET /api/apps`                                        | Apps they may not access are filtered out before paging; counts and cursors reveal nothing about them. |
| An app, its releases or artwork, a build               | The same 404 as a missing one: `app.not-found` or `artifact.not-found`.                                |
| `POST /api/artifacts/{artifactId}/installation-grants` | 404 `artifact.not-found`.                                                                              |
| `/dl/<token>/…`                                        | 403 `download.revoked`, on every request, so losing access stops unexpired download links at once.     |
| Notifications                                          | Nothing queued; an entry queued before they lost access is cancelled when it is due, never sent.       |
| `POST /api/updates/v1/check`                           | `unknown-app`, as for an app the server does not have.                                                 |
| `POST /api/updates/v1/grants`                          | 409 `update.offer-stale`, as for an app the server does not have.                                      |
| `GET /api/me/installations`                            | Their own launch reports, with `appId` and `appName` null and `updateAvailable` false for those apps.  |

Administrators see every app with its groups (`App.groups`, null for everyone else). Launch reports are recorded whatever the caller's access, and only the reporting member sees them. Apps already installed stay installed: the server decides who may download, and Apple decides who may install.

## Sign-in

The website offers three independent methods. Each ends in a session only for an active member.

Passkeys use the relying party ID of `PKG_SERVER_ORIGIN`'s host. Registering one needs a session created in the last 10 minutes, which an accepted invitation or a fresh sign-in provides.

Sign-in links (Better Auth's magic links) are emailed only to active members, last 10 minutes, work once, and stop working when a newer link is requested for the same address. Their redirect targets must be paths on the server's own origin. A consumed, expired or superseded link cannot create a session.

Passwords always need TOTP:

- A password can be added (`POST /api/auth/password/set`) only after a TOTP authenticator is verified, from a session created in the last 10 minutes. Adding it signs out every other session.
- Every password sign-in (`/sign-in/email` and `/sign-in/username`) answers a correct password with a TOTP challenge and no session. A correct password for an account without a verified authenticator is answered exactly like a wrong one.
- A challenge never marks a device trusted (`trustDevice` is refused), email codes are not offered, and backup codes cannot complete a sign-in: `/two-factor/verify-backup-code` is disabled.
- Disabling TOTP makes password sign-in fail until a new authenticator is verified. Replacing it means disabling it and enrolling again.
- Password reset links go only to active members who already have a password. A reset revokes every session, leaves TOTP unchanged, and signs nobody in.
- Changing a password needs a session created in the last 10 minutes and signs out every other session.

Recovery from lost credentials uses a passkey or a sign-in link. Email access is therefore a way to sign in, and a member's mailbox is part of their account's security.

Better Auth endpoints answer with Better Auth's error body (`{ "code", "message" }`). A refusal that needs recent sign-in is 403 `SESSION_NOT_FRESH`.

Better Auth endpoints the server does not offer are disabled and absent from the canonical document: sign-up, user updates and email changes, account deletion, email verification, social sign-in and account linking, username availability checks, TOTP URI reads, email codes, backup codes, dynamic and administrative OAuth client management, introspection, UserInfo, end-session and stored-consent management. The list is `DISABLED_PATHS` in `src/auth/constants.ts`.

## Native and CLI sign-in

Better Auth's OAuth provider issues tokens to two preconfigured public clients. Dynamic client registration is disabled.

| Client    | Redirect URI                                                     | Used by                                              |
| --------- | ---------------------------------------------------------------- | ---------------------------------------------------- |
| `pkg-ios` | `pkg-server://oauth/callback`, exactly                           | The pkg iOS app through `ASWebAuthenticationSession` |
| `pkg-cli` | `http://127.0.0.1/callback` with any port (RFC 8252 section 7.3) | `pkg server login`                                   |

Both use the authorization code flow with PKCE (S256 only) and `state`, request the scopes `server offline_access`, and pass `resource=<origin>/api` to the authorization and token requests. `GET /api/server` publishes the issuer, endpoints, client IDs and audience. Clients compare the issuer with the `iss` parameter of each authorization response (RFC 9207). The callback carries only the one-time code, never a session or token.

The person approves the requesting client on the website's consent page every time: consent is not remembered between authorizations. Sign-in on the way may use any of the three methods. A sign-in link opened in another browser continues the authorization when its redirect target is `/api/auth/oauth2/authorize` with the original query.

Access tokens are opaque and looked up on every request: a revoked or expired token, one issued to another client, one issued for another audience (another server's tokens included), and one whose member is no longer active are all refused. Refresh tokens rotate on every use; presenting a rotated refresh token again is refused. Logging out revokes the refresh token at `/api/auth/oauth2/revoke` and calls `DELETE /api/clients/{clientInstallationId}`.

## Catalog, publication and grants

An app is identified by its signing team and bundle identifier. Each version/build pair of an app maps to exactly one artifact. An artifact's IPA, identified by its SHA-256, changes only through re-provisioning ([Coverage and re-provisioning](#coverage-and-re-provisioning)), which replaces it with the same build signed for more devices. Versions and builds have one to three numeric components and compare numerically, version first, missing components counting as zero.

An upload is `staged` until it becomes `published`, or ends `expired` (24 hours by default) or `aborted`. Parts stream to private storage. Every part but the last has exactly the announced part size; resending identical bytes for a stored part succeeds, and different bytes are refused. One request at a time stores a part: a request first claims the part in the database, and only the claimant writes it to storage. While a claim is in progress, another request for that part gets 409 `upload.part-in-progress` with `Retry-After: 5` and should send the part again after that many seconds. A claimant that fails gives its claim up at once; one that stops without finishing loses it after 15 minutes, when the next request takes it over (if the stalled request then finishes anyway, the part is forgotten and must be sent again, because storage may hold either request's bytes). Nothing in an upload is visible to members. Deleting an upload, or its expiry, first marks it so it can no longer be published, then deletes its private bytes; when storage fails, later deletions and every maintenance run retry until it succeeds.

Publication (`POST /api/uploads/{uploadId}/publication`):

1. Requires every part, the exact size and the declared digest.
2. Inspects the IPA's real `Info.plist`, embedded provisioning profile and code signature, and those of each app extension in its `PlugIns` and `Extensions` folders, within bounds on ZIP entries and metadata size, without extracting anything. Unsigned, simulator, enterprise and App Store builds, expired profiles and unsafe paths are refused. These checks do not replace Apple's own signature and entitlement validation. The inspection also records whether the app registers its presence scheme ([Presence schemes](#presence-schemes)).
3. Refuses different bytes for a version/build already published (withdrawn artifacts included), and a version/build that is not newer than the app's newest.
4. Refuses a change of iCloud containers or environment, push environment, app groups, keychain access groups or associated domains from the current artifact unless `allowCompatibilityChanges` is set and the notes explain the change.
5. Selects the new artifact as current only if `expectedCurrentArtifactId` still names the current artifact. Otherwise it answers 409 and the upload stays staged; nothing is published until the publisher retries against the new state.
6. Writes the artifact, the current selection and one notification outbox entry per subscribed recipient in one atomic database write. A storage failure leaves no published record; a database failure leaves only a private object that cleanup removes.

Publishing again after success, or publishing identical bytes and metadata through another upload, returns the existing artifact with `outcome: "existing"`, changes nothing and queues nothing; it does not inspect the presence scheme of an artifact published before the server did. An idempotency key reused for different content is refused. Cleanup never deletes an artifact's IPA, and deletes one that re-provisioning replaced only after every download link issued for it has expired.

A member requests installation of one available artifact (`POST /api/artifacts/{artifactId}/installation-grants`). The grant is a 32-byte random capability in the path of an HTTPS manifest URL and an IPA URL, valid for 15 minutes, for repeated and ranged GET and HEAD requests. It authorizes nothing else: no catalog listing, no other artifact, no upload and no account action. It serves the IPA the artifact had when the grant was issued, so re-provisioning never switches the bytes of a download in progress. Every request rechecks the member's membership, their access to the app, the artifact's availability and the grant's expiry before answering, HEAD and conditional requests included. Withdrawing the artifact, disabling the member or taking away their access to the app denies later requests; a download already streaming or completed cannot be recalled. The manifest is built from stored metadata, never from the request, with every value XML-escaped. Responses are `Cache-Control: private, no-store` with a digest ETag, single byte ranges answer 206, a range past the end answers 416, and a valid multi-range request gets the whole file. A grant request is recorded as an installation request, which is not evidence of installation.

### Presence schemes

An app's presence scheme is `pkg-` followed by the lowercase hexadecimal SHA-256 of the exact UTF-8 bytes of its bundle identifier, which is neither normalized nor lowercased first. An app that registers it in `CFBundleURLTypes` lets a build of pkg that declares it in `LSApplicationQueriesSchemes` ask iOS whether an app handling it is installed. Any app can register any scheme, so an answer identifies neither a bundle nor a team: relying on one is an operator trust decision, like pkg's keychain access group. Apps of several teams with the same bundle identifier share a scheme.

- Publication records on the new artifact when it inspected the app's URL schemes (`Artifact.presenceSchemeInspectedAt`) and, when the app registers exactly its computed scheme, that scheme (`Artifact.presenceScheme`). Both set means the build has the scheme, only the time means it does not, and neither means it is unknown, as for every build published before the server inspected schemes.
- No migration reads or rewrites published IPAs. An existing artifact is inspected only by re-provisioning it, which keeps its version and build and, once it is inspected, its scheme ([Coverage and re-provisioning](#coverage-and-re-provisioning)). Publishing identical bytes again returns the existing artifact unchanged, uninspected included. Re-provisioning reaches only an app's current, available artifact, so a withdrawn or expired build that was never inspected stays unknown.
- `App.presenceScheme` is the current build's scheme when it has one, and null otherwise. `App.allReleasesHavePresenceScheme` is true only when every artifact the server holds for the app, withdrawn and expired ones included and whether or not one is current, was inspected and has the scheme. Only then may a build of pkg that declares the scheme take an unanswered query to mean the app is absent, since a copy of any build without the scheme could still be installed.
- `GET /api/publishing/presence-schemes` answers what building pkg needs, before there is a candidate build, and nothing else. `pkgScheme` is the scheme computed from `PKG_SERVER_PKG_BUNDLE_ID`, whether or not any published build of pkg has it. `schemes` holds `App.presenceScheme` of every app on the server that has one, in catalog order (by name, then ID), each scheme once at its first place; it includes pkg's own scheme only when pkg's current build has it. Publication preflight is unchanged.
- An administrator may read the list, and so may an automation credential that may publish the server's pkg app: one for any app, or one restricted to app IDs that include pkg's. A credential restricted to other apps, as every restricted credential is while the server has no pkg app, gets 403 `publication.app-not-in-scope`, and a member who is not an administrator 403 `auth.forbidden`. The list covers apps the caller could not otherwise see, because a build of pkg must query the apps of every member who installs it. It names no app, ID, version or build, and grants neither `GET /api/apps` nor any other catalog access.
- What pkg observes on a phone stays there. No operation accepts an installed app's presence, version or build as pkg observed it, or a phone's inventory of apps, and the server stores none. `CallerAppState` still reports only the caller's installation requests and launch reports.

## Native clients and the update protocol

A pkg installation identifies itself with a random `clientInstallationId`. With an access token issued to `pkg-ios` it can:

- Issue or rotate its shared update credential (`PUT /api/clients/{id}/update-credential`). The credential is bound to the member, that client installation and the server's configured pkg team (`PKG_SERVER_PKG_TEAM_ID`).
- Revoke a credential it found in the keychain from an earlier installation (`POST /api/update-credentials/revocation`); the answer never says whether it was valid.
- Subscribe to notifications (`PUT /api/clients/{id}/push-subscription`) with the APNs token, the environment from its own signed `aps-environment`, its bundle ID as topic, and the content key that opens the notifications' details. The server refuses (422 `push.unsupported`) a topic other than `PKG_SERVER_PKG_BUNDLE_ID` or any subscription when it has no APNs configuration; catalog access and installation still work.
- Revoke everything it holds (`DELETE /api/clients/{id}`).

The update credential works only on `/api/updates/v1`. A check names the calling app's team, bundle identifier, version, build and OS version; the bundle identifier is the app's claim, not an authenticated identity, which is why any app in pkg's keychain access group is an operator trust decision. A check never creates a grant and its answer contains no URL. A check for an app the credential's member may not access answers `unknown-app`. A grant is refused (409 `update.offer-stale`) unless the artifact is the current, available artifact of an app signed by the credential's team that the member may access. Update operations are rate limited per credential and answer 429 or 503 with `Retry-After` in seconds. The server keeps the latest launch report per member and installation, with first and last seen times, and deletes reports unseen for 180 days.

## Notifications

A publication that creates a new artifact queues one outbox entry per push subscription of an active member who may access the app, in the same write as the artifact. A drain cancels an entry whose member was disabled, unsubscribed or lost access to the app since. Delivery is at least once: a drain leases entries, so concurrent drains and restarts never send an entry twice at the same time, and a deduplication key keeps a retried publication from queuing again. Transient APNs failures retry with bounded backoff; a token APNs reports invalid removes its subscription; permanent failures and exhausted retries are listed for administrators (`GET /api/notifications/failures`). An accepted delivery is not evidence that the phone showed the notification.

The payload carries a generic alert, opaque references and, for a subscription with a content key, the sealed details of the build. It never carries a grant, token or URL:

```json
{
    "aps": {
        "alert": { "title": "New build", "body": "A new build is available. Open pkg to see it." },
        "sound": "default",
        "mutable-content": 1
    },
    "pkg": {
        "origin": "https://server.example.com",
        "app": "<App.id>",
        "artifact": "<Artifact.id>",
        "sealed": "<base64>"
    }
}
```

- **Content key.** pkg sends `contentKey`, 32 random bytes in base64, with each subscription, and keeps the same key until notifications are turned off or the connection ends. The server stores it with the subscription; a subscription without one gets the generic alert only, with neither `mutable-content` nor `sealed`.
- **Sealed details.** `sealed` is the base64 of a 12-byte nonce, the ciphertext and the 16-byte tag of AES-256-GCM under the subscription's content key, with a fresh random nonce for every delivery. The additional authenticated data is the UTF-8 of `origin`, `app` and `artifact` joined by line feeds, so details cannot be moved to another notification. The plaintext is UTF-8 JSON `{"name", "version", "build", "notes"}`: the app's name, the artifact's version and build, and the first nonblank line of its release notes, at most 180 characters, omitted when there are none.
- **Showing it.** pkg's notification service extension opens `sealed` with the key it keeps for `origin` and shows the details. Apple's push service sees only ciphertext. Without that key, or when the details do not open, the generic alert stays.

pkg ignores a notification whose `origin` is not its active connection's canonical origin. Opening one fetches current availability, so a revoked account, lost access to the app, a withdrawn build or an expired profile cannot be reached through an old notification.

## Devices

A device is enrolled to at most one member at a time, by its UDID. Enrolling it captures its identifier; its registration with Apple and whether a build's provisioning profile lists it are separate facts, reported separately (`Device.registration`, `Device.pkgStatus`, `Device.missingApps`).

- A member starts an enrollment (`POST /api/me/device-enrollments`): a record bound to the member, with a challenge derived from the enrollment and `PKG_SERVER_AUTH_SECRET` that the server keeps only as a hash, which expires after 15 minutes and completes once. Its profile (`GET /api/me/device-enrollments/{enrollmentId}/profile`) is a Profile Service configuration profile whose `URL` is `<origin>/api/device-enrollments/responses` and whose `Challenge` is the challenge, asking for `UDID`, `PRODUCT`, `VERSION` and `DEVICE_NAME`. It is unsigned, unless the operator sets `PKG_SERVER_PROFILE_SIGNING_CERTIFICATE` and `PKG_SERVER_PROFILE_SIGNING_KEY`; then it is CMS signed data with that certificate, and iOS shows it as verified.
- After the member installs the profile in Settings, iOS posts the device's answer, CMS signed data around a property list, to `POST /api/device-enrollments/responses`, without the member's session. The server finds the enrollment by the hash of the challenge and answers `301` to the page the enrollment named (`/` or `/settings/devices`) with `?enrollment=` and the outcome. iOS then leaves no profile installed and opens that page in Safari. The outcomes are `received`, and the refusals `unknown` (no enrollment has this challenge), `expired`, `used`, `taken` (the UDID is enrolled to another active member; a device never moves to another member silently), `limit-reached` and `unsupported` (not an iPhone, iPad or iPod touch). A body that is not signed data around a property list with a UDID and a challenge is 400 `enrollment.malformed`. The server checks the answer's structure, not the device's certificate: the challenge, which only the member's own profile carries, binds the answer to the member, so a member could enroll an identifier that is no real device, up to their limit.
- Enrolling a device already enrolled to the same member updates its reported name, model and OS build and keeps its label. A device its member removed, or whose member was removed, can be enrolled again by anyone.
- A member has at most `PKG_SERVER_DEVICE_LIMIT` devices (5 by default): creating an enrollment, or a response, beyond it is refused with `device.limit-reached`. An administrator can record a device for an active member (`POST /api/devices`) without that limit.
- A member renames a device (`PATCH /api/me/devices/{deviceId}`) or removes it (`DELETE /api/me/devices/{deviceId}`). Removing it leaves it registered and enabled in the operator's Apple developer account, because Apple never returns a device slot and the operator may still use the device from Xcode; it only keeps the device out of the provisioning profiles the server generates from then on. Builds that already cover it keep installing on it until their profiles expire.
- `deviceEnrollmentSkipped` on `/api/me` records that the member said their iPhone is already registered with the operator's Apple developer account; the website then offers pkg without asking them to enroll.

`Device.pkgStatus` compares the device with the current build of pkg, the app whose team and bundle identifier are `PKG_SERVER_PKG_TEAM_ID` and `PKG_SERVER_PKG_BUNDLE_ID`. It is `ready` when that build's embedded profiles list the device, whatever the server knows about its registration, since only a registered device can be in a profile. Otherwise it follows the registration: `registering` while `pending`, `processing` while Apple processes it, `action-needed` when `manual` or `failed`, and `waiting-for-build` once `enabled`.

## Registration with Apple

With `PKG_SERVER_APP_STORE_CONNECT_ISSUER_ID`, `PKG_SERVER_APP_STORE_CONNECT_KEY_ID` and `PKG_SERVER_APP_STORE_CONNECT_PRIVATE_KEY` set to an App Store Connect API key of the team `PKG_SERVER_PKG_TEAM_ID` that may manage devices and profiles, the server registers devices and generates provisioning profiles itself. That key cannot sign code. Without it, devices the server has not registered stay `manual`: nothing is registered, no `device.enabled` or `reprovision.needed` event happens, and `GET /api/provisioning/pending` lists nothing. The operator registers devices and publishes new builds as before.

A registration run, every minute on both runtimes, leases the devices that are due, so concurrent runs never handle one device twice:

- `pending`: the server looks the UDID up on the team. A device already registered is adopted with Apple's status, and enabled again if Apple shows it disabled, without using another slot. Otherwise the server registers it for the `IOS` platform, named with the member's name and the device's label, cut to Apple's 50 characters.
- `processing`: Apple holds new devices beyond a platform's first 10 for 24 to 72 hours on new and renewed memberships. The server checks the device again every 30 minutes until Apple enables it.
- Network errors, timeouts, 429 and 5xx answers keep the device `pending` or `processing` and retry with backoff from 30 seconds up to an hour; `registration.detail` shows the last error. Any other refusal, such as the yearly device limit or a key that is invalid or lacks access, makes the device `failed` with Apple's explanation. An administrator retries it (`POST /api/devices/{deviceId}/registration-retry`) once the cause is fixed.

When a device becomes `enabled`, the server queues a `device.enabled` webhook event and finds the apps its member may download whose current, available build does not cover it. If there are any, it emails every active administrator once, naming the member, the device and the apps, and queues a `reprovision.needed` event. A device enrolled or recorded with a UDID the team already has enabled, such as one enrolled again after its removal, becomes `enabled` at once, with the same consequences. A registration whose UDID no enrolled device holds any more waits, keeping its state, until the UDID is enrolled again.

## Coverage and re-provisioning

A build covers a device when the embedded provisioning profiles of the app and of every app extension in it list the device's UDID. The server reads them from the IPA at publication and re-provisioning; for a build published before the server read extensions, the app's own profile decides. Every active member may download every app, so every current build should cover every enabled device. Only apps signed by `PKG_SERVER_PKG_TEAM_ID`, whose devices the App Store Connect key manages, count as missing a device, in `Device.missingApps` as in the pending list.

`GET /api/provisioning/pending` lists each app signed by `PKG_SERVER_PKG_TEAM_ID` whose current, available build misses an enabled device of a member who may download it, with those devices; `GET /api/apps/{appId}/provisioning` reads one app, missing devices or not. An automation credential restricted to some apps sees only those.

`POST /api/artifacts/{artifactId}/provisioning-profiles`, for the app's current, available artifact only, has App Store Connect generate one profile for each bundle identifier requested: the app's own, and those of the app extensions in that build. For a build published before the server read extensions, any identifier that is the app's followed by a period and more is accepted in their place. Each must be registered on the team as an explicit App ID.

- The profile type follows the build's signing mode: development builds get development profiles and ad hoc builds ad hoc profiles. Its certificates are those the build's current profile allows that the team still has; when none is left, the request fails with `provisioning.certificate-unavailable`.
- Every profile lists the same devices: each enabled device of a member who may download the app, and each device the current build covers that Apple lists as enabled and that no member removed. Devices the operator registered and used from Xcode without enrolling them here therefore stay.
- Each is named `pkg-managed`, the signing mode and the bundle identifier, such as `pkg-managed development com.example.boxie`. The server first deletes the team's profiles with exactly that name; it never changes Xcode-managed or other profiles.
- Failures: 409 `provisioning.unconfigured` without App Store Connect credentials, 409 `provisioning.team-mismatch` for an app of another team, 422 `provisioning.bundle-id-invalid`, `provisioning.bundle-id-unregistered` and `provisioning.apple-refused` with Apple's explanation, and 503 `provisioning.apple-unavailable` for a transient failure.

Re-provisioning (`POST /api/uploads/{uploadId}/reprovisioning`) replaces the IPA of the app's current artifact with an upload of the same build signed again on the operator's Mac. After publication's checks of the parts, the digest and the IPA's structure, it refuses:

- 422 `reprovision.mismatch`: a different team, bundle identifier, version, build or signing mode, a different set of app extensions, or, once the artifact was inspected for its presence scheme, a change in whether the app registers it;
- 422 `reprovision.compatibility-change`: any change of the compatibility entitlements publication compares, in the app or in any of its app extensions (an extension of a build published before the server read extensions' entitlements is not compared);
- 422 `reprovision.devices-inconsistent`: profiles of the app and its extensions that do not list the same devices;
- 409 `artifact.not-current`: an artifact that is no longer the app's current one, or was withdrawn.

Then, in one atomic write, it points the artifact at the new IPA, its SHA-256, size, provisioned devices, extensions, profile expiry and presence-scheme inspection, marks the upload as used, and records an audit receipt. An artifact published before the server inspected presence schemes gains its `presenceScheme` and `presenceSchemeInspectedAt` here; one already inspected keeps its scheme. Download links issued earlier keep serving the replaced IPA until they expire; maintenance deletes it after that. No new-build notification is queued, since the app's code and version did not change. Repeating the request returns `outcome: "existing"`.

When a publication or a re-provisioning makes pkg's current build cover a member's enrolled device for the first time, the server emails that member once that pkg is ready to install on it. A device the replaced build already covered, while it was available, was ready already and gets no email.

## Webhooks

Administrators add up to 20 endpoints (`POST /api/webhooks`), each an `https:` URL, or an `http:` URL on `localhost`, `127.0.0.1` or `[::1]` for local development, with the events it receives: `device.enrolled`, `device.enabled` and `reprovision.needed`. The response holds the endpoint's signing secret, `pkgw_` and 43 characters, only once. Rotating it (`POST /api/webhooks/{webhookId}/secret`) replaces it for every later attempt, retries of queued deliveries included.

Each event becomes one delivery for each enabled endpoint that receives it, in the same write as the event. A delivery run, every minute on both runtimes, leases due deliveries and posts each with a 10-second timeout. A 2xx answer delivers it. A network error, a timeout, 408, 429 or a 5xx answer retries with backoff from 30 seconds up to an hour, at most 10 attempts; any other answer, or a failed last attempt, makes the delivery `failed`, listed for administrators (`GET /api/webhooks/failures`). Delivery is at least once, so a receiver deduplicates by `Pkg-Webhook-Id`. Disabling or deleting an endpoint cancels its queued deliveries.

A delivery is a `POST` with `Content-Type: application/json`, a `WebhookEvent` body, and these headers:

| Header                  | Value                                                                                                                                  |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `Pkg-Webhook-Id`        | The delivery's ID, the same on every attempt                                                                                           |
| `Pkg-Webhook-Event`     | The event type                                                                                                                         |
| `Pkg-Webhook-Timestamp` | Unix seconds when this attempt was signed                                                                                              |
| `Pkg-Webhook-Signature` | `sha256=` and the lowercase hexadecimal HMAC-SHA256, keyed with the UTF-8 of the whole secret, of the timestamp, a period and the body |

A receiver compares the signature in constant time and rejects a timestamp more than 5 minutes from its own clock, so a captured delivery cannot be replayed later. `POST /api/webhooks/{webhookId}/test` sends one `webhook.test` delivery at once, never retried, and reports the answer.

## Deployment invariants

- `PKG_SERVER_ORIGIN` decides the public origin, the passkey relying party ID, the OAuth issuer and audience, every link the server sends, and the only trusted origin. Nothing is derived from `Host`, `X-Forwarded-*` or `Origin` headers. Moving a server to another domain requires every member to enroll passkeys again and every client to reconnect.
- The client address used for rate limits comes from one header the harness sets and the client cannot: `cf-connecting-ip` on Workers; on Node, a header the server writes after discarding any client-supplied copy and trusting forwarded addresses only from `PKG_SERVER_TRUSTED_PROXIES`.
- Download capabilities, invitation links and sign-in links never appear in application logs, analytics, error reports or problem responses. Email delivery failures are logged with the provider's reason only. Invitation URLs carry the token in the fragment (`/join#token=…`), which browsers do not send to servers. Infrastructure logs (Cloudflare Logpush, reverse proxy access logs) must drop or redact the path of `/dl/` requests and the query of `/api/auth/magic-link/verify` and `/api/auth/reset-password/`; `/dl` responses must never enter a shared cache.
- Residual risk: anyone holding an unexpired download URL can download that artifact until the grant expires, the member is disabled or loses access to the app, and anyone holding an unexpired sign-in or invitation link can sign in as its address. Nothing can recall an IPA already downloaded or remove an installed app.
- Better Auth's rate limits, verification values and sessions live in the database on both runtimes; nothing depends on isolate memory or eventually consistent storage.
- Email goes out from the sender in `PKG_SERVER_EMAIL_FROM` (`Name <address>` or a bare address). On Workers it is sent through Cloudflare Email Service's `send_email` binding `EMAIL` (`cloudflareEmailSender`), which may send only from that address, on a domain onboarded to Email Service in the same account; there is no email credential. On Docker it is sent through Resend's HTTP API with `PKG_SERVER_RESEND_API_KEY` (`resendEmailSender`). Either adapter rejects a message the provider did not accept with an `EmailDeliveryError` whose text names the provider and its error code or status only, never the message or its link.
- The server never holds a private key that can sign code. The only Apple keys it may hold are the APNs key and the App Store Connect API key, which registers devices and generates provisioning profiles; every build is signed and re-signed on the operator's Mac. The optional profile-signing certificate and key sign enrollment profiles only; use a certificate that cannot sign code, such as the server's TLS certificate.
- App Store Connect is reached with a token the server signs with its key for each run, valid for at most 20 minutes; the key, the token, enrollment challenges and webhook secrets never appear in logs, problem responses or webhook deliveries.

## Operator recovery

When every administrator has lost access, the operator runs the recovery tool with deployment or database credentials. There is no HTTP route for it.

```sh
mise run server:recover -- [--email <address>] [--dry-run]                   # Workers production
mise run server:recover:preview -- [--email <address>] [--dry-run]           # Workers preview
docker compose exec server pkg-server-recover [--email <address>] [--dry-run]  # Node
```

On Workers, `tools/recover-account.ts --environment production|preview` runs the command in a local workerd bound to the deployment's remote D1 database and R2 bucket. It names them as the deploy does (`PKG_SERVER_WORKER_NAME`, default `pkg-server`, with `-preview` appended for the preview), finds the database's id through `wrangler d1 list`, and stops if the account has no such database. It needs Cloudflare credentials for that database and the deployment's `PKG_SERVER_*` configuration, which Varlock supplies.

`--email` defaults to `PKG_SERVER_ADMIN_EMAIL` and must name an active account. The tool deletes the account's passkeys, password and TOTP authenticator, revokes its sessions, OAuth tokens, update credentials and grants, and emails a sign-in link to the account's own address, which the operator configured. It prints a JSON audit receipt and records it in the database. `--dry-run` reports what it would revoke and changes and sends nothing.

## Migrations

Migrations live in `drizzle/`, one directory each, and only run forward: on Workers, `mise run server:deploy` and the deploy workflow apply them to D1 before the Worker deploys; on Docker, the server applies them at startup, before it accepts requests. A migration that drops or renames a table or column is destructive, and so is the table rebuild Drizzle writes for SQLite column changes. The deploy workflow refuses a push that adds one, and the operator deploys it by hand:

1. Record a restore point. On Workers, `pnpm --dir apps/web exec wrangler d1 time-travel info <database>` prints the database's current bookmark, and `wrangler d1 export <database> --remote --output <file>` keeps a copy; the database is named like the Worker, `pkg-server` unless `PKG_SERVER_WORKER_NAME` says otherwise. On Docker, stop the server and copy the `server-data` volume.
2. Deploy the merged commit with `mise run server:deploy`, or start the new image.
3. If the migration lost or damaged data, restore the restore point (`wrangler d1 time-travel restore <database> --bookmark <bookmark>`, or the volume copy) and deploy the previous commit or image. Everything written after the restore point is lost.

## Using the package

```ts
import { createServerApp, authRevocation, cloudflareEmailSender } from "@gotpkg/server-api";
import { workersServerContext } from "@gotpkg/server-api/workers";

const app = createServerApp(context, { clientAddressHeader: "cf-connecting-ip" });
// app.fetch(request) serves /api/* and /dl/*.
```

`@gotpkg/server-api/contract` exports `contractSuite(name, factory)`, the runtime-neutral Vitest suite that each harness runs against its own adapters. `src/contract/workers.test.ts` runs it in workerd against D1 and R2.

| Task                                      | Does                                                                                  |
| ----------------------------------------- | ------------------------------------------------------------------------------------- |
| `mise run server:generate`                | Routes from `openapi.json`, then `openapi.canonical.json`, then the TypeScript client |
| `mise run server:generate:check`          | Fails when a generated file, the canonical document or the migrations are stale       |
| `mise run server:auth:schema`             | Regenerates Better Auth's Drizzle schema into server-core                             |
| `mise run server:db:generate <name>`      | Writes the next migration to `drizzle/`                                               |
| `mise run server:test:api`                | The contract suite in workerd, and the tools on Node                                  |
| `mise run server:openapi:breaking [base]` | Fails when the canonical document would break an existing client                      |
