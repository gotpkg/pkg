import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { startScheduler } from "./scheduler";

beforeEach(() => {
    vi.useFakeTimers();
});

afterEach(() => {
    vi.useRealTimers();
});

function gate() {
    const { promise, resolve } = Promise.withResolvers<void>();
    return { promise, open: resolve };
}

describe("startScheduler", () => {
    it("runs each task at start and again each interval after the previous run", async () => {
        const runs: string[] = [];
        const scheduler = startScheduler(
            [
                { name: "drain", everyMs: 1000, run: async () => void runs.push("drain") },
                {
                    name: "maintenance",
                    everyMs: 5000,
                    run: async () => void runs.push("maintenance"),
                },
            ],
            () => {},
        );

        await vi.advanceTimersByTimeAsync(0);
        expect(runs).toEqual(["drain", "maintenance"]);
        await vi.advanceTimersByTimeAsync(5000);
        expect(runs.filter(name => name === "drain")).toHaveLength(6);
        expect(runs.filter(name => name === "maintenance")).toHaveLength(2);
        await scheduler.stop();
    });

    it("never overlaps a task with itself", async () => {
        let active = 0;
        let mostActive = 0;
        const scheduler = startScheduler(
            [
                {
                    name: "drain",
                    everyMs: 100,
                    run: async () => {
                        active += 1;
                        mostActive = Math.max(mostActive, active);
                        await new Promise(resolve => setTimeout(resolve, 350));
                        active -= 1;
                    },
                },
            ],
            () => {},
        );

        await vi.advanceTimersByTimeAsync(2000);
        expect(mostActive).toBe(1);
        const stopping = scheduler.stop();
        await vi.advanceTimersByTimeAsync(350);
        await stopping;
    });

    it("reports a failed run and keeps the schedule", async () => {
        const errors: unknown[] = [];
        let attempts = 0;
        const scheduler = startScheduler(
            [
                {
                    name: "drain",
                    everyMs: 1000,
                    run: async () => {
                        attempts += 1;
                        if (attempts === 1) throw new Error("database busy");
                    },
                },
            ],
            (task, error) => errors.push([task, (error as Error).message]),
        );

        await vi.advanceTimersByTimeAsync(1000);
        expect(errors).toEqual([["drain", "database busy"]]);
        expect(attempts).toBe(2);
        await scheduler.stop();
    });

    it("finishes the run in progress when stopped and starts no other", async () => {
        const running = gate();
        let finished = 0;
        let started = 0;
        const scheduler = startScheduler(
            [
                {
                    name: "drain",
                    everyMs: 10,
                    run: async () => {
                        started += 1;
                        await running.promise;
                        finished += 1;
                    },
                },
            ],
            () => {},
        );
        await vi.advanceTimersByTimeAsync(0);

        let stopped = false;
        const stopping = scheduler.stop().then(() => {
            stopped = true;
        });
        await vi.advanceTimersByTimeAsync(100);
        expect(stopped).toBe(false);

        running.open();
        await stopping;
        await vi.advanceTimersByTimeAsync(1000);
        expect({ started, finished }).toEqual({ started: 1, finished: 1 });
    });
});
