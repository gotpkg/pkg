---
id: proposal.0010
title: Member Groups and Per-App Download Permissions
authors: [Mark Malstrom]
status: returned-for-revisions
pull-request: https://github.com/gotpkg/pkg/pull/23
issues: []
supersedes: []
---

# Member Groups and Per-App Download Permissions

## Summary

Add member groups and per-app download permissions to `pkg server`. Administrators organize allow-listed addresses into custom groups alongside a built-in `All members` group and choose which groups may access each app, enforced uniformly across catalog browsing, downloads, push notifications, and in-app updates via the website and CLI.

## Motivation

Today, every active member on a `pkg server`'s allow list can see, download, receive push notifications for, and pull in-app updates for every app published to that server (`proposals/0008-personal-app-store.md`). An operator who wants to share one app with family, another with close friends, and a third with a small circle of beta testers cannot separate those audiences on one server without running multiple servers or exposing unrelated apps to everyone.

## Domain grounding

### Established context

- **Group-based allow-listing:** When a single operator distributes several private apps to overlapping circles of people, organizing allow-listed people into named groups and assigning permitted groups to each app — with union (OR) evaluation when a person belongs to multiple groups — avoids duplicating per-user permissions across every app while keeping access easy to audit.
- **Existence hiding and revocation at download time:** Returning `404 Not Found` rather than `403 Forbidden` for apps outside a member's permitted groups prevents members from probing whether hidden apps exist. Re-checking app access on every download request ensures revoking a member's group access invalidates outstanding short-lived download links immediately, matching how `pkg server` already handles disabled accounts (`guides/pkg-server.md`).
- **Repository evidence:**
  - The server's allow list (`packages/server-core/src/db/membership.ts`) identifies invitees and members by normalized email address even before they accept their invitation, so administrators can assign a person to groups at invitation time.
  - Every member installs apps through the server's configured `pkg` iOS app, so `pkg` itself must remain downloadable by everyone on the allow list.

### Relevant constraints and principles

- **One simple group concept:** `All members` is a built-in, undeletable, unrenamable group whose membership is always every non-disabled address on the allow list. There is no separate "audience mode" switch above groups: every app simply has a set of permitted groups and defaults to `All members` unless an administrator changes it. Because `All members` already holds every address a custom group can hold, an app names either `All members` alone or custom groups, never both.
- **Administrators always see everything:** Administrators manage the entire server and can always browse, inspect, download, and publish every app regardless of group membership.
- **`pkg` stays accessible to all members:** Because members need `pkg` to install any app from the server, `All members` cannot be removed from the server's configured `pkg` app.
- **Fail closed:** An app with no assigned groups is accessible only to administrators. Deleting a custom group removes it from any apps it was assigned to; an app that loses its last group becomes administrator-only rather than silently opening up to `All members`.
- **The server decides who may download; Apple decides who may install ([`VISION.md`](../VISION.md)):** Removing someone from a group immediately stops them from seeing the app, downloading it, receiving new-build notifications, or fetching in-app updates, while apps already installed on their iPhone stay usable until their provisioning profile expires.
- **Additive API compatibility:** Existing `pkg` iOS app installations and `PkgAppUpdates` SDK versions continue working without requiring an update.

### Quality bar

- Every surface that exposes an app — catalog listing, app details, build history, artwork, download links, push notifications, in-app update checks, and personal installation history — follows the exact same access rule with no leaks.
- Upgrading an existing server changes nothing for existing members until an administrator restricts an app: all existing apps start assigned to `All members`.
- Removing a member from a group or removing a group from an app takes effect immediately, including on unexpired 15-minute download links.

### Remaining uncertainty

None. All access boundaries, built-in group rules, and compatibility expectations are settled within `pkg server`'s existing model.

## Existing baseline

- [`guides/pkg-server.md`](../guides/pkg-server.md) and [`packages/server-core/src/membership/authorization.ts`](../packages/server-core/src/membership/authorization.ts) currently distinguish only `administrator` and `member`, allowing every active member to access every published app. Preserve the two server roles and layer group-based per-app visibility and download permissions underneath them.
- [`apps/web/src/pages/settings/members.astro`](../apps/web/src/pages/settings/members.astro) and [`apps/web/src/pages/settings/apps/[appId].astro`](../apps/web/src/pages/settings/apps/%5BappId%5D.astro) provide administrator management of members and apps. Extend Settings with group management, member group assignment, and per-app group selection.
- [`crates/pkg/src/commands/server_members.rs`](../crates/pkg/src/commands/server_members.rs) and [`crates/pkg/src/commands/server_publish.rs`](../crates/pkg/src/commands/server_publish.rs) define the existing `pkg server` CLI conventions (text default, `--output json`, `--dry-run`).

