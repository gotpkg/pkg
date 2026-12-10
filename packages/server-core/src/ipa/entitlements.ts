import type { ServerLimits } from "../config/limits";
import { ServerError } from "../errors";
import { isDict, type PlistDict } from "../plist/plist";
import { iosSimulatorPlatform, readCodeSignature } from "./macho";
import { parseOrRefuse } from "./metadata";
import type { RangeSource, ZipEntry } from "./zip";
import { asArchiveError, openEntry } from "./zip-entry";

/**
 * The entitlements an executable is signed with, read from its code signature; refused when it
 * is unsigned or built for the simulator. `owner` names whose executable it is, such as "The
 * app's".
 */
export async function signedEntitlements(
    source: RangeSource,
    entry: ZipEntry,
    limits: Pick<ServerLimits, "ipaMetadataMaxBytes" | "ipaExecutableMaxBytes">,
    owner: string,
): Promise<PlistDict> {
    let signature;
    try {
        const stream = await openEntry(source, entry, limits.ipaExecutableMaxBytes);
        signature = await readCodeSignature(stream, limits.ipaMetadataMaxBytes);
    } catch (error) {
        if (error instanceof RangeError) {
            throw new ServerError(
                "ipa.metadata-invalid",
                `${owner} executable ends inside its headers or signature.`,
            );
        }
        throw asArchiveError(error, entry);
    }
    if (signature.platforms.includes(iosSimulatorPlatform)) throw simulatorBuild();
    if (!signature.signed)
        throw new ServerError("ipa.unsigned", `${owner} executable is not code signed.`);
    if (!signature.entitlements) return new Map();
    const entitlements = parseOrRefuse(signature.entitlements, `${owner} signed entitlements`);
    if (!isDict(entitlements))
        throw new ServerError(
            "ipa.metadata-invalid",
            `${owner} signed entitlements are not a dictionary.`,
        );
    return entitlements;
}

export function simulatorBuild(): ServerError {
    return new ServerError(
        "ipa.simulator",
        "The app is built for the iOS simulator, not for devices.",
    );
}
