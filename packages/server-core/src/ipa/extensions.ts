import type { ServerLimits } from "../config/limits";
import { ServerError } from "../errors";
import { isDict, stringAt } from "../plist/plist";
import { compatibilityOf } from "./compatibility";
import { signedEntitlements } from "./entitlements";
import type { InspectedExtension } from "./inspection";
import { parseOrRefuse, readProfileEntry, refuseExpired } from "./metadata";
import { profileCovers } from "./profile";
import type { RangeSource, ZipEntry } from "./zip";
import { readEntry } from "./zip-entry";

interface ExtensionReader {
    readonly source: RangeSource;
    readonly entries: readonly ZipEntry[];
    readonly teamId: string;
    readonly limits: ExtensionLimits;
    readonly now: Date;
}

type ExtensionLimits = Pick<ServerLimits, "ipaMetadataMaxBytes" | "ipaExecutableMaxBytes">;

const extensionFolder = /^(PlugIns|Extensions)\/([^/]+)\.appex\//;

/**
 * The app extensions directly inside the app, in `PlugIns` and `Extensions`, by bundle
 * identifier. Each must carry an unexpired development or ad hoc profile of the app's team for
 * its own bundle identifier, and a signed executable whose compatibility entitlements are read
 * as the app's are.
 */
export async function readExtensions(
    source: RangeSource,
    entries: readonly ZipEntry[],
    app: { readonly directory: string; readonly teamId: string },
    limits: ExtensionLimits,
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
        limits,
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
    const { bundleId, executable } = await extensionInfo(reader, entry("Info.plist"), name);
    const profileEntry = entry("embedded.mobileprovision");
    if (!profileEntry) {
        throw new ServerError(
            "ipa.unsigned",
            `The app extension ${bundleId} has no embedded provisioning profile.`,
        );
    }
    const maxBytes = reader.limits.ipaMetadataMaxBytes;
    const profile = await readProfileEntry(reader.source, profileEntry, maxBytes);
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
    const executableEntry = entry(executable);
    if (!executableEntry) {
        throw new ServerError(
            "ipa.metadata-invalid",
            `The app extension ${bundleId}'s executable is missing.`,
        );
    }
    const owner = `The app extension ${bundleId}'s`;
    const entitlements = await signedEntitlements(
        reader.source,
        executableEntry,
        reader.limits,
        owner,
    );
    return {
        bundleId,
        provisionedDevices: profile.devices,
        profileExpiresAt: profile.expiresAt,
        compatibility: compatibilityOf(entitlements, profile.signingMode),
    };
}

async function extensionInfo(
    reader: ExtensionReader,
    entry: ZipEntry | undefined,
    name: string,
): Promise<{ bundleId: string; executable: string }> {
    const label = `The app extension ${name}`;
    if (!entry) throw new ServerError("ipa.metadata-invalid", `${label} has no Info.plist.`);
    const bytes = await readEntry(reader.source, entry, reader.limits.ipaMetadataMaxBytes);
    const info = parseOrRefuse(bytes, `${label}'s Info.plist`);
    const text = (key: string) => (isDict(info) ? stringAt(info, key)?.trim() : undefined);
    const bundleId = text("CFBundleIdentifier");
    const executable = text("CFBundleExecutable");
    if (!bundleId || !/^[A-Za-z0-9.-]+$/.test(bundleId)) {
        throw new ServerError(
            "ipa.metadata-invalid",
            `${label}'s Info.plist has no valid CFBundleIdentifier.`,
        );
    }
    if (!executable || executable.includes("/")) {
        throw new ServerError(
            "ipa.metadata-invalid",
            `${label}'s Info.plist has no valid CFBundleExecutable.`,
        );
    }
    return { bundleId, executable };
}
