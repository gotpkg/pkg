import { useHydrated } from "@tanstack/react-router";

import { formatTimestamp } from "../lib/format";

/**
 * A timestamp in the reader's time zone. The server cannot know that zone, so it renders UTC and
 * says so; once hydrated, the browser renders local time. Both renders of the hydration pass agree.
 */
export function Time({ value, dateOnly = false }: { value: string; dateOnly?: boolean }) {
    const hydrated = useHydrated();
    return (
        <time dateTime={value}>
            {formatTimestamp(value, { dateOnly, ...(hydrated ? {} : { timeZone: "UTC" }) })}
        </time>
    );
}
