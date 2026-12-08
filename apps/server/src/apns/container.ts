import { serve } from "@remix-run/node-fetch-server";

import { parseContainerConfig } from "./container-config";
import { createContainerHandler } from "./container-handler";
import { createApnsSender } from "./sender";

/** The APNs Container's process: the private sender interface on PORT until SIGTERM. */
async function main(): Promise<void> {
    const config = parseContainerConfig(process.env);
    const sender = createApnsSender({ credentials: config.credentials, topic: config.topic });
    const server = await serve({
        fetch: createContainerHandler({ sender, secret: config.secret }),
        port: config.port,
    });
    console.log(`APNs sender listening on port ${server.port}`);

    const stop = async () => {
        await server.stop();
        await sender.close();
    };
    process.once("SIGTERM", () => void stop());
    process.once("SIGINT", () => void stop());
}

main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
});
