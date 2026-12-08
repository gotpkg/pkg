import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { type PageHandler, startStoreServer } from "./server";

// The build lays out dist/ as main.js beside drizzle/ (the API's migrations) and web/ (the web
// app's Node build), as the image copies it.
const here = dirname(fileURLToPath(import.meta.url));

async function main(): Promise<void> {
    const pages = await loadPages(join(here, "web", "server", "server.js"));
    const server = await startStoreServer({
        env: process.env,
        migrations: join(here, "drizzle"),
        pages,
    });
    console.log(`pkg store listening on port ${server.url.port}`);

    let stopping = false;
    const stop = () => {
        if (stopping) process.exit(1);
        stopping = true;
        server.stop().then(
            () => process.exit(0),
            error => {
                console.error("Stopping failed:", error);
                process.exit(1);
            },
        );
    };
    process.on("SIGTERM", stop);
    process.on("SIGINT", stop);
}

async function loadPages(path: string): Promise<PageHandler | undefined> {
    if (!existsSync(path)) {
        console.warn("This build contains no web app: serving /api and /dl only.");
        return undefined;
    }
    // Loaded from beside this bundle rather than bundled into it: the web build finds its static
    // files relative to its own module URL.
    const module: unknown = await import(pathToFileURL(path).href);
    if (
        typeof module !== "object" ||
        module === null ||
        !("handlePage" in module) ||
        typeof module.handlePage !== "function"
    ) {
        throw new Error(`${path} does not export handlePage.`);
    }
    return module.handlePage as PageHandler;
}

main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
});
