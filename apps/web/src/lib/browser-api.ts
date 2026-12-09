import { type Client, createClient } from "../api/generated/client";

/** The API from an island: same-origin requests with the browser's own session cookie. */
export function browserApi(): Client {
    return createClient({ baseUrl: new URL("/api", location.origin).href });
}
