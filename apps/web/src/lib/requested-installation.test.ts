import { describe, expect, it } from "vitest";

import { requestedInstallation } from "./requested-installation";

const ORIGIN = "https://pkg.example.com";
const expiresAt = "2026-12-09T12:00:00.000Z";

function link(manifest: string): string {
    return `itms-services://?action=download-manifest&url=${encodeURIComponent(manifest)}`;
}

describe("requestedInstallation", () => {
    it("accepts a request for one of this server's downloads", () => {
        const request = { itmsServicesUrl: link(`${ORIGIN}/dl/t0k3n/manifest.plist`), expiresAt };
        expect(requestedInstallation(request, ORIGIN)).toEqual(request);
    });

    it("refuses a manifest anywhere else, which a planted cookie could name", () => {
        for (const manifest of [
            "https://evil.example/m.plist",
            `${ORIGIN}.evil.example/dl/m.plist`,
            `${ORIGIN}/api/m.plist`,
        ]) {
            expect(
                requestedInstallation({ itmsServicesUrl: link(manifest), expiresAt }, ORIGIN),
            ).toBeNull();
        }
    });

    it("refuses anything that isn't a download-manifest request", () => {
        for (const itmsServicesUrl of [
            `https://pkg.example.com/dl/t0k3n/manifest.plist`,
            `itms-services://?action=other&url=${encodeURIComponent(`${ORIGIN}/dl/m.plist`)}`,
            "not a url",
        ]) {
            expect(requestedInstallation({ itmsServicesUrl, expiresAt }, ORIGIN)).toBeNull();
        }
        expect(requestedInstallation({ expiresAt }, ORIGIN)).toBeNull();
        expect(requestedInstallation(undefined, ORIGIN)).toBeNull();
    });
});
