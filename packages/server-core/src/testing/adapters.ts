import type {
    Clock,
    EmailMessage,
    EmailSender,
    IncrementalSha256,
    NotificationDelivery,
    PushDelivery,
    PushDeliveryResult,
    RandomSource,
    Sha256,
} from "../ports";
import { collectBytes, joinBytes } from "../streams/streams";

/** A clock tests move by hand. */
export class ManualClock implements Clock {
    constructor(private current: Date) {}

    now(): Date {
        return new Date(this.current);
    }

    advance(milliseconds: number): void {
        this.current = new Date(this.current.getTime() + milliseconds);
    }

    set(date: Date): void {
        this.current = new Date(date);
    }
}

/** SHA-256 through Web Crypto. It buffers its input, which only tests may do. */
export const bufferingSha256: Sha256 = {
    async digest(input) {
        const bytes =
            input instanceof Uint8Array
                ? new Uint8Array(input)
                : await collectBytes(input, Number.MAX_SAFE_INTEGER);
        return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    },
    incremental(): IncrementalSha256 {
        const chunks: Uint8Array[] = [];
        let total = 0;
        return {
            async update(chunk) {
                chunks.push(chunk.slice());
                total += chunk.length;
            },
            async digest() {
                return new Uint8Array(
                    await crypto.subtle.digest("SHA-256", joinBytes(chunks, total)),
                );
            },
        };
    },
};

export const cryptoRandom: RandomSource = {
    bytes(length) {
        return crypto.getRandomValues(new Uint8Array(length));
    },
};

/** Records every message; `failing` makes the next sends reject, as a provider outage would. */
export class RecordingEmailSender implements EmailSender {
    readonly sent: EmailMessage[] = [];
    failing = false;

    async send(message: EmailMessage): Promise<void> {
        if (this.failing) throw new Error("The email provider refused the message.");
        this.sent.push(message);
    }
}

/** Answers each delivery with `respond`, accepting by default, and records every batch. */
export class ScriptedNotificationDelivery implements NotificationDelivery {
    readonly batches: PushDelivery[][] = [];
    respond: (delivery: PushDelivery) => PushDeliveryResult = delivery => ({
        id: delivery.id,
        outcome: "accepted",
    });
    unreachable = false;

    async send(deliveries: readonly PushDelivery[]): Promise<readonly PushDeliveryResult[]> {
        if (this.unreachable) throw new Error("The APNs sender is unreachable.");
        this.batches.push([...deliveries]);
        return deliveries.map(delivery => this.respond(delivery));
    }
}