## Proposed solution

Represent per-app audiences with a single concept — groups — seeded with one built-in `All members` group:

```text
Admin creates group "Beta Testers" and adds sam@example.com (even before Sam accepts the invite)
Admin updates "Boxie" -> removes "All members", selects "Beta Testers"
  -> Sam sees Boxie in pkg, receives new-build notifications, and installs or updates it
  -> Alex (not in "Beta Testers", not an admin) never sees Boxie and gets no notifications for it
  -> Admin removes Sam from "Beta Testers" -> Sam loses catalog, download-link, and update access immediately
```

## Detailed design

### Current sources and contract homes

- [`VISION.md`](../VISION.md): update on acceptance to note that per-app group permissions control which members see, download, and receive updates for each app.
- [`services/api/openapi.json`](../services/api/openapi.json) and [`services/api/README.md`](../services/api/README.md): add strictly additive operations for managing groups, group membership, and app group assignments, and document the centralized app-access invariant.
- [`apps/web/README.md`](../apps/web/README.md): document administrator group management, member group assignment, and per-app group settings.
- [`crates/pkg-core/src/lib.rs`](../crates/pkg-core/src/lib.rs), [`crates/pkg/src/registry.rs`](../crates/pkg/src/registry.rs), and [`crates/pkg/docs/cli.md`](../crates/pkg/docs/cli.md): add `pkg server groups` and `pkg server apps access`, plus optional `--group` options on `pkg server members add` and `pkg server publish`.
- [`guides/pkg-server.md`](../guides/pkg-server.md) and [`guides/publishing-ios-apps.md`](../guides/publishing-ios-apps.md): document `All members`, custom groups, administrator-only apps, revocation behavior, and the new CLI commands.

### Groups and membership

- Every server has one built-in group named `All members` that cannot be renamed, deleted, or manually edited; its membership is always every invited or active address on the allow list.
- Administrators can create custom groups with a unique name (matched case-insensitively after trimming) and an optional description, rename or update their description, and delete them.
- Administrators can add any invited or active allow-listed address to one or more custom groups and remove addresses from custom groups. Disabled or unlisted addresses cannot be added. Assigning a newly invited address to groups works immediately before the person accepts their invitation, so their permissions are already in place when they first sign in.
- Removing an address from the allow list also removes it from every custom group.
- Deleting a custom group removes all of its member and app assignments. If deleting a group leaves an app with no assigned groups, that app becomes accessible to administrators only rather than reverting to `All members`.
- Every group and permission change is recorded in the server's audit receipts and is restricted to administrators (publishing automation credentials cannot manage groups or app permissions).

### Per-app access rules

