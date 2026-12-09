---
id: proposal.0010
title: Member Groups and Per-App Download Permissions
authors: [Mark Malstrom]
status: draft
pull-request: https://github.com/gotpkg/pkg/pull/21
issues: []
supersedes: []
---

# Member Groups and Per-App Download Permissions

## Summary

Add member groups and per-app download permissions to `pkg server`. Administrators organize allow-listed addresses into custom groups alongside a built-in `All members` group and assign groups per app, enforced across catalog browsing, downloads, push notifications, and in-app updates via the website and CLI.

## Motivation

Today, every active member on a `pkg server`'s allow list can see, download, receive push notifications for, and pull in-app updates for every app published to that server (`proposals/0008-personal-app-store.md`). An operator who shares one app with family, another with close friends, and a third with a few beta testers cannot isolate those audiences on one server without running separate servers or exposing unrelated apps to everyone.

## Domain grounding

### Established context

- **Discretionary group-based access control (RBAC/group allow-listing):** In private distribution systems where a small operator shares multiple apps with overlapping circles of people (such as family, friends, or testers), modeling access as a many-to-many mapping between **allow-listed identities → groups** and **apps → permitted groups** with union (OR) evaluation is standard practice: a member can belong to multiple groups, and access is granted if any group assigned to the app contains them.
- **Fail-closed authorization and existence hiding:** Returning `404 Not Found` rather than `403 Forbidden` for unauthorized lookups of private catalog resources prevents unprivileged members from probing whether restricted apps or builds exist. Re-validating authorization at capability redemption time (`/dl/<token>/...`) ensures revoking a member's group access immediately invalidates outstanding short-lived download links, matching `pkg server`'s existing revocation behavior when a member is disabled (`packages/server-core/src/downloads/downloads.ts`).
- **Repository evidence:**
  - `allow_list` (`packages/server-core/src/db/membership.ts`) is keyed by trimmed, lowercased `email` and holds `invited`, `active`, and `disabled` entries; `member_id` is `NULL` while `state = 'invited'`. Keying custom group membership to `allow_list.email` allows administrators to place an invited person into groups before they accept their invitation.
  - `pkg` itself is identified by `config.public.pkgTeamId` and `config.public.pkgBundleId` (`apps/web/src/pages/index.astro`), and every member needs `pkg` to install any other app on the server.
  - Every member-facing app surface already flows through `packages/server-core`: `catalog/apps.ts` (`listApps`, `getApp`, `listReleases`, `getArtifact`, `readAppArtwork`), `downloads/grants.ts` & `downloads/downloads.ts`, `notifications/enqueue.ts`, `updates/check.ts`, and `installations/installations.ts` (`listMyInstallations`).

### Relevant constraints and principles

- **One simple group model, no separate "audience mode" layer:** `All members` is a built-in, undeletable, unrenamable group whose membership is dynamically every address on `allow_list`. Every app has a set of assigned groups and defaults to `[All members]` unless otherwise specified. To restrict an app, an administrator removes `All members` and selects one or more custom groups; an app with zero assigned groups is accessible to administrators only.
- **Derived built-in membership:** `All members` never stores duplicated rows in the join table; its membership is derived directly from `allow_list` so it can never drift when addresses are added, accepted, or removed.
- **Administrators always see everything:** Administrators manage the entire server and can always list, view, download, and publish every app regardless of group membership.
- **`pkg` remains reachable by every allow-listed member:** Because members install all other apps through `pkg`, `All members` cannot be removed from the server's configured `pkg` app (`pkgTeamId` + `pkgBundleId`).
- **The server decides who may download; Apple decides who may install ([`VISION.md`](../VISION.md)):** Group permissions govern visibility, download grants, push notifications, and in-app updates on the server. Removing a member from a group stops future downloads, notifications, and updates immediately; apps already installed on their iPhone continue running until their provisioning profile expires.
- **Additive API compatibility:** Existing `pkg` iOS app clients and `PkgAppUpdates` SDK clients must continue working without breaking OpenAPI changes (`mise run server:openapi:breaking`).

### Quality bar

