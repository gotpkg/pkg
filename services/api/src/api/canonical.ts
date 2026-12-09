import type { Auth } from "../auth/auth";

import { ownDocument } from "./document";
import { canonicalDocument, OpenApiDocument } from "./openapi";

const METHODS = new Set(["get", "put", "post", "delete", "patch"]);

/**
 * The canonical document: openapi.json merged with the Better Auth endpoints the server offers,
 * under /auth. Better Auth labels each of its operations with a `bearerAuth` scheme the server does
 * not accept; its endpoints take the session cookie when they need one and check it themselves,
 * so each says that (`[{}, { session: [] }]`), and Better Auth's own schemes are dropped. Its
 * model schemas also use `type: "json"` for free-form columns, which is not a JSON Schema type and
 * stops strict generators; such a property becomes `{}` (any JSON value).
 */
export async function buildCanonicalDocument(auth: Auth): Promise<OpenApiDocument> {
    const generated = OpenApiDocument.parse(await auth.api.generateOpenAPISchema());
    const normalized = OpenApiDocument.parse(withoutJsonType(withServerSecurity(generated)));
    return canonicalDocument(OpenApiDocument.parse(ownDocument), normalized, "/auth");
}

function withServerSecurity(document: OpenApiDocument): OpenApiDocument {
    const paths: Record<string, Record<string, unknown>> = {};
    for (const [path, item] of Object.entries(document.paths ?? {})) {
        paths[path] = Object.fromEntries(
            Object.entries(item).map(([method, operation]) => [
                method,
                METHODS.has(method) && typeof operation === "object" && operation !== null
                    ? { ...operation, security: [{}, { session: [] }] }
                    : operation,
            ]),
        );
    }
    const { securitySchemes: _schemes, ...components } = document.components ?? {};
    return { ...document, security: undefined, paths, components };
}

function withoutJsonType(value: unknown): unknown {
    if (Array.isArray(value)) {
        return value.map(withoutJsonType);
    }
    if (typeof value !== "object" || value === null) {
        return value;
    }
    const entries = Object.entries(value).filter(
        ([key, item]) => !(key === "type" && item === "json"),
    );
    return Object.fromEntries(entries.map(([key, item]) => [key, withoutJsonType(item)]));
}