- Every app has a set of permitted groups:
  - All existing apps on an upgraded server start assigned to `All members`.
  - Newly published apps default to `All members` unless the publisher specifies initial groups on first publication. Subsequent publishes of an existing app preserve its existing group assignments.
  - Administrators can change an app's assigned groups at any time — including removing all groups to make an app administrator-only — except that `All members` cannot be removed from the server's configured `pkg` app.
  - An app is assigned `All members` alone, one or more custom groups, or no group. Combining `All members` with a custom group would grant nothing more and would hide which audience applies, so the API refuses it wherever groups are given for an app (changing an app's groups and first publication), and the CLI and website never send it.
- A signed-in user may access an app if and only if they are an **administrator**, or they are an **active member** and the app is assigned to `All members` or to at least one custom group containing their address.

### Consistent behavior across every member surface

- **Catalog in `pkg` and the API:** Non-admin members only see apps they are permitted to access, with clean pagination and no leaked counts or gaps. Direct requests for a restricted app, its release history, a specific build, or its artwork behave identically to a nonexistent app (`404 Not Found`), revealing nothing about restricted apps. Administrators continue to see every app along with its assigned groups.
- **Downloads:** Requesting an installation grant for a restricted app's build fails as if the build does not exist. Every request to fetch a manifest or IPA through an existing short-lived download link re-checks the member's current app access, so removing a member from a group or removing a group from an app immediately revokes unexpired links for that app.
- **Push notifications:** Publishing a new build queues notifications only for opted-in active members who are currently permitted to access that app (plus opted-in administrators).
- **In-app updates (`PkgAppUpdates` SDK):** If a member still runs an older copy of an app after losing group access to it, update checks report the app as unknown rather than revealing newer builds, and update download requests are refused.
- **Personal installation history:** On the website's Installations page, a member can still see and delete their own past launch reports, but an app they no longer have access to stops showing catalog links or update availability.

### Website administration

- **Groups settings (administrators only):** Administrators can see `All members` (marked as built-in) alongside all custom groups with member and app counts, create a custom group, rename or edit its description, add or remove allow-listed addresses (invited or active), see, add, and remove the apps each group may download, and delete a custom group after seeing how many apps will be affected — including a clear warning if any app will become administrator-only. Adding an app that is assigned `All members` to a custom group limits the app to that group, after a confirmation that says who loses it; adding an app to `All members` replaces its custom groups and says which it left.
- **Members settings:** Administrators can see each allow-listed person's custom groups, choose initial custom groups when inviting a new address, and update a person's custom groups from their entry.
- **App settings:** Administrators choose one audience for an app — all members, one or more custom groups, or administrators only — see the resulting audience clearly, and are told why `All members` remains required on `pkg` itself.

### CLI commands (`pkg server groups` and `pkg server apps access`)

Declare every new command and option once in the command registry with text output by default, `--output json`, and `--dry-run` on modifying commands:

| Command                                                       | Contract                                                                                                                                                                                                 |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pkg server groups`                                           | List all groups (`All members` first, then custom groups) with built-in status, member counts, and assigned app counts. Administrators only.                                                             |
| `pkg server groups create <name> [--description <text>]`      | Create a custom group. Refuses duplicate names (case-insensitive).                                                                                                                                       |
| `pkg server groups rename <group> <new-name> [--description]` | Rename or update a custom group (accepts group ID or exact name). Refuses modifying `All members`.                                                                                                       |
| `pkg server groups delete <group>`                            | Delete a custom group and report any apps that became administrator-only. Refuses deleting `All members`.                                                                                                |
| `pkg server groups members <group>`                           | List allow-listed addresses in a group.                                                                                                                                                                  |
| `pkg server groups members add\|remove <group> <email>...`    | Add or remove allow-listed addresses in a custom group. Refuses modifying `All members` or adding unlisted/disabled addresses.                                                                           |
| `pkg server apps access <app> [--group <group>...] [--clear]` | Show or replace the groups permitted to download an app (`--clear` sets administrator-only access; removing `All members` from `pkg` is refused; `All members` combined with a custom group is refused). |

- `pkg server members add <email> [--group <group>...]` accepts optional custom group(s) so an invitee can be placed into groups in one command.
- `pkg server publish [--group <group>...]` accepts optional group(s) when creating a brand-new app on first publication, under the same rule that `All members` is never combined with a custom group; on an already-existing app it refuses with a message pointing to `pkg server apps access` rather than silently overwriting existing permissions.

### Cross-proposal boundary with Proposal 0009

Proposal 0010 is independently implementable without [Proposal 0009](0009-automatic-device-provisioning.md). Once both proposals are merged, automatic device provisioning uses the same app-access rule so enrolling a member only queues re-signing for apps that member is permitted to download (including `pkg`).

## Compatibility

- Existing deployments upgrade with zero behavior change: all existing apps are assigned to `All members` until an administrator restricts them.
- All API and CLI additions are strictly additive; existing `pkg` iOS app installations and `PkgAppUpdates` SDK versions continue working unchanged and automatically receive filtered catalogs and update responses.

## Implications on adoption

- Requires no new secrets, external services, environment variables, or deployment changes on Cloudflare Workers or Node/Docker.
- Fully reversible: reassigning apps to `All members` and deleting custom groups restores the original flat all-member catalog behavior.

## Scope

- Built-in `All members` group and custom group management (create, rename/describe, delete, add/remove invited or active allow-listed members).
- Per-app group assignments (defaulting to `All members`, administrator-only when empty, `All members` protected on `pkg`).
- Uniform enforcement across catalog, artwork, installation grants, live `/dl/` downloads, push notifications, in-app update checks/grants, and personal installation history on both Workers and Node/Docker.
- Website administrator Settings for groups, member group assignment, and per-app group selection.
- `pkg server groups`, `pkg server apps access`, and `--group` options on `pkg server members add` and `pkg server publish`, regenerated CLI reference, and updated operator guides.

### Out of scope

- Direct per-user app overrides outside groups (a single-member custom group handles that cleanly without a second authorization mechanism).
- Per-group or per-app delegated administrator roles; administration remains server-wide.
- Public or anonymous app access.
- Device UDID capture, Apple Developer registration, or automatic re-signing (owned by [Proposal 0009](0009-automatic-device-provisioning.md)).
- Removing already-installed apps from a member's iPhone after revoking group access (impossible without MDM; already outside [`VISION.md`](../VISION.md)).

## Preview

- Repository shape: multi-target repository (TypeScript server/web on Workers and Node/Docker, Swift iOS client, Rust CLI).
- Artifacts: isolated Workers preview deployment, runnable Docker image, signed `pkg` iOS build connected to the preview server, and an installable local `pkg` CLI binary.
- Access: private preview origin accessible only to invited review accounts; never bind preview deployments to production resources.
- Exercise:
  1. Verify existing apps default to `All members`, and that `All members` cannot be deleted, renamed, or removed from `pkg`.
  2. Create a custom group (`Beta Testers`) through the website and CLI, invite a member directly into it before acceptance, and restrict an app to `Beta Testers`, both from the app's page and by adding the app on the group's page; verify `All members` can't be combined with `Beta Testers` on the website or through `pkg server apps access`.
  3. Sign in on the `pkg` iOS app as a member inside `Beta Testers` and as a member outside `Beta Testers`: verify the outside member never sees the restricted app, gets `404` on direct app/release/artwork/grant requests, receives no push notifications for new builds, and sees `unknown-app` from `PkgAppUpdates`.
  4. Mint a download link for a member in `Beta Testers`, remove them from `Beta Testers` before the link expires, and confirm fetching the manifest or IPA fails immediately.
  5. Delete a custom group that is an app's sole group and verify the app becomes administrator-only rather than reverting to `All members`.
  6. Exercise `pkg server groups` and `pkg server apps access` in text and `--output json`, including `--dry-run` and refusal cases.
- Cleanup: revoke preview sessions and remove preview deployment resources after review with explicit confirmation; preserve production resources.

## Policies and decisions checked

- `policies/` and `decisions/` contain only their index READMEs; no active policy or decision conflicts with this proposal.
- [`VISION.md`](../VISION.md):
  - **Honors** _"The server decides who may download; Apple decides who may install"_: refines server-side visibility and download control from flat allow-list membership to per-app groups while keeping Apple device registration as the installation boundary.
  - **Honors** _"Human-first, agent-complete"_: every new CLI command lives in the command registry with text default, `--output json`, and `--dry-run`.
  - **Revises** Proposal 0008's historical out-of-scope note on per-app audiences.

## Future directions

- Scoped publishing automation credentials tied to groups if an operator ever delegates publishing to external contributors for a subset of apps.
- Showing a member which apps they can access on the website if a web catalog is ever introduced.

## Alternatives considered

- **Separate "audience mode" switch (`all members` vs `selected groups`) above groups:** Adds a second concept and extra state transitions. Treating `All members` as a built-in, undeletable group keeps one uniform model while preserving all-member access as the default. The website still presents the three audiences as one exclusive choice, but it stores the choice as the app's groups.
- **Administrator-only default for newly published apps:** Prevents accidental exposure before groups are chosen, but adds friction for the common single-operator case where most apps are meant for everyone. Defaulting to `All members` with an optional `--group` flag on first publish supports both workflows cleanly.
- **Showing restricted apps in the catalog as locked/unavailable:** Leaks the existence, names, and icons of private apps to people outside their audience. Hiding restricted apps completely keeps audiences private.
- **Website-only management (no CLI commands):** Smaller initial diff, but breaks `pkg`'s agent-complete contract where operators and agents drive server administration consistently through `pkg server`.

## Open questions

None.
