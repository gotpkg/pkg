import { TanStackDevtools } from "@tanstack/react-devtools";
import { TanStackRouterDevtoolsPanel } from "@tanstack/react-router-devtools";

/** TanStack's devtools. Loaded only by `vite dev` (see `src/routes/__root.tsx`). */
export default function Devtools() {
    return (
        <TanStackDevtools
            plugins={[{ name: "TanStack Router", render: <TanStackRouterDevtoolsPanel /> }]}
        />
    );
}
