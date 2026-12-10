import { createServer, type IncomingHttpHeaders, type Server } from "node:http";

import { expect, test } from "./support/fixtures";

// Outbound webhook endpoints for administrators (README "Administration"). The endpoint is a small
// receiver this file starts on the loopback address, which the server accepts over http: for local
// development.

test.describe.configure({ mode: "serial" });

test.use({
    storageState: async ({}, use, testInfo) => use(testInfo.project.metadata.adminState as string),
});

let receiver: Server;
let endpointUrl = "";
const received: IncomingHttpHeaders[] = [];

test.beforeAll(async () => {
    receiver = createServer((request, response) => {
        received.push(request.headers);
        request.resume();
        request.on("end", () => response.writeHead(204).end());
    });
    const { promise, resolve } = Promise.withResolvers<void>();
    receiver.listen(0, "127.0.0.1", resolve);
    await promise;
    const address = receiver.address();
    if (typeof address !== "object" || address === null) {
        throw new Error("The receiver has no port.");
    }
    endpointUrl = `http://127.0.0.1:${address.port}/pkg-webhooks`;
});

test.afterAll(async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    receiver.close(() => resolve());
    await promise;
});

test("an endpoint's secret shows once, a test reaches it, and it can be disabled, rotated and deleted", async ({
    page,
}) => {
    await page.goto("/settings/webhooks");
    const settings = page.getByRole("navigation", { name: "Settings" });
    await expect(settings.getByRole("link", { name: "Webhooks" })).toHaveAttribute(
        "aria-current",
        "page",
    );
    const form = page.getByRole("form", { name: "Add an endpoint" });
    await form.getByLabel("URL").fill(endpointUrl);
    await form.getByRole("checkbox", { name: /reprovision\.needed/ }).check();
    await form.getByLabel("Description").fill("pkg server resign on Ada’s Mac");
    await form.getByRole("button", { name: "Add endpoint" }).click();

    const issued = page.getByRole("status").filter({ hasText: "shown only once" });
    await expect(issued).toContainText("PKG_SERVER_WEBHOOK_SECRET");
    await expect(issued).toContainText("pkg server resign");
    const secret = (await issued
        .locator("code")
        .filter({ hasText: /^pkgw_/ })
        .textContent())!;
    const endpoint = page.getByRole("listitem").filter({ hasText: endpointUrl });
    await expect(endpoint).toContainText("reprovision.needed");
    await expect(endpoint).toContainText("pkg server resign on Ada’s Mac");
    const prefix = (await endpoint
        .locator("code")
        .filter({ hasText: /…$/ })
        .textContent())!.replace(/…$/, "");
    expect(secret.startsWith(prefix)).toBe(true);
    expect(prefix.length).toBeLessThan(secret.length);

    // Afterwards only the prefix is shown.
    await page.reload();
    await expect(endpoint).toBeVisible();
    expect(await page.content()).not.toContain(secret);

    await endpoint.getByRole("button", { name: "Send test" }).click();
    await expect(endpoint.getByRole("status")).toHaveText(
        "The test was delivered. The endpoint answered 204.",
    );
    expect(received.map(headers => headers["pkg-webhook-event"])).toContain("webhook.test");

    await endpoint.getByRole("button", { name: "Edit" }).click();
    const edit = page.getByRole("dialog", { name: "Edit the endpoint" });
    await edit.getByRole("checkbox", { name: "device.enabled" }).check();
    await edit.getByLabel("Description").fill("");
    await edit.getByRole("button", { name: "Save" }).click();
    await expect(
        page.getByRole("status").filter({ hasText: "The endpoint was changed." }),
    ).toBeVisible();
    await expect(endpoint).toContainText("device.enabled, reprovision.needed");
    await expect(endpoint).not.toContainText("Ada’s Mac");

    await endpoint.getByRole("button", { name: "Disable" }).click();
    await expect(
        page.getByRole("status").filter({ hasText: "The endpoint was disabled." }),
    ).toBeVisible();
    await expect(endpoint).toContainText("Disabled");
    await expect(endpoint.getByRole("button", { name: "Enable" })).toBeVisible();

    await endpoint.getByRole("button", { name: "Rotate secret" }).click();
    const rotate = page.getByRole("dialog", { name: "Rotate this endpoint’s secret?" });
    await expect(rotate).toContainText("signed with the new secret only");
    await rotate.getByRole("button", { name: "Rotate secret" }).click();
    const rotated = page.getByRole("status").filter({ hasText: "shown only once" });
    const newSecret = (await rotated
        .locator("code")
        .filter({ hasText: /^pkgw_/ })
        .textContent())!;
    expect(newSecret).not.toBe(secret);

    await endpoint.getByRole("button", { name: "Delete" }).click();
    const remove = page.getByRole("dialog", { name: "Delete this endpoint?" });
    await expect(remove).toContainText("its queued deliveries are cancelled");
    await remove.getByRole("button", { name: "Delete" }).click();
    await expect(
        page.getByRole("status").filter({ hasText: "The endpoint was deleted." }),
    ).toBeVisible();
    await expect(page.getByRole("listitem").filter({ hasText: endpointUrl })).toHaveCount(0);
});

test("the secret of an endpoint with the longest URL the server accepts still shows once", async ({
    page,
}) => {
    const base = "https://hooks.example.com/";
    const longUrl = `${base}${"a/".repeat((2048 - base.length) / 2)}`;
    expect(longUrl).toHaveLength(2048);
    await page.goto("/settings/webhooks");
    const form = page.getByRole("form", { name: "Add an endpoint" });
    await form.getByLabel("URL").fill(longUrl);
    await form.getByRole("checkbox", { name: /reprovision\.needed/ }).check();
    await form.getByRole("button", { name: "Add endpoint" }).click();

    const issued = page.getByRole("status").filter({ hasText: "shown only once" });
    await expect(issued).toContainText(longUrl);
    await expect(issued.locator("code").filter({ hasText: /^pkgw_/ })).toHaveCount(1);

    const endpoint = page.getByRole("listitem").filter({ hasText: longUrl });
    await endpoint.getByRole("button", { name: "Delete" }).click();
    await page
        .getByRole("dialog", { name: "Delete this endpoint?" })
        .getByRole("button", { name: "Delete" })
        .click();
    await expect(page.getByRole("listitem").filter({ hasText: longUrl })).toHaveCount(0);
});

test("an endpoint the server can't use is refused with what it accepts", async ({ page }) => {
    await page.goto("/settings/webhooks");
    const form = page.getByRole("form", { name: "Add an endpoint" });
    await form.getByLabel("URL").fill("http://hooks.example.com/pkg");
    await form.getByRole("checkbox", { name: /device\.enrolled/ }).check();
    await form.getByRole("button", { name: "Add endpoint" }).click();
    await expect(form.getByLabel("URL")).toHaveAccessibleDescription(
        /Enter an https: URL, or an http: URL on localhost/,
    );

    await form.getByLabel("URL").fill(endpointUrl);
    await form.getByRole("checkbox", { name: /device\.enrolled/ }).uncheck();
    await form.getByRole("button", { name: "Add endpoint" }).click();
    await expect(form.getByText("Choose at least one of the events listed.")).toBeVisible();
    await expect(page.getByRole("listitem").filter({ hasText: endpointUrl })).toHaveCount(0);
});
