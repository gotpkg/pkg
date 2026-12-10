import { AppleDeveloperError } from "@gotpkg/server-core";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { appStoreConnectClient } from "./app-store-connect";
import { generateTestKey, jsonResponse, scriptedFetch } from "./testing";

const API = "https://api.appstoreconnect.apple.com";

let privateKey: string;

beforeAll(async () => {
    privateKey = (await generateTestKey()).pem;
});

const device = (id: string, udid: string, status = "ENABLED") => ({
    type: "devices",
    id,
    attributes: { udid, name: `Device ${id}`, status, platform: "IOS" },
});

function client(fetch: typeof globalThis.fetch) {
    const now = () => new Date("2026-12-09T12:00:00Z");
    return appStoreConnectClient({ issuerId: "issuer", keyId: "KEY", privateKey, fetch, now });
}

describe("appStoreConnectClient", () => {
    it("finds a device by UDID whatever its case, and nothing when no UDID matches exactly", async () => {
        const udid = "00008110-000A1B2C3D4E5F6A";
        const { fetch, sent } = scriptedFetch(
            jsonResponse({
                data: [device("D1", `${udid}0`), device("D2", udid.toLowerCase(), "DISABLED")],
            }),
            jsonResponse({ data: [device("D1", `${udid}0`)] }),
        );
        const apple = client(fetch);

        expect(await apple.findDevice(udid)).toEqual({
            id: "D2",
            udid: udid.toLowerCase(),
            name: "Device D2",
            status: "DISABLED",
        });
        expect(await apple.findDevice(udid)).toBeNull();
        expect(sent[0]?.method).toBe("GET");
        expect(sent[0]?.authorization).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
        expect(`${sent[0]?.url.origin}${sent[0]?.url.pathname}`).toBe(`${API}/v1/devices`);
        expect(sent[0]?.url.searchParams.get("filter[udid]")).toBe(udid);
        expect(sent[0]?.url.searchParams.get("limit")).toBe("200");
    });

    it("registers an iOS device and reads and enables one by its ID", async () => {
        const { fetch, sent } = scriptedFetch(
            jsonResponse({ data: device("D1", "UDID1", "PROCESSING") }, 201),
            jsonResponse({ data: device("D1", "UDID1", "DISABLED") }),
            jsonResponse({ data: device("D1", "UDID1", "ENABLED") }),
        );
        const apple = client(fetch);

        expect(await apple.registerDevice({ udid: "UDID1", name: "Sam – iPhone" })).toMatchObject({
            id: "D1",
            status: "PROCESSING",
        });
        expect((await apple.readDevice("D1")).status).toBe("DISABLED");
        expect((await apple.enableDevice("D1")).status).toBe("ENABLED");
        expect(sent.map(request => [request.method, request.url.pathname, request.body])).toEqual([
            [
                "POST",
                "/v1/devices",
                {
                    data: {
                        type: "devices",
                        attributes: { name: "Sam – iPhone", udid: "UDID1", platform: "IOS" },
                    },
                },
            ],
            ["GET", "/v1/devices/D1", null],
            [
                "PATCH",
                "/v1/devices/D1",
                { data: { type: "devices", id: "D1", attributes: { status: "ENABLED" } } },
            ],
        ]);
    });

    it("lists every enabled iOS device, following the next page link", async () => {
        const next = `${API}/v1/devices?cursor=Mg&filter[status]=ENABLED&filter[platform]=IOS&limit=200`;
        const { fetch, sent } = scriptedFetch(
            jsonResponse({ data: [device("D1", "UDID1")], links: { next } }),
            jsonResponse({ data: [device("D2", "UDID2")], links: {} }),
        );

        const devices = await client(fetch).listEnabledDevices();

        expect(devices.map(found => found.id)).toEqual(["D1", "D2"]);
        const params = sent[0]?.url.searchParams;
        expect(params?.get("filter[status]")).toBe("ENABLED");
        expect(params?.get("filter[platform]")).toBe("IOS");
        expect(params?.get("limit")).toBe("200");
        expect(sent[1]?.url.href).toBe(new URL(next).href);
        expect(sent[1]?.authorization).toBe(sent[0]?.authorization);
    });

    it("never sends its token to a next page link on another host", async () => {
        const { fetch, sent } = scriptedFetch(
            jsonResponse({ data: [], links: { next: "https://example.com/v1/devices?cursor=Mg" } }),
        );

        await expect(client(fetch).listEnabledDevices()).rejects.toBeInstanceOf(
            AppleDeveloperError,
        );
        expect(sent).toHaveLength(1);
    });

    it("finds a bundle ID only by its exact identifier", async () => {
        const bundle = (id: string, identifier: string) => ({
            type: "bundleIds",
            id,
            attributes: { identifier, name: identifier, platform: "IOS" },
        });
        const { fetch, sent } = scriptedFetch(
            jsonResponse({
                data: [bundle("B1", "com.example.boxie.widget"), bundle("B2", "com.example.boxie")],
            }),
            jsonResponse({ data: [bundle("B1", "com.example.boxie.widget")] }),
        );
        const apple = client(fetch);

        expect(await apple.findBundleId("com.example.boxie")).toEqual({ id: "B2" });
        expect(await apple.findBundleId("com.example.boxie")).toBeNull();
        expect(sent[0]?.url.pathname).toBe("/v1/bundleIds");
        expect(sent[0]?.url.searchParams.get("filter[identifier]")).toBe("com.example.boxie");
    });

    it("lists certificates across pages with uppercase serial numbers", async () => {
        const certificate = (id: string, serialNumber: string) => ({
            type: "certificates",
            id,
            attributes: {
                serialNumber,
                certificateType: "DEVELOPMENT",
                expirationDate: "2027-06-01T10:00:00.000+0000",
            },
        });
        const { fetch, sent } = scriptedFetch(
            jsonResponse({
                data: [certificate("C1", "6a3f")],
                links: { next: `${API}/v1/certificates?cursor=Mg` },
            }),
            jsonResponse({ data: [certificate("C2", "0B")] }),
        );

        const certificates = await client(fetch).listCertificates();

        expect(certificates).toEqual([
            {
                id: "C1",
                serialNumber: "6A3F",
                certificateType: "DEVELOPMENT",
                expirationDate: new Date("2027-06-01T10:00:00.000Z"),
            },
            expect.objectContaining({ id: "C2", serialNumber: "0B" }),
        ]);
        expect(sent[0]?.url.searchParams.get("limit")).toBe("200");
    });

    it("lists profiles of exactly a name, deletes one, and creates one with its relationships", async () => {
        const name = "pkg-managed development com.example.boxie";
        const profile = (id: string, profileName: string) => ({
            type: "profiles",
            id,
            attributes: { name: profileName },
        });
        const { fetch, sent } = scriptedFetch(
            jsonResponse({ data: [profile("P1", name), profile("P2", `${name}.widget`)] }),
            new Response(null, { status: 204 }),
            jsonResponse(
                {
                    data: {
                        type: "profiles",
                        id: "P3",
                        attributes: {
                            name,
                            uuid: "8d2a4c3e-0000-4000-8000-000000000000",
                            expirationDate: "2027-12-09T12:00:00.000+0000",
                            profileContent: "TUlNRQ==",
                        },
                    },
                },
                201,
            ),
        );
        const apple = client(fetch);

        expect(await apple.listProfiles(name)).toEqual([{ id: "P1", name }]);
        await apple.deleteProfile("P1");
        const created = await apple.createProfile({
            name,
            profileType: "IOS_APP_DEVELOPMENT",
            bundleIdId: "B1",
            certificateIds: ["C1"],
            deviceIds: ["D1", "D2"],
        });

        expect(created).toEqual({
            id: "P3",
            name,
            uuid: "8d2a4c3e-0000-4000-8000-000000000000",
            expirationDate: new Date("2027-12-09T12:00:00.000Z"),
            content: "TUlNRQ==",
        });
        expect(sent[0]?.url.searchParams.get("filter[name]")).toBe(name);
        expect(
            sent.slice(1).map(request => [request.method, request.url.pathname, request.body]),
        ).toEqual([
            ["DELETE", "/v1/profiles/P1", null],
            [
                "POST",
                "/v1/profiles",
                {
                    data: {
                        type: "profiles",
                        attributes: { name, profileType: "IOS_APP_DEVELOPMENT" },
                        relationships: {
                            bundleId: { data: { type: "bundleIds", id: "B1" } },
                            certificates: { data: [{ type: "certificates", id: "C1" }] },
                            devices: {
                                data: [
                                    { type: "devices", id: "D1" },
                                    { type: "devices", id: "D2" },
                                ],
                            },
                        },
                    },
                },
            ],
        ]);
    });

    it("treats deleting a profile that is already gone as done", async () => {
        const { fetch } = scriptedFetch(
            jsonResponse({ errors: [{ status: "404", detail: "Not found." }] }, 404),
        );

        await expect(client(fetch).deleteProfile("P1")).resolves.toBeUndefined();
    });

    it("reports network errors, timeouts, 408, 429 and 5xx answers as transient", async () => {
        const timeout = new DOMException("The operation timed out.", "TimeoutError");
        for (const answer of [
            new TypeError("fetch failed"),
            timeout,
            jsonResponse({ errors: [] }, 408),
            jsonResponse({ errors: [{ title: "Rate limit exceeded" }] }, 429),
            new Response("Bad gateway", { status: 502 }),
        ]) {
            const { fetch } = scriptedFetch(answer);
            const failure = await client(fetch)
                .readDevice("D1")
                .catch((error: unknown) => error);
            expect(failure).toBeInstanceOf(AppleDeveloperError);
            expect(failure).toMatchObject({ kind: "transient" });
        }
    });

    it("calls the runtime's own fetch as a plain function, as Workers require", async () => {
        const receivers: unknown[] = [];
        const spy = vi.spyOn(globalThis, "fetch").mockImplementation(function (this: unknown) {
            receivers.push(this);
            return Promise.resolve(jsonResponse({ data: [] }));
        });
        try {
            const apple = appStoreConnectClient({ issuerId: "issuer", keyId: "KEY", privateKey });
            expect(await apple.findDevice("00008110-000A1B2C3D4E5F6A")).toBeNull();
        } finally {
            spy.mockRestore();
        }
        // workerd refuses fetch called on any other object: "Illegal invocation".
        expect(receivers).toHaveLength(1);
        expect(receivers.every(self => self === undefined || self === globalThis)).toBe(true);
    });

    it("says why App Store Connect could not be reached", async () => {
        const { fetch } = scriptedFetch(new TypeError("Network connection lost."));
        const failure = await client(fetch)
            .readDevice("D1")
            .catch((error: unknown) => error);
        expect(failure).toMatchObject({
            kind: "transient",
            message: "App Store Connect could not be reached: Network connection lost.",
        });
    });

    it("reports other refusals as permanent with Apple's explanation and status, and never its token", async () => {
        const detail =
            "There are no current ios devices on this team matching the provided device IDs.";
        const { fetch, sent } = scriptedFetch(
            jsonResponse({ errors: [{ status: "409", title: "Conflict", detail }] }, 409),
            jsonResponse(
                {
                    errors: [
                        {
                            status: "401",
                            title: "Authentication credentials are missing or invalid.",
                        },
                    ],
                },
                401,
            ),
        );
        const apple = client(fetch);

        const refused = await apple.readDevice("D1").catch((error: unknown) => error);
        const unauthorized = await apple.readDevice("D1").catch((error: unknown) => error);

        expect(refused).toMatchObject({ kind: "permanent", status: 409, message: detail });
        expect(unauthorized).toMatchObject({
            kind: "permanent",
            status: 401,
            message: "Authentication credentials are missing or invalid.",
        });
        const token = sent[0]?.authorization?.replace(/^Bearer /, "") ?? "";
        for (const error of [refused, unauthorized] as Error[]) {
            expect(`${error.message} ${error.stack ?? ""}`).not.toContain(token);
        }
    });
});
