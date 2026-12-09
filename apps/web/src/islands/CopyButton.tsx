import { useActionState, useId } from "react";

import { useHydrated } from "./use-hydrated";

/** Copies `text` to the clipboard and says whether it worked. */
export default function CopyButton({ text, label }: { text: string; label: string }) {
    const hydrated = useHydrated();
    const statusId = useId();
    const [status, copy] = useActionState(async (): Promise<"idle" | "copied" | "failed"> => {
        try {
            await navigator.clipboard.writeText(text);
            return "copied";
        } catch {
            return "failed";
        }
    }, "idle");

    return (
        <form action={copy} className="inline-flex items-center gap-2">
            <button
                aria-describedby={statusId}
                className="button button-secondary"
                disabled={!hydrated}
                type="submit"
            >
                {status === "copied" ? "Copied" : label}
            </button>
            <output className={status === "failed" ? "field-error" : "sr-only"} id={statusId}>
                {status === "copied" ? "Copied to the clipboard." : null}
                {status === "failed" ? "Couldn’t copy. Select the text and copy it instead." : null}
            </output>
        </form>
    );
}
