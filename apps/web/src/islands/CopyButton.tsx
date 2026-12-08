import { useId, useState } from "react";

import { useHydrated } from "./use-hydrated";

/** Copies `text` to the clipboard and says whether it worked. */
export default function CopyButton({ text, label }: { text: string; label: string }) {
    const hydrated = useHydrated();
    const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
    const statusId = useId();

    async function copy() {
        try {
            await navigator.clipboard.writeText(text);
            setStatus("copied");
        } catch {
            setStatus("failed");
        }
    }

    return (
        <span className="inline-flex items-center gap-2">
            <button
                aria-describedby={statusId}
                className="button button-secondary"
                disabled={!hydrated}
                onClick={() => void copy()}
                type="button"
            >
                {status === "copied" ? "Copied" : label}
            </button>
            <output className={status === "failed" ? "field-error" : "sr-only"} id={statusId}>
                {status === "copied" ? "Copied to the clipboard." : null}
                {status === "failed" ? "Couldn’t copy. Select the text and copy it instead." : null}
            </output>
        </span>
    );
}