- Every surface that exposes an app's existence, metadata, artwork, builds, download capability, push notification, or update status consults one centralized authorization rule in `packages/server-core` so no surface can leak a restricted app.
- Existing servers upgrade seamlessly: after migration, every existing app is assigned to `All members`, so nothing changes until an administrator restricts an app.
- Removing a member from a group or removing a group from an app immediately blocks in-flight/unexpired download links, hides the app from the catalog, stops future push notifications, and causes the in-app update SDK to see `unknown-app` rather than offering new builds.
- Deleting a custom group fails closed: any app that was assigned _only_ to that group ends up with zero groups (administrators only), never silently falling back to `All members`.

### Remaining uncertainty

None. All authorization boundaries, built-in group semantics, and compatibility rules are established within `pkg server`'s existing domain.

## Existing baseline

- [`packages/server-core/src/membership/authorization.ts`](../packages/server-core/src/membership/authorization.ts) currently checks only `requireAdministrator(actor)`. Preserve this role model and add centralized app-access authorization (`canAccessApp`, `accessibleAppIds` / SQL predicate) alongside it.
- [`packages/server-core/src/catalog/apps.ts`](../packages/server-core/src/catalog/apps.ts), [`downloads/grants.ts`](../packages/server-core/src/downloads/grants.ts), [`downloads/downloads.ts`](../packages/server-core/src/downloads/downloads.ts), [`notifications/enqueue.ts`](../packages/server-core/src/notifications/enqueue.ts), [`updates/check.ts`](../packages/server-core/src/updates/check.ts), and [`installations/installations.ts`](../packages/server-core/src/installations/installations.ts) currently assume every active member can access every app. Update each to enforce the centralized rule without altering response shapes for existing callers.
- [`apps/web/src/pages/settings/members.astro`](../apps/web/src/pages/settings/members.astro) and [`apps/web/src/pages/settings/apps/[appId].astro`](../apps/web/src/pages/settings/apps/%5BappId%5D.astro) provide administrator management of members and apps. Preserve their server-rendered Astro/Redact structure and extend Settings with group management and per-app group assignment.
- [`crates/pkg/src/commands/server_members.rs`](../crates/pkg/src/commands/server_members.rs) and [`crates/pkg/src/commands/server_publish.rs`](../crates/pkg/src/commands/server_publish.rs) establish the `pkg server` CLI conventions (`--output json`, `--dry-run`, registry-driven help and schemas).

## Proposed solution

Model per-app download permissions through a single `groups` abstraction with a built-in `All members` group:

```text
Admin creates group "Beta Testers" and adds sam@example.com (even while still invited)
Admin edits app "Boxie" → removes "All members", selects "Beta Testers"
  → Sam (in "Beta Testers") sees Boxie in pkg, receives new-build pushes, and installs/updates it
  → Alex (not in "Beta Testers", not admin) never sees Boxie, gets 404 on direct IDs, receives no pushes
  → Admin removes Sam from "Beta Testers" → Sam's catalog, active /dl/ links, and in-app update checks stop immediately
```

## Detailed design

### Data model and migrations

- [`packages/server-core/src/db/`](../packages/server-core/src/db/) and [`services/api/drizzle/`](../services/api/drizzle/): add an additive migration introducing:
  - `groups`:
    - `id` (PK: well-known constant `grp_all_members` for the built-in group; `grp_...` random ID for custom groups).
    - `name` (trimmed non-empty text, max 80 characters).
    - `name_key` (unique trimmed lowercased name for case-insensitive uniqueness).
    - `description` (nullable text, max 500 characters).
    - `is_built_in` (integer boolean, `1` only for `grp_all_members`, `0` for custom groups).
    - `created_at`, `updated_at`.
  - `group_members`:
    - `group_id` (FK → `groups.id` `ON DELETE CASCADE`), `email` (FK → `allow_list.email` `ON DELETE CASCADE`), `added_at`.
    - Composite primary key `(group_id, email)`, index on `email`.
    - Check constraint preventing rows with `group_id = 'grp_all_members'`.
  - `app_groups`:
    - `app_id` (FK → `apps.id` `ON DELETE CASCADE`), `group_id` (FK → `groups.id` `ON DELETE CASCADE`), `assigned_at`.
    - Composite primary key `(app_id, group_id)`, index on `group_id`.
  - **Migration seed & backfill:**
    - Insert the built-in group (`id = 'grp_all_members'`, `name = 'All members'`, `name_key = 'all members'`, `is_built_in = 1`).
    - Backfill one `(app.id, 'grp_all_members')` row in `app_groups` for every existing row in `apps` (`ON CONFLICT DO NOTHING`) so existing deployments preserve full access on upgrade.

