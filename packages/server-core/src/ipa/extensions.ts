import { ServerError } from "../errors";
import { isDict, stringAt } from "../plist/plist";
import type { InspectedExtension } from "./inspection";
import { parseOrRefuse, readProfileEntry, refuseExpired } from "./metadata";
import { profileCovers } from "./profile";
import type { RangeSource, ZipEntry } from "./zip";
import { readEntry } from "./zip-entry";

interface ExtensionReader {
    readonly source: RangeSource;
    readonly entries: readonly ZipEntry[];
    readonly teamId: string;
    readonly maxBytes: number;
    readonly now: Date;
}

const extensionFolder = /^(PlugIns|Extensions)\/([^/]+)\.appex\//;

/**
 * The app extensions directly inside the app, in `PlugIns` and `Extensions`, by bundle
 * identifier. Each must carry an unexpired development or ad hoc profile of the app's team for
 * its own bundle identifier.
 */
export async function readExtensions(
    source: RangeSource,
    entries: readonly ZipEntry[],
    app: { readonly directory: string; readonly teamId: string },
    limits: { readonly ipaMetadataMaxBytes: number },
    now: Date,
): Promise<InspectedExtension[]> {
    const folders = new Map<string, string>();
    for (const { name } of entries) {
        if (!name.startsWith(app.directory)) continue;
        const match = extensionFolder.exec(name.slice(app.directory.length));
        if (match) folders.set(`${app.directory}${match[0]}`, match[2] ?? "");
    }
    const reader = {
        source,
        entries,
        teamId: app.teamId,
        maxBytes: limits.ipaMetadataMaxBytes,
        now,
    };
    const extensions: InspectedExtension[] = [];
    for (const [folder, name] of folders)
        extensions.push(await readExtension(reader, folder, name));
    return extensions.sort(
        (a, b) => Number(a.bundleId > b.bundleId) - Number(a.bundleId < b.bundleId),
    );
}

async function readExtension(
    reader: ExtensionReader,
    folder: string,
    name: string,
): Promise<InspectedExtension> {
    const entry = (file: string) =>
        reader.entries.find(candidate => candidate.name === `${folder}${file}`);
    const bundleId = await extensionBundleId(reader, entry("Info.plist"), name);
    const profileEntry = entry("embedded.mobileprovision");
    if (!profileEntry) {
        throw new ServerError(
            "ipa.unsigned",
            `The app extension ${bundleId} has no embedded provisioning profile.`,
        );
    }
    const profile = await readProfileEntry(reader.source, profileEntry, reader.maxBytes);
    refuseExpired(profile, reader.now, `The app extension ${bundleId}'s`);
    const expected = `${profile.applicationIdentifierPrefix}.${bundleId}`;
    if (
        profile.teamId !== reader.teamId ||
        !profileCovers(profile.applicationIdentifier, expected)
    ) {
        throw new ServerError(
            "ipa.profile-mismatch",
            `The app extension ${bundleId} is not signed with a profile of team ${reader.teamId} for it.`,
        );
    }
    return { bundleId, provisionedDevices: profile.devices, profileExpiresAt: profile.expiresAt };
}

async function extensionBundleId(
    reader: ExtensionReader,
    entry: ZipEntry | undefined,
    name: string,
): Promise<string> {
    const label = `The app extension ${name}`;
    if (!entry) throw new ServerError("ipa.metadata-invalid", `${label} has no Info.plist.`);
    const bytes = await readEntry(reader.source, entry, reader.maxBytes);
    const info = parseOrRefuse(bytes, `${label}'s Info.plist`);
    const bundleId = isDict(info) ? stringAt(info, "CFBundleIdentifier")?.trim() : undefined;
    if (!bundleId || !/^[A-Za-z0-9.-]+$/.test(bundleId)) {
        throw new ServerError(
            "ipa.metadata-invalid",
            `${label}'s Info.plist has no valid CFBundleIdentifier.`,
        );
    }
    return bundleId;
}
