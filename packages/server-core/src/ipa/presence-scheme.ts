import { hex } from "../encoding";
import { isDict, type PlistDict } from "../plist/plist";

/** `pkg-` and the lowercase hexadecimal SHA-256 of the bundle identifier's exact UTF-8 bytes. */
export async function presenceSchemeOf(bundleId: string): Promise<string> {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(bundleId));
    return `pkg-${hex(new Uint8Array(digest))}`;
}

/** The app's presence scheme when one of its CFBundleURLTypes registers exactly it; else null. */
export async function registeredPresenceScheme(
    info: PlistDict,
    bundleId: string,
): Promise<string | null> {
    const types = info.get("CFBundleURLTypes");
    if (!Array.isArray(types)) return null;
    const scheme = await presenceSchemeOf(bundleId);
    const registered = types.some(type => {
        const schemes = isDict(type) ? type.get("CFBundleURLSchemes") : undefined;
        return Array.isArray(schemes) && schemes.includes(scheme);
    });
    return registered ? scheme : null;
}
