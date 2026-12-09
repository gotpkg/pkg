import type { DeviceResponseOptions } from "@gotpkg/server-core/testing";

import { buildDeviceResponse } from "@gotpkg/server-core/testing";
import { expect } from "vitest";

import type { SignedIn, TestServer } from "./server";

import { PKG_SERVER_ORIGIN } from "./harness";
import { expectStatus, json } from "./server";

let udids = 0;

/** A UDID in the modern form, different on every call. */
export function nextUdid(): string {
    udids += 1;
    return `00008110-${udids.toString(16).toUpperCase().padStart(16, "0")}`;
}

export type Enrollment = { id: string; profileUrl: string; expiresAt: string };

export type DeviceBody = {
    id: string;
    udid: string;
    label: string;
    name: string | null;
    model: string | null;
    osBuild: string | null;
    member: { memberId: string; name: string; email: string };
    registration: { state: string; detail: string | null; updatedAt: string };
    pkgStatus: string;
    missingApps: { appId: string; name: string }[] | null;
    enrolledAt: string;
    updatedAt: string;
};

export async function startEnrollment(
    member: SignedIn,
    returnTo?: "home" | "settings",
): Promise<Enrollment> {
    const response = await member.browser.post(
        "/api/me/device-enrollments",
        returnTo === undefined ? undefined : { returnTo },
    );
    expectStatus(response, 201);
    return json<Enrollment>(response);
}

/** The challenge in an enrollment's (unsigned) profile, as iOS reads it. */
export async function profileChallenge(member: SignedIn, enrollment: Enrollment): Promise<string> {
    const response = await member.browser.get(new URL(enrollment.profileUrl).pathname);
    expectStatus(response, 200);
    const profile = await response.text();
    const challenge = /<key>Challenge<\/key>\s*<string>([^<]+)<\/string>/.exec(profile)?.[1];
    if (challenge === undefined) {
        throw new Error("The enrollment profile holds no challenge");
    }
    return challenge;
}

/** What iOS Settings posts once the profile is installed: no session, the device's answer. */
export function answer(server: TestServer, body: Uint8Array): Promise<Response> {
    return server.anonymous().request("POST", "/api/device-enrollments/responses", {
        body: body.slice(),
        headers: { "Content-Type": "application/pkcs7-signature" },
    });
}

/** The page iOS opens in Safari after the answer, which must be a 301 to the server's origin. */
export function returnedTo(response: Response): string {
    expect(response.status).toBe(301);
    const location = response.headers.get("Location") ?? "";
    expect(location.startsWith(`${PKG_SERVER_ORIGIN}/`)).toBe(true);
    return location.slice(PKG_SERVER_ORIGIN.length);
}

/** Enrolls a device for the member through the profile, as Safari and Settings would. */
export async function enroll(
    server: TestServer,
    member: SignedIn,
    device: Omit<DeviceResponseOptions, "challenge"> = { udid: nextUdid() },
): Promise<string> {
    const enrollment = await startEnrollment(member);
    const challenge = await profileChallenge(member, enrollment);
    return returnedTo(await answer(server, buildDeviceResponse({ ...device, challenge })));
}

export async function myDevices(member: SignedIn): Promise<{ items: DeviceBody[]; limit: number }> {
    const response = await member.browser.get("/api/me/devices");
    expectStatus(response, 200);
    return json(response);
}
