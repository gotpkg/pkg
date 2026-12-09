import { isServerError } from "@gotpkg/server-core";
import { HTTPException } from "hono/http-exception";

import { RequestValidationError, ResponseValidationError } from "./generated/hono.gen";
import { problem, problemBody } from "./problem";

/**
 * Turns anything a route throws into a problem response: server-core refusals keep their code,
 * status and headers (such as Content-Range on 416); requests the document rejects become
 * `request.malformed` (or `request.unsupported-media-type`) without echoing what was sent; Hono's
 * own refusals keep their status; anything else is a 500 that names no internals.
 */
export function problemForError(error: unknown): Response {
    if (isServerError(error)) {
        return problem(error.status, error.code, error.title, error.message, error.headers);
    }
    if (error instanceof RequestValidationError) {
        const code = error.status === 415 ? "request.unsupported-media-type" : "request.malformed";
        const title = error.status === 415 ? "Unsupported Media Type" : "Bad Request";
        const body = {
            ...problemBody(
                error.status,
                code,
                title,
                `The request's ${error.target} does not match the API description.`,
            ),
            target: error.target,
            issues: error.issues,
        };
        return new Response(JSON.stringify(body), {
            status: error.status,
            headers: { "Content-Type": "application/problem+json" },
        });
    }
    if (error instanceof HTTPException && error.status < 500) {
        // Hono's csrf() is the only middleware here that refuses with 403.
        return error.status === 403
            ? problem(
                  403,
                  "auth.cross-origin",
                  "Forbidden",
                  "Cross-origin requests are not accepted.",
              )
            : problem(error.status, "request.malformed", "Bad Request", "The request was refused.");
    }
    if (error instanceof ResponseValidationError) {
        // The handler broke the document; the issues name fields, never values.
        console.error(`response does not match openapi.json: ${JSON.stringify(error.issues)}`);
    } else {
        console.error(error instanceof Error ? `${error.name}: ${error.message}` : "Unknown error");
    }
    return problem(
        500,
        "server.error",
        "Internal Server Error",
        "The server could not complete the request.",
    );
}
