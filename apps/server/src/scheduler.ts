export interface ScheduledTask {
    name: string;
    /** Pause between the end of one run and the start of the next. */
    everyMs: number;
    run(): Promise<void>;
}

export interface Scheduler {
    /** Starts no further runs and resolves once the runs in progress have finished. */
    stop(): Promise<void>;
}

/**
 * Runs each task now and then repeatedly, one run of a task at a time. A failed run is reported
 * and the schedule continues; the tasks themselves are safe to repeat (the outbox uses leases).
 */
export function startScheduler(
    tasks: readonly ScheduledTask[],
    onError: (task: string, error: unknown) => void,
): Scheduler {
    let stopping = false;
    const timers = new Set<NodeJS.Timeout>();
    const inProgress = new Set<Promise<void>>();

    function schedule(task: ScheduledTask, delayMs: number): void {
        const timer = setTimeout(() => {
            timers.delete(timer);
            const run = task.run().catch(error => onError(task.name, error));
            inProgress.add(run);
            void run.finally(() => {
                inProgress.delete(run);
                if (!stopping) schedule(task, task.everyMs);
            });
        }, delayMs);
        timers.add(timer);
    }

    for (const task of tasks) schedule(task, 0);

    return {
        async stop() {
            stopping = true;
            for (const timer of timers) clearTimeout(timer);
            timers.clear();
            await Promise.all(inProgress);
        },
    };
}
