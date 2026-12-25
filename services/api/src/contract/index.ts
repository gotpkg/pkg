// The runtime-neutral contract suite. Each harness runs it against its own adapters: workerd with
// D1 and R2 here (workers.test.ts), Node with SQLite and a directory or S3 in apps/server. Every
// case starts from a fresh, empty server and talks to it only over HTTP, as clients do.
import { afterEach, describe } from "vitest";

import type { ContractHarness, ContractSetup, HarnessFactory } from "./harness";

import { authorizationCases } from "./cases/authorization";
import { catalogCases } from "./cases/catalog";
import { deviceCases } from "./cases/devices";
import { discoveryCases } from "./cases/discovery";
import { downloadCases } from "./cases/downloads";
import { groupCases } from "./cases/groups";
import { membershipCases } from "./cases/membership";
import { notificationCases } from "./cases/notifications";
import { oauthCases } from "./cases/oauth";
import { passwordCases } from "./cases/passwords";
import { presenceSchemeCases } from "./cases/presence-schemes";
import { provisioningCases } from "./cases/provisioning";
import { reprovisioningCases } from "./cases/reprovisioning";
import { signInCases } from "./cases/sign-in";
import { updateCases } from "./cases/updates";
import { uploadCases } from "./cases/uploads";
import { webhookCases } from "./cases/webhooks";
import { CONTRACT_LIMITS, PKG_SERVER_VARIABLES } from "./harness";
import { TestServer } from "./server";

export type { ContractHarness, ContractSetup, HarnessFactory } from "./harness";
export { PKG_SERVER_VARIABLES, CONTRACT_LIMITS } from "./harness";

/** Opens a fresh server for one case. */
export type OpenServer = (overrides?: Partial<Omit<ContractSetup, "now">>) => Promise<TestServer>;

export function contractSuite(name: string, factory: HarnessFactory): void {
    describe(name, () => {
        let harness: ContractHarness | undefined;
        const open: OpenServer = async (overrides = {}) => {
            harness = await factory({
                variables: { ...PKG_SERVER_VARIABLES, ...overrides.variables },
                limits: { ...CONTRACT_LIMITS, ...overrides.limits },
                now: new Date(),
                updateRateLimit: overrides.updateRateLimit ?? { windowMs: 60_000, max: 1000 },
                appleConfigured: overrides.appleConfigured ?? true,
            });
            return new TestServer(harness);
        };
        afterEach(async () => {
            await harness?.dispose();
            harness = undefined;
        });

        discoveryCases(open);
        membershipCases(open);
        signInCases(open);
        passwordCases(open);
        oauthCases(open);
        authorizationCases(open);
        catalogCases(open);
        groupCases(open);
        uploadCases(open);
        downloadCases(open);
        updateCases(open);
        notificationCases(open);
        deviceCases(open);
        provisioningCases(open);
        reprovisioningCases(open);
        presenceSchemeCases(open);
        webhookCases(open);
    });
}
