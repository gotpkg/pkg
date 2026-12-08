// The Worker `tools/recover-account.ts` runs against the deployment's remote D1 database and R2
// bucket: it runs the operator recovery command with the arguments the request carries and answers
// with what it printed. It is never deployed.
import { parseStoreConfig } from "@gotpkg/store-core";

import { resendEmailSender } from "../src/email/resend";
import { recoveryCommand } from "../src/recovery";
import { workersStoreContext } from "../src/workers";

type RecoveryEnv = { D1: D1Database; R2: R2Bucket } & Record<string, unknown>;

export default {
    async fetch(request, env) {
        const variables = Object.fromEntries(
            Object.entries(env).filter(
                (entry): entry is [string, string] => typeof entry[1] === "string",
            ),
        );
        const config = parseStoreConfig(variables, "workers");
        if (config.private.email === null) {
            return Response.json({
                exitCode: 1,
                stdout: "",
                stderr: "STORE_RESEND_API_KEY and STORE_EMAIL_FROM are required.\n",
            });
        }
        const context = workersStoreContext({
            config,
            d1: env.D1,
            r2: env.R2,
            email: resendEmailSender({
                apiKey: config.private.email.resendApiKey,
                from: config.private.email.from,
            }),
            notifications: null,
        });
        const argv: string[] = await request.json();
        return Response.json(await recoveryCommand(context, argv));
    },
} satisfies ExportedHandler<RecoveryEnv>;
