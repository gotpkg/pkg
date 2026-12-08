import type { App } from "../api/generated";
import { formatVersion } from "../lib/format";
import { AppArtwork } from "./app-artwork";

/** An app's line in the catalog. */
export function AppSummary({ app }: { app: App }) {
    return (
        <div className="flex items-center gap-4">
            <AppArtwork name={app.name} artworkUrl={app.artworkUrl} />
            <div className="flex min-w-0 flex-col">
                <span className="font-semibold">{app.name}</span>
                <span className="text-sm text-ink-muted">
                    {app.current === null ? "No build available" : formatVersion(app.current)}
                </span>
            </div>
            {app.caller.updateAvailable ? (
                <span className="ml-auto rounded-full bg-accent/15 px-2.5 py-0.5 text-xs font-medium text-accent">
                    Update available
                </span>
            ) : null}
        </div>
    );
}
