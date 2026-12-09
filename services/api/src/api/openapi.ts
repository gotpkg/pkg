import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

/**
 * The parts of an OpenAPI 3.1 document the merge reads; everything else passes through. Both
 * inputs are data from outside the type system (a JSON file, Better Auth's generator), so they are
 * parsed with it before the merge.
 */
export const OpenApiDocument = z.looseObject({
    openapi: z.string(),
    info: z.looseObject({}),
    servers: z.array(z.unknown()).optional(),
    security: z.array(z.record(z.string(), z.array(z.string()))).optional(),
    tags: z.array(z.looseObject({ name: z.string() })).optional(),
    paths: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
    components: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
});

export type OpenApiDocument = z.infer<typeof OpenApiDocument>;

const METHODS = new Set(["get", "put", "post", "delete", "options", "head", "patch", "trace"]);

/** The two documents disagree, so neither can be merged into the other without losing a meaning. */
export class OpenApiMergeError extends Error {
    override name = "OpenApiMergeError";
}

/**
 * The canonical document: `own` (openapi.json, the operations this server implements) plus Better
 * Auth's generated document with its paths under `authPrefix`. Its document-wide security moves
 * onto each of its operations, so `own`'s default security keeps applying only to `own`'s. A
 * path, operation id or component both documents define stops the merge unless both define it
 * identically.
 */
export function canonicalDocument(
    own: OpenApiDocument,
    auth: OpenApiDocument,
    authPrefix: string,
): OpenApiDocument {
    const paths: Record<string, Record<string, unknown>> = { ...own.paths };
    const operationIds = new Set(operationIdsOf(own));
    for (const [path, item] of Object.entries(auth.paths ?? {})) {
        const prefixed = `${authPrefix}${path}`;
        if (prefixed in paths) {
            throw new OpenApiMergeError(`Both documents define the path ${prefixed}`);
        }
        paths[prefixed] = withSecurity(item, auth.security, operationIds);
    }
    return {
        ...own,
        paths,
        tags: mergeTags(own.tags, auth.tags),
        components: mergeComponents(own.components ?? {}, auth.components ?? {}),
    };
}

function operationIdsOf(document: OpenApiDocument): string[] {
    return Object.values(document.paths ?? {}).flatMap(item =>
        Object.entries(item).flatMap(([method, operation]) =>
            METHODS.has(method) ? (operationIdOf(operation) ?? []) : [],
        ),
    );
}

function operationIdOf(operation: unknown): string | undefined {
    const id =
        typeof operation === "object" && operation !== null && "operationId" in operation
            ? operation.operationId
            : undefined;
    return typeof id === "string" ? id : undefined;
}

function withSecurity(
    item: Record<string, unknown>,
    security: OpenApiDocument["security"],
    operationIds: Set<string>,
): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(item)) {
        if (!METHODS.has(key) || typeof value !== "object" || value === null) {
            result[key] = value;
            continue;
        }
        const id = operationIdOf(value);
        if (id !== undefined) {
            if (operationIds.has(id)) {
                throw new OpenApiMergeError(`Both documents define the operation ${id}`);
            }
            operationIds.add(id);
        }
        result[key] =
            "security" in value || security === undefined ? value : { ...value, security };
    }
    return result;
}

function mergeTags(
    own: OpenApiDocument["tags"],
    auth: OpenApiDocument["tags"],
): OpenApiDocument["tags"] {
    const tags = [...(own ?? [])];
    for (const tag of auth ?? []) {
        if (!tags.some(existing => existing.name === tag.name)) {
            tags.push(tag);
        }
    }
    return tags.length === 0 ? undefined : tags;
}

function mergeComponents(
    own: Record<string, Record<string, unknown>>,
    auth: Record<string, Record<string, unknown>>,
): Record<string, Record<string, unknown>> {
    const merged: Record<string, Record<string, unknown>> = { ...own };
    for (const [kind, entries] of Object.entries(auth)) {
        const target = { ...merged[kind] };
        for (const [name, definition] of Object.entries(entries)) {
            if (name in target && !isDeepStrictEqual(target[name], definition)) {
                throw new OpenApiMergeError(
                    `Both documents define components.${kind}.${name}, differently`,
                );
            }
            target[name] = definition;
        }
        merged[kind] = target;
    }
    return merged;
}