### Core group and permission rules

- [`packages/server-core/src/membership/authorization.ts`](../packages/server-core/src/membership/authorization.ts) and new `packages/server-core/src/groups/` module:
  - **Group lifecycle (administrators only, each mutation writes an `audit_receipt`):**
    - List groups (`listGroups`): returns `All members` first (with derived count of non-disabled `allow_list` entries), followed by custom groups ordered by name (with member counts and assigned app counts).
    - Create group (`createGroup`): validates non-empty trimmed name (≤ 80 chars), enforces case-insensitive uniqueness (`group.name-taken`), creates custom group with `is_built_in = false`.
    - Update group (`updateGroup`): renames or updates description; refuses modifying the built-in group (`group.built-in`).
    - Delete group (`deleteGroup`): deletes custom group and cascades its `group_members` and `app_groups` rows; refuses deleting the built-in group (`group.built-in`). Apps that lose their last assigned group remain at zero groups (administrators only) rather than falling back to `All members`.
    - Manage group membership (`addGroupMembers`, `removeGroupMembers`, `setMemberGroups`):
      - Accepts normalized email addresses that exist on `allow_list` in `invited` or `active` state (refuses unknown or `disabled` addresses with `member.not-found` / `member.disabled`).
      - Refuses mutating membership of `grp_all_members` (`group.built-in`).
      - Removing an address from `allow_list` (`packages/server-core/src/membership/removal.ts`) deletes its rows from `group_members` atomically alongside revoking sessions, grants, update credentials, and push subscriptions.
  - **App group assignment (`setAppGroups`, `listAppGroups`):**
    - Administrators set the exact set of `groupIds` assigned to an app (replacing existing rows in `app_groups` atomically and recording an `audit_receipt`).
    - Validates every `groupId` exists (`group.not-found`).
    - For the server's configured `pkg` app (`app.teamId === config.public.pkgTeamId && app.bundleId === config.public.pkgBundleId`), refuses any assignment that omits `grp_all_members` (`app.pkg-all-members-required`).
    - When a **brand-new app** is created during first publication (`packages/server-core/src/publication/publish.ts`), assigns `[grp_all_members]` by default unless the publish request explicitly specifies initial `groupIds` (validating the same `pkg` invariant and group existence during preflight/publish). Publishing subsequent builds of an existing app preserves its existing `app_groups` assignment unless explicitly changed.
  - **Centralized authorization rule (`canAccessApp` / SQL filter):**
    - Given an active member (`memberId`, `email`, `role`) and an `appId`:
      - If `role === "administrator"`, return `true`.
      - Otherwise, return `true` iff `app_groups` for `appId` contains `grp_all_members` OR contains a `group_id` present in `group_members` for `email`.

### Enforcement across all server surfaces

