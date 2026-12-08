import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";

import type { InstallationGrant } from "../api/generated";
import { InstallRequest } from "./install-request";

afterEach(cleanup);

const grant = {
    artifactId: "artifact-1",
    itmsServicesUrl:
        "itms-services://?action=download-manifest&url=https%3A%2F%2Fstore.example%2Fdl%2Ftoken%2Fmanifest.plist",
    manifestUrl: "https://store.example/dl/token/manifest.plist",
    expiresAt: "2099-01-01T00:00:00.000Z",
};

describe("InstallRequest", () => {
    test("hands the grant to iOS and reports a request, never an installation", async () => {
        const handOff = vi.fn<(url: string) => void>();
        const requestGrant = vi.fn<() => Promise<InstallationGrant>>().mockResolvedValue(grant);
        const { container } = render(
            <InstallRequest appName="Boxie" requestGrant={requestGrant} handOff={handOff} />,
        );

        await userEvent.click(screen.getByRole("button", { name: "Request installation" }));

        expect(requestGrant).toHaveBeenCalledOnce();
        expect(handOff).toHaveBeenCalledWith(grant.itmsServicesUrl);
        expect(
            await screen.findByRole("heading", { name: "Installation requested" }),
        ).toBeVisible();
        expect(screen.getByRole("link", { name: "Install again" })).toHaveAttribute(
            "href",
            grant.itmsServicesUrl,
        );
        expect(container.textContent).not.toMatch(/\binstalled\b/i);
    });

    test("explains how to recover when nothing happens or iOS refuses", async () => {
        render(
            <InstallRequest
                appName="Boxie"
                requestGrant={vi.fn<() => Promise<InstallationGrant>>().mockResolvedValue(grant)}
                handOff={vi.fn<(url: string) => void>()}
            />,
        );

        await userEvent.click(screen.getByRole("button", { name: "Request installation" }));

        expect(await screen.findByText(/open this page in Safari on the iPhone/i)).toBeVisible();
        expect(screen.getByText(/does not cover this iPhone/i)).toBeVisible();
        expect(screen.getByText(/copy already on the iPhone stays as it is/i)).toBeVisible();
    });

    test("offers a new request once the link has expired", async () => {
        render(
            <InstallRequest
                appName="Boxie"
                requestGrant={vi
                    .fn<() => Promise<InstallationGrant>>()
                    .mockResolvedValue({ ...grant, expiresAt: "2000-01-01T00:00:00.000Z" })}
                handOff={vi.fn<(url: string) => void>()}
            />,
        );

        await userEvent.click(screen.getByRole("button", { name: "Request installation" }));

        expect(await screen.findByText(/This installation link expired/)).toBeVisible();
        expect(screen.queryByRole("link", { name: "Install again" })).toBeNull();
        expect(screen.getByRole("button", { name: "Request installation" })).toBeEnabled();
    });

    test("shows why the store refused the request", async () => {
        render(
            <InstallRequest
                appName="Boxie"
                requestGrant={vi.fn<() => Promise<InstallationGrant>>().mockRejectedValue({
                    status: 409,
                    code: "artifact.withdrawn",
                    title: "Withdrawn",
                    detail: "This build was withdrawn.",
                })}
                handOff={vi.fn<(url: string) => void>()}
            />,
        );

        await userEvent.click(screen.getByRole("button", { name: "Request installation" }));

        expect(await screen.findByRole("alert")).toHaveTextContent("This build was withdrawn.");
    });
});
