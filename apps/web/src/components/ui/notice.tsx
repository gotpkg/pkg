import type { ReactNode } from "react";

import { cva } from "../../styles/cva.config";

const notice = cva({
    base: "rounded-md border px-4 py-3 text-sm",
    variants: {
        tone: {
            info: "border-border bg-surface-muted text-ink",
            success: "border-success/40 bg-success/10 text-ink",
            danger: "border-danger/40 bg-danger/10 text-ink",
        },
    },
    defaultVariants: { tone: "info" },
});

/**
 * A message beside a form or an action. Errors are alerts, so screen readers announce them;
 * confirmations are status messages.
 */
export function Notice({
    tone = "info",
    children,
    className,
}: {
    tone?: "info" | "success" | "danger";
    children: ReactNode;
    className?: string;
}) {
    const role = tone === "danger" ? "alert" : tone === "success" ? "status" : undefined;
    return (
        <div role={role} className={notice({ tone, className })}>
            {children}
        </div>
    );
}
