import { ServerError } from "../errors";
import { parsePlist, PlistError, type PlistValue } from "../plist/plist";
import { signedContent } from "./cms";
import { type ProvisioningProfile, readProfile } from "./profile";
import type { RangeSource, ZipEntry } from "./zip";
import { readEntry } from "./zip-entry";

/** A property list read from the IPA, refused as invalid metadata when it does not parse. */
export function parseOrRefuse(bytes: Uint8Array, label: string): PlistValue {
    try {
        return parsePlist(bytes);
    } catch (error) {
        if (error instanceof PlistError) {
            throw new ServerError(
                "ipa.metadata-invalid",
                `${label} is not a valid property list.`,
                {
                    cause: error,
                },
            );
        }
        throw error;
    }
}

/** An embedded.mobileprovision entry, read within the metadata bound. */
export async function readProfileEntry(
    source: RangeSource,
    entry: ZipEntry,
    maxBytes: number,
): Promise<ProvisioningProfile> {
    const bytes = await readEntry(source, entry, maxBytes);
    return readProfile(parseOrRefuse(signedContent(bytes), "The provisioning profile"));
}

/** Refuses a profile that has expired; `owner` names whose profile it is. */
export function refuseExpired(profile: ProvisioningProfile, now: Date, owner: string): void {
    if (profile.expiresAt > now) return;
    const expiresAt = profile.expiresAt.toISOString();
    throw new ServerError(
        "ipa.profile-expired",
        `${owner} provisioning profile expired on ${expiresAt}.`,
        {
            facts: { profileExpiresAt: expiresAt },
        },
    );
}
