import { isServerError } from "@gotpkg/server-core";
import { APIError } from "better-auth/api";

/**
 * Better Auth endpoints answer with Better Auth's error body (`{ code, message }`). A refusal
 * from server-core keeps its stable code and its own status there.
 */
export async function withServerErrors<T>(work: () => Promise<T>): Promise<T> {
    try {
        return await work();
    } catch (error) {
        if (isServerError(error)) {
            const body = { code: error.code, message: error.message };
            throw new APIError("BAD_REQUEST", body, undefined, error.status);
        }
        throw error;
    }
}
