import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";

import { artifactFixture } from "../testing/fixtures";
import { BuildFacts } from "./build-facts";

afterEach(cleanup);

function fact(term: string): string | null | undefined {
    return screen.getByText(term, { selector: "dt" }).nextElementSibling?.textContent;
}

describe("BuildFacts", () => {
    test("lists what a member needs to decide on a build", () => {
        render(<BuildFacts artifact={artifactFixture()} />);

        expect(fact("Version")).toBe("1.4 (1765432100)");
        expect(fact("Requires")).toBe("iOS 17.0 or later");
        expect(fact("Runs on")).toBe("iPhone");
        expect(fact("Size")).toBe("48.3 MB");
        expect(fact("Signing")).toBe("Development");
        expect(fact("Profile expires")).toMatch(/Jun 1, 2027/);
        expect(fact("Published")).toMatch(/Dec 1, 2026/);
        expect(screen.getByText("Faster photo sync.")).toBeVisible();
    });

    test("warns about each compatibility change", () => {
        render(
            <BuildFacts
                artifact={artifactFixture({
                    compatibilityChanges: [
                        {
                            kind: "icloud-environment",
                            previous: ["Development"],
                            current: ["Production"],
                        },
                    ],
                })}
            />,
        );

        expect(screen.getByRole("note")).toHaveTextContent(
            "Data synced in the Development environment will not appear",
        );
    });

    test("lists the devices a build covers only when the API sends them", () => {
        const { rerender } = render(<BuildFacts artifact={artifactFixture()} />);
        expect(screen.queryByText(/Registered devices/)).toBeNull();

        rerender(
            <BuildFacts
                artifact={artifactFixture({ provisionedDevices: ["00008110-000A1B2C3D4E5F60"] })}
            />,
        );
        expect(screen.getByText(/Registered devices \(1\)/)).toBeVisible();
        expect(screen.getByText("00008110-000A1B2C3D4E5F60")).toBeInTheDocument();
    });
});
