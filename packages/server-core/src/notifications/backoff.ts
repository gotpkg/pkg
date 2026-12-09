/**
 * How long to wait before delivery attempt `attempts + 1`: exponential from `baseMs`, never
 * sooner than APNs asked, never longer than `maxMs`.
 */
export function retryDelayMs(
    attempts: number,
    baseMs: number,
    maxMs: number,
    retryAfterSeconds?: number,
): number {
    const exponential = baseMs * 2 ** Math.min(Math.max(attempts - 1, 0), 30);
    return Math.min(maxMs, Math.max(exponential, (retryAfterSeconds ?? 0) * 1000));
}
