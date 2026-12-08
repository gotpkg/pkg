import { describe, expect, test } from "vitest";

import { contentType, staticAssetPath } from "./static-files";

describe("staticAssetPath", () => {
    test("maps a built asset or a public file to its path in the client directory", () => {
        expect(staticAssetPath("/assets/index-Bx12.js")).toBe("assets/index-Bx12.js");
        expect(staticAssetPath("/assets/_member-BdV5HSdF.js")).toBe("assets/_member-BdV5HSdF.js");
        expect(staticAssetPath("/favicon.svg")).toBe("favicon.svg");
    });

    test("leaves pages, traversal and encoded separators to the page handler", () => {
        for (const pathname of [
            "/",
            "/apps/abc",
            "/assets/../server/server.js",
            "/assets/%2e%2e/server.js",
            "/assets/a%2Fb.js",
            "/assets/",
            "/.well-known/x",
            "/assets/.hidden.js",
        ]) {
            expect(staticAssetPath(pathname), pathname).toBeUndefined();
        }
    });
});

describe("contentType", () => {
    test("names the types the build writes", () => {
        expect(contentType("assets/x.js")).toBe("text/javascript; charset=utf-8");
        expect(contentType("assets/x.css")).toBe("text/css; charset=utf-8");
        expect(contentType("favicon.svg")).toBe("image/svg+xml");
        expect(contentType("assets/font.woff2")).toBe("font/woff2");
        expect(contentType("unknown.bin")).toBe("application/octet-stream");
    });
});
