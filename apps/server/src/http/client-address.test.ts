import { describe, expect, it } from "vitest";

import { createClientAddressResolver } from "./client-address";

const forwardedFor = (value: string) => new Headers({ "x-forwarded-for": value });

describe("createClientAddressResolver", () => {
    it("uses the connection's address when no proxy is trusted", () => {
        const resolve = createClientAddressResolver([]);

        expect(resolve("203.0.113.9", forwardedFor("198.51.100.1"))).toBe("203.0.113.9");
    });

    it("ignores forwarded addresses from a peer that is not a trusted proxy", () => {
        const resolve = createClientAddressResolver(["10.0.0.2"]);

        expect(resolve("203.0.113.9", forwardedFor("198.51.100.1"))).toBe("203.0.113.9");
    });

    it("takes the nearest untrusted forwarded address behind trusted proxies", () => {
        const resolve = createClientAddressResolver(["172.16.0.0/12", "10.0.0.2"]);

        expect(resolve("172.18.0.3", forwardedFor("198.51.100.1, 203.0.113.7, 10.0.0.2"))).toBe(
            "203.0.113.7",
        );
    });

    it("matches IPv4 peers that arrive as IPv4-mapped IPv6 addresses", () => {
        const resolve = createClientAddressResolver(["172.16.0.0/12"]);

        expect(resolve("::ffff:172.18.0.3", forwardedFor("198.51.100.1"))).toBe("198.51.100.1");
    });

    it("trusts IPv6 proxies and ranges", () => {
        const resolve = createClientAddressResolver(["fd00::/8"]);

        expect(resolve("fd00::5", forwardedFor("2001:db8::1"))).toBe("2001:db8::1");
    });

    it("falls back to the trusted proxy itself when it forwarded nothing usable", () => {
        const resolve = createClientAddressResolver(["10.0.0.2"]);

        expect(resolve("10.0.0.2", new Headers())).toBe("10.0.0.2");
        expect(resolve("10.0.0.2", forwardedFor("not-an-address"))).toBe("10.0.0.2");
    });
});
