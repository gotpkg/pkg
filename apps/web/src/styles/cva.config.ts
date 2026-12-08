import { cn } from "cn";
import { defineConfig } from "cva/config";

/**
 * The project's `cva` and `cx`. Both join class values like clsx and resolve Tailwind conflicts
 * through `cn`, so a later utility replaces an earlier one (`cx("px-2", "px-4")` is `"px-4"`).
 * Import them from here, never from `cva` itself, whose own `cva` and `cx` do not merge.
 */
export const { cva, cx } = defineConfig({ cx: cn });
