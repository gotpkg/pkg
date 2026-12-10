import type { ServerConfig } from "./config/config";
import type {
    AppleDeveloper,
    ArtifactStorage,
    AuthRevocation,
    Clock,
    EmailSender,
    NotificationDelivery,
    Persistence,
    RandomSource,
    Sha256,
    WebhookTransport,
} from "./ports";

/** Everything an operation may touch, supplied by the runtime harness. */
export interface ServerContext {
    readonly config: ServerConfig;
    readonly persistence: Persistence;
    readonly storage: ArtifactStorage;
    readonly clock: Clock;
    readonly sha256: Sha256;
    readonly random: RandomSource;
    readonly email: EmailSender;
    /** Null when the server has no APNs configuration. */
    readonly notifications: NotificationDelivery | null;
    readonly authRevocation: AuthRevocation;
    /** Null when the server has no App Store Connect key. */
    readonly apple: AppleDeveloper | null;
    readonly webhooks: WebhookTransport;
}

export type Role = "member" | "administrator";

/** A signed-in member whose allow-list entry is active. */
export interface ActiveMember {
    readonly memberId: string;
    readonly email: string;
    readonly name: string;
    readonly role: Role;
}
