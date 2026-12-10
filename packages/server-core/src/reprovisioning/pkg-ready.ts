import { and, eq, isNull } from "drizzle-orm";

import { artifactState, type ArtifactRow } from "../catalog/artifacts";
import type { PublicServerConfig } from "../config/config";
import type { ServerContext } from "../context";
import type { ExtensionProfile } from "../db/catalog";
import { allowList } from "../db/membership";
import { devices } from "../db/provisioning";
import type { EmailMessage } from "../ports";
import { coveredDevices } from "../provisioning/coverage";

/** The app's identity and profiles of a build that just became, or stays, current. */
export interface CurrentBuildProfiles {
    readonly teamId: string;
    readonly bundleId: string;
    readonly provisionedDevices: readonly string[];
    readonly extensions: readonly ExtensionProfile[] | null;
}

/** The build that was current before: the one publication or re-provisioning replaced. */
export type ReplacedBuild = Pick<
    ArtifactRow,
    "provisionedDevices" | "extensions" | "withdrawnAt" | "profileExpiresAt"
>;

/**
 * When the build is pkg's, emails each active member once for each of their enrolled devices it
 * covers for the first time: devices the replaced build covered while it was available were
 * ready already. Each device is claimed before its email goes out, so concurrent calls tell a
 * member once; a failed email is logged with the provider's reason and releases the claim.
 * Resolves the number of members emailed.
 */
export async function emailPkgReady(
    context: ServerContext,
    build: CurrentBuildProfiles,
    replaced: ReplacedBuild | null,
): Promise<number> {
    const { pkgApp } = context.config.public;
    if (build.teamId !== pkgApp.teamId || build.bundleId !== pkgApp.bundleId) return 0;
    const covered = coveredDevices(build);
    const coveredBefore =
        replaced && artifactState(replaced, context.clock.now()) === "available"
            ? coveredDevices(replaced)
            : new Set<string>();
    const candidates = await context.persistence.db
        .select({
            id: devices.id,
            memberId: devices.memberId,
            udid: devices.udid,
            label: devices.label,
            email: allowList.email,
        })
        .from(devices)
        .innerJoin(allowList, eq(allowList.memberId, devices.memberId))
        .where(
            and(
                isNull(devices.removedAt),
                isNull(devices.pkgReadyEmailedAt),
                eq(allowList.state, "active"),
            ),
        );
    const emailed = new Set<string>();
    for (const device of candidates) {
        const udid = device.udid.toUpperCase();
        if (!covered.has(udid) || coveredBefore.has(udid)) continue;
        if (await tellMember(context, device)) emailed.add(device.memberId);
    }
    return emailed.size;
}

/** Claims the device, emails its member, and gives the claim up when the email fails. */
async function tellMember(
    context: ServerContext,
    device: { readonly id: string; readonly label: string; readonly email: string },
): Promise<boolean> {
    const { db } = context.persistence;
    const claimedAt = context.clock.now();
    const claimed = await db
        .update(devices)
        .set({ pkgReadyEmailedAt: claimedAt })
        .where(and(eq(devices.id, device.id), isNull(devices.pkgReadyEmailedAt)))
        .returning({ id: devices.id });
    if (claimed.length === 0) return false;
    try {
        await context.email.send(pkgReadyEmail(context.config.public, device.email, device.label));
        return true;
    } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        console.error(`pkg ready: member email failed: ${reason}`);
        await db
            .update(devices)
            .set({ pkgReadyEmailedAt: null })
            .where(and(eq(devices.id, device.id), eq(devices.pkgReadyEmailedAt, claimedAt)));
        return false;
    }
}

/** Tells a member pkg's current build installs on their device, with a link to the server. */
export function pkgReadyEmail(server: PublicServerConfig, to: string, label: string): EmailMessage {
    const opening = `pkg is ready to install on ${label}.`;
    const origin = escapeHtml(server.origin);
    return {
        to,
        subject: `pkg is ready to install on ${label}`,
        text: `${opening}\n\nOpen ${server.origin} on that device to install it.`,
        html: `<p>${escapeHtml(opening)}</p>\n<p>Open <a href="${origin}">${origin}</a> on that device to install it.</p>`,
    };
}

function escapeHtml(text: string): string {
    return text
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;");
}
