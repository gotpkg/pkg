import { type AppleDeveloper, AppleDeveloperError, type ServerConfig } from "@gotpkg/server-core";
import { z } from "zod";

import { type AppleHttp, appleJson, appleList, appleRequest } from "./http";
import {
    bundleIdResource,
    certificateResource,
    deviceResource,
    profileResource,
    profileSummaryResource,
} from "./resources";
import { type AppStoreConnectKey, appStoreConnectToken } from "./token";

export interface AppStoreConnectOptions extends AppStoreConnectKey {
    /** Defaults to the global fetch; tests pass their own. */
    readonly fetch?: typeof globalThis.fetch;
    readonly now?: () => Date;
}

/** A list's path with its filters, asking for Apple's largest page. */
const query = (path: string, parameters: Record<string, string>) =>
    `${path}?${new URLSearchParams({ ...parameters, limit: "200" }).toString()}`;

const single = <T>(resource: z.ZodType<T>) => z.object({ data: resource });

/**
 * The operator's Apple developer team through App Store Connect's API, with a key that may manage
 * devices and profiles. It never signs code.
 */
export function appStoreConnectClient({
    fetch = globalThis.fetch,
    now = () => new Date(),
    ...key
}: AppStoreConnectOptions): AppleDeveloper {
    const http: AppleHttp = { fetch, token: appStoreConnectToken(key, now) };
    const device = async (method: "GET" | "PATCH", id: string, body?: unknown) => {
        const path = `/v1/devices/${encodeURIComponent(id)}`;
        const response = await appleRequest(http, { method, path, body });
        return (await appleJson(response, single(deviceResource))).data;
    };
    return {
        async findDevice(udid) {
            const found = await appleList(
                http,
                query("/v1/devices", { "filter[udid]": udid }),
                deviceResource,
            );
            return (
                found.find(candidate => candidate.udid.toUpperCase() === udid.toUpperCase()) ?? null
            );
        },
        async registerDevice({ udid, name }) {
            const body = { data: { type: "devices", attributes: { name, udid, platform: "IOS" } } };
            const response = await appleRequest(http, {
                method: "POST",
                path: "/v1/devices",
                body,
            });
            return (await appleJson(response, single(deviceResource))).data;
        },
        readDevice: id => device("GET", id),
        enableDevice: id =>
            device("PATCH", id, {
                data: { type: "devices", id, attributes: { status: "ENABLED" } },
            }),
        listEnabledDevices: () =>
            appleList(
                http,
                query("/v1/devices", { "filter[status]": "ENABLED", "filter[platform]": "IOS" }),
                deviceResource,
            ),
        async findBundleId(identifier) {
            const path = query("/v1/bundleIds", { "filter[identifier]": identifier });
            const found = await appleList(http, path, bundleIdResource);
            const exact = found.find(candidate => candidate.attributes.identifier === identifier);
            return exact ? { id: exact.id } : null;
        },
        listCertificates: () => appleList(http, query("/v1/certificates", {}), certificateResource),
        async listProfiles(name) {
            const path = query("/v1/profiles", { "filter[name]": name });
            const found = await appleList(http, path, profileSummaryResource);
            return found.filter(profile => profile.name === name);
        },
        async deleteProfile(id) {
            const path = `/v1/profiles/${encodeURIComponent(id)}`;
            try {
                await appleRequest(http, { method: "DELETE", path });
            } catch (error) {
                // Another run deleted it first: what was asked holds.
                if (!(error instanceof AppleDeveloperError && error.status === 404)) throw error;
            }
        },
        async createProfile(profile) {
            const body = {
                data: {
                    type: "profiles",
                    attributes: { name: profile.name, profileType: profile.profileType },
                    relationships: {
                        bundleId: { data: { type: "bundleIds", id: profile.bundleIdId } },
                        certificates: {
                            data: profile.certificateIds.map(id => ({ type: "certificates", id })),
                        },
                        devices: { data: profile.deviceIds.map(id => ({ type: "devices", id })) },
                    },
                },
            };
            const response = await appleRequest(http, {
                method: "POST",
                path: "/v1/profiles",
                body,
            });
            return (await appleJson(response, single(profileResource))).data;
        },
    };
}

/** App Store Connect for the server's key, or null when it has none. */
export function configuredAppleDeveloper(config: ServerConfig): AppleDeveloper | null {
    const key = config.private.appStoreConnect;
    return key === null ? null : appStoreConnectClient(key);
}
