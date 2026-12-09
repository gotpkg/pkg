import { parseBinaryPlist } from "./binary";
import { PlistError, type PlistValue } from "./value";
import { parseXmlPlist } from "./xml";

export * from "./value";

/** Reads a binary or UTF-8 XML property list. Throws PlistError for anything else. */
export function parsePlist(bytes: Uint8Array): PlistValue {
    if (new TextDecoder().decode(bytes.subarray(0, 8)) === "bplist00")
        return parseBinaryPlist(bytes);
    let source: string;
    try {
        source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
    } catch {
        throw new PlistError("The plist is neither binary nor UTF-8 XML.");
    }
    return parseXmlPlist(source);
}
