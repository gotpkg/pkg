import { describe, expect, it } from "vitest";

import { testContext } from "../../test/context";
import { seedMember } from "../../test/members";
import { removeMember } from "../membership/removal";
import {
    authenticateAutomationCredential,
    createAutomationCredential,
    listAutomationCredentials,
    revokeAutomationCredential,
} from "./automation";

const day = 24 * 60 * 60 * 1000;

describe("automation credentials", () => {
    it("issues a pkgp_ secret shown once, stores only its hash and authenticates it", async () => {
        const context = await testContext();
        const admin = await seedMember(context, "admin@example.com", "administrator");
        const issued = await createAutomationCredential(context, admin, {
            name: " CI ",
            expiresInDays: 30,
        });
        expect(issued.secret).toMatch(/^pkgp_[A-Za-z0-9_-]{43}$/);
        expect(issued.credential).toMatchObject({
            name: "CI",
            scopes: ["publishing"],
            appIds: null,
            prefix: issued.secret.slice(0, 12),
            expiresAt: new Date(context.clock.now().getTime() + 30 * day),
            lastUsedAt: null,
            revokedAt: null,
        });
        const caller = await authenticateAutomationCredential(context, issued.secret);
        expect(caller).toEqual({
            id: issued.credential.id,
            appIds: null,
            createdBy: admin.memberId,
        });
        const listed = await listAutomationCredentials(context, admin, {});
        expect(listed.items[0]?.lastUsedAt).toEqual(context.clock.now());
        expect(JSON.stringify(listed)).not.toContain(issued.secret.slice(12));
    });

    it("stops authenticating after revocation, expiry, or its creator's removal", async () => {
        const context = await testContext();
        const admin = await seedMember(context, "admin@example.com", "administrator");
        const other = await seedMember(context, "other@example.com", "administrator");
        const revoked = await createAutomationCredential(context, admin, { name: "a" });
        await revokeAutomationCredential(context, admin, revoked.credential.id);
        const expiring = await createAutomationCredential(context, admin, {
            name: "b",
            expiresInDays: 1,
        });
        const orphaned = await createAutomationCredential(context, other, { name: "c" });
        await removeMember(context, admin, "other@example.com");
        context.clock.advance(day);
        for (const secret of [revoked.secret, expiring.secret, orphaned.secret, "pkgp_unknown"]) {
            await expect(authenticateAutomationCredential(context, secret)).rejects.toMatchObject({
                code: "automation.credential-invalid",
            });
        }
    });

    it("is managed by administrators only, for apps that exist", async () => {
        const context = await testContext();
        const admin = await seedMember(context, "admin@example.com", "administrator");
        const member = await seedMember(context, "member@example.com");
        await expect(
            createAutomationCredential(context, member, { name: "x" }),
        ).rejects.toMatchObject({
            code: "auth.forbidden",
        });
        await expect(
            createAutomationCredential(context, admin, { name: "x", appIds: ["app_missing"] }),
        ).rejects.toMatchObject({
            code: "app.not-found",
        });
        await expect(
            createAutomationCredential(context, admin, { name: "x", expiresInDays: 400 }),
        ).rejects.toMatchObject({
            code: "request.invalid",
        });
        await expect(revokeAutomationCredential(context, admin, "nope")).rejects.toMatchObject({
            code: "automation.not-found",
        });
    });
});
