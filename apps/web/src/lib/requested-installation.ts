import { z } from "zod";

const Requested = z.object({ itmsServicesUrl: z.string(), expiresAt: z.string() });

export type RequestedInstallation = z.infer<typeof Requested>;

/**
 * The installation request a flash cookie carried to the home page, or null. A cookie is the
 * browser's to set, so the request counts only when its manifest is one of this server's own
 * downloads: the page never hands iOS an app from anywhere else.
 */
export function requestedInstallation(
    value: unknown,
    origin: string,
): RequestedInstallation | null {
    const parsed = Requested.safeParse(value);
    if (!parsed.success || !URL.canParse(parsed.data.itmsServicesUrl)) {
        return null;
    }
    const link = new URL(parsed.data.itmsServicesUrl);
    const manifest = link.searchParams.get("url") ?? "";
    const ours =
        link.protocol === "itms-services:" &&
        link.searchParams.get("action") === "download-manifest" &&
        manifest.startsWith(`${origin}/dl/`);
    return ours ? parsed.data : null;
}
