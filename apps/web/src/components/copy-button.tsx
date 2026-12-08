import { useState } from "react";

import { Button } from "./ui/button";

/** Copies `text` to the clipboard and says so. */
export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
    const [copied, setCopied] = useState(false);
    return (
        <Button
            variant="secondary"
            size="sm"
            onPress={async () => {
                await navigator.clipboard.writeText(text);
                setCopied(true);
            }}
        >
            {copied ? "Copied" : label}
        </Button>
    );
}
