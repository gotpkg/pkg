import { and, eq, isNull } from "drizzle-orm";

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

/**
 * When the build is pkg's, emails each active member once for each of their enrolled devices it
 * covers that they were not told about before, and records that they were only once the email
 * went out. A failed email is logged with the provider's reason and leaves the device for a later
 * build. Resolves the number of members emailed.
 */
export async function emailPkgReady(
    context: ServerContext,
    build: CurrentBuildProfiles,
): Promise<number> {
    const { pkgApp } = context.config.public;
    if (build.teamId !== pkgApp.teamId || build.bundleId !== pkgApp.bundleId) return 0;
    const covered = coveredDevices(build);
    const { db } = context.persistence;
    const candidates = await db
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
    for (const device of candidates.filter(row => covered.has(row.udid.toUpperCase()))) {
        try {
            await context.email.send(
                pkgReadyEmail(context.config.public, device.email, device.label),
            );
        } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            console.error(`pkg ready: member email failed: ${reason}`);
            continue;
        }
        await db
            .update(devices)
            .set({ pkgReadyEmailedAt: context.clock.now() })
            .where(eq(devices.id, device.id));
        emailed.add(device.memberId);
    }
    return emailed.size;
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
