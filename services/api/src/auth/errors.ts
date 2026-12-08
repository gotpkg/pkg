import { isStoreError } from "@gotpkg/store-core";
import { APIError } from "better-auth/api";

/**
 * Better Auth endpoints answer with Better Auth's error body (`{ code, message }`). A refusal
 * from store-core keeps its stable code and its own status there.
 */
export async function withStoreErrors<T>(work: () => Promise<T>): Promise<T> {
    try {
        return await work();
    } catch (error) {
        if (isStoreError(error)) {
            const body = { code: error.code, message: error.message };
            throw new APIError("BAD_REQUEST", body, undefined, error.status);
        }
        throw error;
    }
}
