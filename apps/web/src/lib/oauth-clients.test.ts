import { describe, expect, test } from "vitest";

import { oauthClientName } from "./oauth-clients";

describe("oauthClientName", () => {
    test("names pkg's two clients", () => {
        expect(oauthClientName("pkg-ios")).toBe("pkg on iPhone");
        expect(oauthClientName("pkg-cli")).toBe("pkg on the command line");
    });

    test("shows any other client by its identifier", () => {
        expect(oauthClientName("someone-else")).toBe("someone-else");
    });
});
