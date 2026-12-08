import type { QueryClient } from "@tanstack/react-query";

import type { Me } from "../api/generated";
import { getMeOptions } from "../api/generated/@tanstack/react-query.gen";
import type { Client } from "../api/generated/client";
import { hasProblemCode, hasStatus } from "./problems";

/** The signed-in member, or null for a visitor without a session or a disabled account. */
export async function currentMember(context: {
    queryClient: QueryClient;
    api: Client;
}): Promise<Me | null> {
    try {
        return await context.queryClient.fetchQuery(getMeOptions({ client: context.api }));
    } catch (error) {
        if (hasStatus(error, 401) || hasProblemCode(error, "member.inactive")) {
            return null;
        }
        throw error;
    }
}
