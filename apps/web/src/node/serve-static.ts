import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";

import { contentType, staticAssetPath } from "./static-files";

// Beside the built entry.mjs, which bundles this module: dist/node/server/ → dist/node/client/.
const CLIENT_DIRECTORY = new URL("../client/", import.meta.url);

/** A built static file for GET or HEAD, or undefined when the request is for a page. */
export async function serveStaticFile(request: Request): Promise<Response | undefined> {
    if (request.method !== "GET" && request.method !== "HEAD") {
        return undefined;
    }
    const path = staticAssetPath(new URL(request.url).pathname);
    if (path === undefined) {
        return undefined;
    }
    const file = new URL(path, CLIENT_DIRECTORY);
    const info = await stat(file).catch(() => undefined);
    if (info === undefined || !info.isFile()) {
        return undefined;
    }
    const headers = {
        "content-type": contentType(path),
        "content-length": String(info.size),
        // Built assets carry a content hash in their names; public files may change.
        "cache-control": path.startsWith("assets/")
            ? "public, max-age=31536000, immutable"
            : "public, max-age=3600",
        "x-content-type-options": "nosniff",
    };
    const body =
        request.method === "HEAD"
            ? null
            : (Readable.toWeb(createReadStream(file)) as ReadableStream<Uint8Array>);
    return new Response(body, { headers });
}
