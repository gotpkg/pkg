import { integer } from "drizzle-orm/sqlite-core";

/** Milliseconds since the epoch, read as a Date. */
export function timestamp(name: string) {
    return integer(name, { mode: "timestamp_ms" });
}
