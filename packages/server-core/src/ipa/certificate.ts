import { childrenOf, contentOf, DerError, wholeElement } from "./der";

/**
 * A DER X.509 certificate's serial number as uppercase hexadecimal, without the zero byte that
 * keeps a DER integer positive, as App Store Connect reports it; null when the bytes are not a
 * certificate. Read from the TBSCertificate: its optional explicit version comes first, then the
 * serial number.
 */
export function certificateSerial(der: Uint8Array): string | null {
    let serial;
    try {
        const [tbs] = childrenOf(der, wholeElement(der, 0x30), 0);
        if (!tbs || tbs.tag !== 0x30) return null;
        const fields = childrenOf(der, tbs, 1);
        serial = fields[fields[0]?.tag === 0xa0 ? 1 : 0];
    } catch (error) {
        if (error instanceof DerError) return null;
        throw error;
    }
    if (!serial || serial.tag !== 0x02 || serial.contentEnd === serial.contentStart) return null;
    const magnitude = withoutSignPadding(contentOf(der, serial));
    return Array.from(magnitude, byte => byte.toString(16).padStart(2, "0"))
        .join("")
        .toUpperCase();
}

function withoutSignPadding(bytes: Uint8Array): Uint8Array {
    return bytes.length > 1 && bytes[0] === 0 ? bytes.subarray(1) : bytes;
}
