import { z } from "zod";

import ownDocument from "../../openapi.json" with { type: "json" };

const Security = z.array(z.record(z.string(), z.array(z.string())));

/** An operation's `security`: alternatives, each a scheme with its required role names. */
export type SecurityRequirements = z.infer<typeof Security>;
const Operation = z.looseObject({ operationId: z.string(), security: Security.optional() });

/** The `security` openapi.json gives an operation, for the routes registered by hand. */
export function operationSecurity(operationId: string): SecurityRequirements {
    for (const item of Object.values(ownDocument.paths)) {
        for (const value of Object.values(item)) {
            const operation = Operation.safeParse(value);
            if (operation.success && operation.data.operationId === operationId) {
                return operation.data.security ?? Security.parse(ownDocument.security);
            }
        }
    }
    throw new Error(`openapi.json has no operation ${operationId}`);
}

export { ownDocument };
