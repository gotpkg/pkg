// The Worker `tools/recover-account.ts` runs against the deployment's remote D1 database, R2
// bucket and Email Service binding: it runs the operator recovery command with the arguments the
// request carries and answers with what it printed. It is never deployed.
import { parseServerConfig } from "@gotpkg/server-core";

import { cloudflareEmailSender } from "../src/email/cloudflare";
import { recoveryCommand } from "../src/recovery";
import { workersServerContext } from "../src/workers";

type RecoveryEnv = { D1: D1Database; R2: R2Bucket; EMAIL: SendEmail } & Record<string, unknown>;

export default {
    async fetch(request, env) {
        const variables = Object.fromEntries(
            Object.entries(env).filter(
                (entry): entry is [string, string] => typeof entry[1] === "string",
            ),
        );
        const config = parseServerConfig(variables, "workers");
        if (config.private.email === null) {
            return Response.json({
                exitCode: 1,
                stdout: "",
                stderr: "PKG_SERVER_EMAIL_FROM is required.\n",
            });
        }
        const context = workersServerContext({
            config,
            d1: env.D1,
            r2: env.R2,
            email: cloudflareEmailSender({ binding: env.EMAIL, from: config.private.email.from }),
            notifications: null,
        });
        const argv: string[] = await request.json();
        return Response.json(await recoveryCommand(context, argv));
    },
} satisfies ExportedHandler<RecoveryEnv>;
