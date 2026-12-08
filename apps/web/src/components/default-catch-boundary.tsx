import { type ErrorComponentProps, useRouter } from "@tanstack/react-router";

import { Button } from "./ui/button";

export function DefaultCatchBoundary({ error, reset }: ErrorComponentProps) {
    const router = useRouter();
    // The details stay in the console (the server's log during the render); the page shows a
    // generic message.
    console.error(error);
    return (
        <section role="alert" className="flex flex-col items-start gap-3">
            <h1 className="text-2xl font-semibold">Something went wrong</h1>
            <p className="text-ink-muted">The page could not be loaded.</p>
            <Button
                variant="secondary"
                onPress={() => {
                    reset();
                    void router.invalidate();
                }}
            >
                Try again
            </Button>
        </section>
    );
}
