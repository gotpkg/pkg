import type { APIRoute } from "astro";

import { signOut } from "../api/generated";

/** Ends the browser session (the account settings' "Sign out"), then opens sign-in. */
export const POST: APIRoute = async ({ locals }) => {
    await signOut({ client: locals.api.client, body: {} });
    return new Response(null, { status: 303, headers: { location: "/sign-in" } });
};
