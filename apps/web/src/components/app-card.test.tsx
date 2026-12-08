import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";

import { appFixture } from "../testing/fixtures";
import { AppSummary } from "./app-card";

afterEach(cleanup);

describe("AppSummary", () => {
    test("names the current build without claiming it is newer than the member's copy", () => {
        render(<AppSummary app={appFixture()} />);

        expect(screen.getByText("Boxie")).toBeVisible();
        expect(screen.getByText("1.4 (1765432100)")).toBeVisible();
        expect(screen.queryByText("Update available")).toBeNull();
    });

    test("shows an update only when the member's launch reports show an older build", () => {
        render(
            <AppSummary
                app={appFixture({
                    caller: {
                        lastRequest: null,
                        lastReport: {
                            version: "1.3",
                            build: "1",
                            lastSeenAt: "2026-12-02T00:00:00.000Z",
                        },
                        updateAvailable: true,
                    },
                })}
            />,
        );

        expect(screen.getByText("Update available")).toBeVisible();
    });

    test("says when an app has no build to install", () => {
        render(<AppSummary app={appFixture({ current: null })} />);

        expect(screen.getByText("No build available")).toBeVisible();
    });
});
