import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

export function NotFound({ children }: { children?: ReactNode }) {
    return (
        <section className="flex flex-col items-start gap-3">
            <h1 className="text-2xl font-semibold">Not found</h1>
            <p className="text-ink-muted">{children ?? "There is nothing at this address."}</p>
            <Link to="/" className="text-accent underline underline-offset-4">
                Go to the catalog
            </Link>
        </section>
    );
}
