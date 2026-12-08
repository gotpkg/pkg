import { describe, expect, it } from "vitest";

import { CookieJar } from "./cookie-jar";

describe("CookieJar", () => {
    it("carries the request's cookies", () => {
        expect(new CookieJar("a=1; b=two=2").header()).toBe("a=1; b=two=2");
    });

    it("has no header without cookies", () => {
        expect(new CookieJar(null).header()).toBeNull();
        expect(new CookieJar("").header()).toBeNull();
    });

    it("adds and replaces cookies the API sets", () => {
        const jar = new CookieJar("session=old; theme=dark");
        jar.apply("session=new; Path=/; HttpOnly; Secure; SameSite=Lax");
        jar.apply("two_factor=pending; Max-Age=600; Path=/");
        expect(jar.header()).toBe("session=new; theme=dark; two_factor=pending");
    });

    it("deletes a cookie the API expires, by Max-Age or by date", () => {
        const now = new Date("2026-12-08T12:00:00Z");
        const jar = new CookieJar("session=s; two_factor=t; kept=k");
        jar.apply("session=; Max-Age=0; Path=/", now);
        jar.apply("two_factor=; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/", now);
        jar.apply("kept=k2; Expires=Fri, 01 Jan 2027 00:00:00 GMT", now);
        expect(jar.header()).toBe("kept=k2");
    });

    it("ignores a malformed Set-Cookie value", () => {
        const jar = new CookieJar("a=1");
        jar.apply("no-equals-sign");
        jar.apply("=value");
        expect(jar.header()).toBe("a=1");
    });
});
