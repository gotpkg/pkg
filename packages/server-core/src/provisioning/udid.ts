const modern = /^[0-9A-F]{8}-[0-9A-F]{16}$/;
const legacy = /^[0-9A-F]{40}$/;

/**
 * A UDID as the server stores and compares it: trimmed and uppercase. Devices from 2018 on have
 * 8 and 16 hexadecimal digits joined by a hyphen; older ones 40 hexadecimal digits. Null for
 * anything else.
 */
export function normalizeUdid(value: string): string | null {
    const udid = value.trim().toUpperCase();
    return modern.test(udid) || legacy.test(udid) ? udid : null;
}
