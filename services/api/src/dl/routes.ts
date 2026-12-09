import type { ServerContext } from "@gotpkg/server-core";

import { serveDownload } from "@gotpkg/server-core";
import { Hono } from "hono";

import { problemForError } from "../api/errors";
import { problem } from "../api/problem";

const PRIVATE = { "Cache-Control": "private, no-store" };

/**
 * The capability routes the iOS installer fetches: `/<token>/manifest.plist` and
 * `/<token>/app.ipa`, relative to where they are mounted (`/dl`). The token in the path is the
 * only credential; server-core validates it, the member and the artifact on every request,
 * including HEAD and conditional ones, and answers a file or a problem, never a redirect.
 * Nothing here logs a URL.
 */
export function createDownloads(context: ServerContext): Hono {
    const downloads = new Hono();
    for (const [path, file] of [
        ["/:token/manifest.plist", "manifest"],
        ["/:token/app.ipa", "ipa"],
    ] as const) {
        downloads.on(["GET", "HEAD"], path, c =>
            serveDownload(context, {
                token: c.req.param("token"),
                file,
                method: c.req.method === "HEAD" ? "HEAD" : "GET",
                range: file === "ipa" ? (c.req.header("Range") ?? null) : null,
                ifNoneMatch: c.req.header("If-None-Match") ?? null,
                ifRange: file === "ipa" ? (c.req.header("If-Range") ?? null) : null,
            }),
        );
    }
    downloads.all("*", () =>
        problem(
            404,
            "download.not-found",
            "The download link is not valid",
            "Nothing is served at this path.",
            PRIVATE,
        ),
    );
    downloads.onError(error => {
        const response = problemForError(error);
        response.headers.set("Cache-Control", PRIVATE["Cache-Control"]);
        return response;
    });
    return downloads;
}
