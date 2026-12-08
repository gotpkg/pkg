import { useSyncExternalStore } from "react";

const subscribe = () => () => {};

/**
 * False in the server's render and while the island hydrates, true once it has. An island's
 * buttons stay disabled until then: a press before hydration would do nothing.
 */
export function useHydrated(): boolean {
    return useSyncExternalStore(
        subscribe,
        () => true,
        () => false,
    );
}
