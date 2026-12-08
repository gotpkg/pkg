import { useHydrated } from "@tanstack/react-router";
import type { VariantProps } from "cva";
import {
    Button as AriaButton,
    type ButtonProps as AriaButtonProps,
    composeRenderProps,
} from "react-aria-components";

import { cva } from "../../styles/cva.config";

// React Aria sets `data-pressed`, `data-focus-visible` and `data-disabled`;
// Tailwind's `data-*:` variants style those states.
export const buttonVariants = cva({
    base: "inline-flex items-center justify-center gap-2 rounded-md text-sm font-medium transition-colors outline-none data-disabled:cursor-not-allowed data-disabled:opacity-50 data-focus-visible:ring-2 data-focus-visible:ring-accent data-focus-visible:ring-offset-2",
    variants: {
        variant: {
            primary: "bg-accent text-white hover:bg-accent-strong data-pressed:bg-accent-strong",
            secondary:
                "border border-border bg-surface text-ink hover:bg-surface-muted data-pressed:bg-surface-muted",
            danger: "bg-danger text-white hover:bg-danger-strong data-pressed:bg-danger-strong",
            ghost: "text-ink hover:bg-surface-muted data-pressed:bg-surface-muted",
        },
        size: {
            md: "h-10 px-4",
            sm: "h-8 px-3",
        },
    },
    defaultVariants: { variant: "primary", size: "md" },
});

export type ButtonProps = AriaButtonProps & VariantProps<typeof buttonVariants>;

/**
 * A React Aria button: keyboard, pointer and screen-reader behavior included. It stays disabled
 * until the page hydrates: before that it has no handler, so a press would be lost, or would
 * submit its form natively.
 */
export function Button({ variant, size, className, isDisabled, ...props }: ButtonProps) {
    const hydrated = useHydrated();
    return (
        <AriaButton
            {...props}
            isDisabled={isDisabled || !hydrated}
            // `cva` passes `className` to `cn` last, so the caller's utilities win conflicts.
            className={composeRenderProps(className, className =>
                buttonVariants({ variant, size, className }),
            )}
        />
    );
}