- [`packages/server-core/src/catalog/apps.ts`](../packages/server-core/src/catalog/apps.ts):
  - `listApps`: restricts the SQL query to apps permitted for `viewer` (preserving cursor pagination `(name, id)` without empty gaps or leaking total counts of hidden apps).
  - `getApp`, `listReleases`, `getArtifact`, `readAppArtwork`: verify `canAccessApp(viewer, appId)` and throw `app.not-found` / `artifact.not-found` (`404`) when unauthorized — never revealing that a restricted app exists.
  - Additive response metadata: on `App`, administrators receive `groupIds` (or `groups`: `{ id, name, isBuiltIn }[]`); non-admin members receive `null` (matching `provisionedDevices`'s admin-only visibility convention in `catalog/artifacts.ts`).
- [`packages/server-core/src/downloads/grants.ts`](../packages/server-core/src/downloads/grants.ts) and [`downloads/downloads.ts`](../packages/server-core/src/downloads/downloads.ts):
  - `createInstallationGrant`: verifies `canAccessApp(member, artifact.appId)`; throws `artifact.not-found` (`404`) if unauthorized.
  - `serveDownload` (`authorizeDownload`): re-checks `canAccessApp` on **every** `GET`/`HEAD` request for `/dl/<token>/manifest.plist` and `/dl/<token>/app.ipa` using the grant's member (`allow_list.email`, `allow_list.role`, `allow_list.state`). If the member lost group access after the grant was minted, throws `download.revoked` (immediately stopping downloads).
- [`packages/server-core/src/notifications/enqueue.ts`](../packages/server-core/src/notifications/enqueue.ts):
  - `enqueuePublication`: joins `push_subscriptions` and active `allow_list` rows with the `canAccessApp` condition (`allow_list.role = 'administrator'` OR an `app_groups` row matching `grp_all_members` OR a matching `group_members` row for `allow_list.email`), so push notifications are queued **only** for members permitted to download that app.
- [`packages/server-core/src/updates/check.ts`](../packages/server-core/src/updates/check.ts):
  - `checkForUpdate`: loads the calling member's `allow_list` row and verifies `canAccessApp`; if unauthorized, returns `{ outcome: "unknown-app", runningBuildWithdrawn: false, release: null, reason: null }` (matching the existing contract for unknown apps).
  - `createUpdateGrant`: verifies `canAccessApp`; if unauthorized, refuses with `update.offer-stale` (consistent with unavailable offers, never issuing a download capability).
- [`packages/server-core/src/installations/installations.ts`](../packages/server-core/src/installations/installations.ts):
  - `listMyInstallations`: checks `canAccessApp` for each joined app; if the member no longer has access to an app they previously ran, hides catalog linkage (`appId: null`, `appName: null`) and sets `updateAvailable: false` while still letting the member see and delete their own historical launch report.
- **Automation credentials (`packages/server-core/src/publishing/`):**
  - Existing publishing automation credentials retain their `app_ids` scoping for publishing builds; managing groups and app permissions requires an administrator account (not a publishing automation token).

### OpenAPI and HTTP routes

- [`services/api/openapi.json`](../services/api/openapi.json) and [`services/api/src/`](../services/api/src/):
  - Add strictly additive administrator endpoints:
    - `GET /api/groups` (list groups with member and app counts).
    - `POST /api/groups` (create custom group).
    - `GET /api/groups/{groupId}` (group details, member emails, assigned app IDs).
    - `PATCH /api/groups/{groupId}` (rename / update description).
    - `DELETE /api/groups/{groupId}` (delete custom group).
    - `PUT /api/groups/{groupId}/members/{email}` and `DELETE /api/groups/{groupId}/members/{email}` (add/remove allow-listed member in a custom group).
    - `PUT /api/apps/{appId}/groups` (replace an app's assigned `groupIds`).
  - Extend `PUT /api/members/{email}` (optional `groupIds` when adding an address) and `POST /api/uploads/{uploadId}/publish` (optional `groupIds` applied only when creating a new app on first publication) as strictly optional additive fields.
  - Extend member presentation (`GET /api/members`) with each member's custom `groups` list for administrators.
  - Regenerate routes, canonical OpenAPI document, TypeScript/web/Rust/Swift clients (`mise run server:generate`).

### Website user experience

- [`apps/web/src/pages/settings/`](../apps/web/src/pages/settings/):
  - **Groups settings page (administrators only):** administrators can see all groups (including `All members` clearly marked as built-in), create a custom group, rename or edit its description, delete a custom group (with confirmation naming how many apps will lose that group and warning if any app will become administrator-only), add or remove allow-listed addresses (invited or active), and see which apps are assigned to each group.
  - **Members settings page (`apps/web/src/pages/settings/members.astro`):** shows each member's custom groups, allows selecting initial custom groups when inviting a new address, and lets administrators adjust a member's custom groups from their entry.
  - **App settings page (`apps/web/src/pages/settings/apps/[appId].astro`):** administrators can view and change which groups may download the app, see the effective audience (all members, specific groups, or administrators only when none are selected), and are told clearly that `All members` is always required for `pkg` itself.

### CLI commands

- [`crates/pkg/src/commands/`](../crates/pkg/src/commands/) and [`crates/pkg-core/src/`](../crates/pkg-core/src/): register every command and option in the command registry, regenerate `crates/pkg/docs/cli.md`, and provide both human text output and `--output json` plus `--dry-run` on modifying commands:
  - `pkg server groups`: list groups (ID, name, built-in marker, member count, app count).
  - `pkg server groups create <name> [--description <text>]`: create a custom group.
  - `pkg server groups rename <group> <new-name> [--description <text>]`: rename or update a custom group (accepts group ID or exact case-insensitive name).
  - `pkg server groups delete <group>`: delete a custom group.
  - `pkg server groups members <group>`: list members in a group.
  - `pkg server groups members add <group> <email>...` and `pkg server groups members remove <group> <email>...`: add/remove allow-listed addresses in a custom group.
  - `pkg server apps access <app> [--group <group>...] [--clear]`: view or replace which groups may download an app (`<app>` accepts app ID or bundle ID; `--clear` sets administrator-only access, refused for `pkg`).
  - Optional additive flags on existing commands:
    - `pkg server members add <email> [--group <group>...]`: place the invited address into custom group(s) immediately.
    - `pkg server publish [--group <group>...]`: when publishing a brand-new app for the first time, assign the specified group(s) instead of defaulting to `All members` (with clear error or warning if passed on an already-existing app unless using `pkg server apps access`).

### Cross-proposal integration with Proposal 0009

- Proposal 0010 is independently implementable on `main` without Proposal 0009.
- When both Proposal 0009 and Proposal 0010 are merged, Proposal 0009's `eligibleAppsForMemberDevice` helper delegates to Proposal 0010's `canAccessApp` check so enrolling a member who only has access to `pkg` and one beta app never queues unnecessary re-signing for apps they cannot download.

### Documentation and guides

- [`guides/pkg-server.md`](../guides/pkg-server.md) and [`guides/publishing-ios-apps.md`](../guides/publishing-ios-apps.md): document the built-in `All members` group, creating custom groups, assigning apps, administrator-only apps, how revocation affects existing download links and in-app updates, and the `pkg server groups` / `pkg server apps access` CLI commands.
- [`VISION.md`](../VISION.md): update during Phase 5 acceptance to note that per-app group permissions control which members see, download, and receive updates for each app.

## Compatibility

- Fully backwards compatible on upgrade: the migration seeds `All members` and assigns every existing app to it, preserving identical behavior for all existing members until an administrator restricts an app.
- Strictly additive OpenAPI and database changes (`mise run server:openapi:breaking` passes). Existing `pkg` iOS app installations and `PkgAppUpdates` SDK versions continue working without updates; they automatically receive filtered catalogs and update responses from the server.
- Existing `pkg server` CLI commands preserve all current flags and JSON fields.

## Implications on adoption

- No new external services, environment variables, secrets, or deployment primitives are required on either Cloudflare Workers or Node/Docker.
- Reversible: reassigning all apps back to `All members` and deleting custom groups restores the uniform all-member catalog behavior with no lingering effects.

## Scope

- Additive Drizzle schema migration (`groups`, `group_members`, `app_groups`) with `All members` seed and existing-app backfill.
- Portable `packages/server-core` group management and centralized `canAccessApp` authorization enforced across catalog, artwork, installation grants, `/dl/` downloads, push notification enqueueing, in-app update checks/grants, and `listMyInstallations`.
- Additive OpenAPI routes and handlers on both Cloudflare Workers and Node/Docker, plus regenerated clients (`mise run server:generate`).
- Website Settings pages for managing groups, member group assignments, and per-app group permissions.
- Rust `pkg-core` and CLI commands (`pkg server groups ...`, `pkg server apps access`, plus `--group` on `pkg server members add` and `pkg server publish`), and regenerated `crates/pkg/docs/cli.md`.
- Operator documentation updates in `guides/pkg-server.md` and `guides/publishing-ios-apps.md`.

### Out of scope

- Per-member direct app grants outside groups (an administrator can create a single-member group if needed; keeping access strictly group-based keeps the model simple and auditable).
- Delegated per-app or per-group administrators (sub-admin roles); server administration remains the existing `administrator` role.
- Public / unauthenticated apps or anonymous download links.
- Device UDID capture, Apple Developer registration, or automatic re-signing (covered by [Proposal 0009](0009-automatic-device-provisioning.md)).
- Removing already-installed apps from a member's iPhone after revoking group access (impossible without MDM; already outside [`VISION.md`](../VISION.md)).

## Preview

- Repository shape: multi-target repository (TypeScript server/web on Workers and Node/Docker, Swift iOS client, Rust CLI).
- Artifacts: isolated Workers preview deployment (`pkg-store-preview`), runnable Docker image, signed `pkg` iOS build connected to the preview server, and installable local `pkg` CLI binary.
- Access: private preview origin accessible only to invited review accounts; never bind preview deployments to production D1/R2 resources.
- Exercise:
  1. Confirm existing apps default to `All members` and `All members` cannot be deleted, renamed, or removed from `pkg`.
  2. Create a custom group (`Beta Testers`) via both website Settings and `pkg server groups`, invite a new member directly into that group before acceptance, and restrict a second app to `Beta Testers` only.
  3. Sign in as a member inside `Beta Testers` and as a member outside `Beta Testers` (on both the website/API and the `pkg` iOS app): verify the outside member does not see the restricted app in the catalog, gets `404` on direct app/release/artwork/grant requests, receives no push notification on a new build, and sees `unknown-app` from `PkgAppUpdates`.
  4. Mint a download link for a member in `Beta Testers`, remove them from `Beta Testers` before the link expires, and verify `/dl/<token>/manifest.plist` and `/dl/<token>/app.ipa` immediately fail with `download.revoked`.
  5. Delete a custom group assigned to an app and confirm the app becomes administrator-only (never silently reverting to `All members`).
  6. Exercise CLI commands (`pkg server groups`, `pkg server apps access`) in both text and `--output json`, including `--dry-run` and error cases (`group.built-in`, `app.pkg-all-members-required`).
- Cleanup: revoke preview sessions and remove preview deployment resources after human review with explicit confirmation; preserve production resources.

## Policies and decisions checked

- `policies/` and `decisions/` contain only their index READMEs; no active policy or decision conflicts with this proposal.
- [`VISION.md`](../VISION.md):
  - **Honors** _"The server decides who may download; Apple decides who may install"_: extends server-side download authorization from flat allow-list membership to group-scoped per-app audiences while preserving Apple device registration as the install boundary.
  - **Honors** _"Human-first, agent-complete"_: every new CLI command lives in the command registry with text default, `--output json`, and `--dry-run`.
  - **Revises** Proposal 0008's historical out-of-scope note on per-app audiences.

## Future directions

- Per-group or per-app scoped publishing automation credentials, if operators ever delegate publishing to external contributors for a subset of apps.
- Allowing a member to view which apps they have access to directly on the website if a web catalog is ever added in a future proposal.

## Alternatives considered

- **Separate "audience mode" enum (`all_members` | `selected_groups`) above groups:** Adds an extra state layer and special-case UI/API transitions. Modeling `All members` as a built-in, undeletable group with derived membership keeps one uniform concept ("which groups can download this app?") while still making "all members" the default.
- **Deny-by-default for newly published apps (admin-only until groups assigned):** Prevents accidental exposure before an admin picks groups, but adds friction for the common single-operator case where most apps are meant for everyone on the allow list. Defaulting to `All members` (with optional `--group` on first `pkg server publish` for restricted apps) matches the operator's preferred default while still supporting day-one restriction.
- **Showing restricted apps in the catalog as locked/disabled:** Leaks the existence, names, and icons of private apps to members outside their audience. Hiding restricted apps completely (`404` on direct lookup) keeps audiences private.
- **Website-only management (no CLI commands):** Smaller initial diff, but breaks `pkg`'s agent-complete contract where operators and agents drive server administration consistently through `pkg server` with `--output json`.

## Open questions

None blocking the draft. The proposal remains `draft` until the human settles it and authorizes implementation.
