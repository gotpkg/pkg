import { ServerError } from "../errors";
import { signedContent } from "../ipa/cms";
import { isDict, parsePlist, PlistError, stringAt } from "../plist/plist";
import { normalizeUdid } from "../provisioning/udid";

/** What iOS reports after a member installs an enrollment profile. */
export interface DeviceResponse {
    /** Uppercase. */
    readonly udid: string;
    readonly challenge: string;
    /** The hardware model, such as iPhone17,1. */
    readonly product: string | null;
    /** The OS build, such as 24A335. */
    readonly version: string | null;
    readonly deviceName: string | null;
}

const sequenceTag = 0x30;

/**
 * Reads a device's answer: CMS signed data around a property list, as iOS sends it, or the bare
 * property list. The device's signature is not verified: the challenge binds the answer to its
 * enrollment.
 */
export function parseDeviceResponse(body: Uint8Array): DeviceResponse {
    let plist;
    try {
        plist = parsePlist(body[0] === sequenceTag ? signedContent(body) : body);
    } catch (error) {
        if (error instanceof PlistError || error instanceof ServerError) throw malformed(error);
        throw error;
    }
    if (!isDict(plist)) throw malformed();
    const udid = normalizeUdid(stringAt(plist, "UDID") ?? "");
    const challenge = stringAt(plist, "CHALLENGE");
    if (udid === null || !challenge) throw malformed();
    return {
        udid,
        challenge,
        product: stringAt(plist, "PRODUCT"),
        version: stringAt(plist, "VERSION"),
        deviceName: stringAt(plist, "DEVICE_NAME"),
    };
}

function malformed(cause?: unknown): ServerError {
    return new ServerError(
        "enrollment.malformed",
        "Send the device's signed property list with its UDID and the enrollment's challenge.",
        { cause },
    );
}
