// The adapters each runtime harness supplies. The core calls nothing else: no `cloudflare:*`,
// no `node:*`, no ambient environment.
import type { BatchItem } from "drizzle-orm/batch";
import type { SQLiteAsyncDatabase } from "drizzle-orm/sqlite-core";

/** Drizzle over the server's SQLite schema: D1 on Workers, SQLite on Node. */
export type ServerDatabase = SQLiteAsyncDatabase<"sync" | "async", unknown>;

/** A write statement built with {@link ServerDatabase} and not yet executed. */
export type AtomicStatement = BatchItem<"sqlite">;

export interface Persistence {
    /** Reads, single-statement writes, and building statements for {@link atomic}. */
    readonly db: ServerDatabase;
    /**
     * Runs at least one statement, in order, as one all-or-nothing unit: one D1 batch on Workers,
     * one SQLite transaction on Node with no other statement interleaved on the connection.
     *
     * When any statement fails, none takes effect and the promise rejects with the driver's error
     * unchanged. Guarded writes (compare-and-set, single-use redemption) are statements that
     * violate a constraint when their guard does not hold; SQLite's "constraint failed" wording
     * must stay in the error's message or in one of its `cause`s, which is how the core tells a
     * failed guard from an outage.
     */
    atomic(statements: readonly AtomicStatement[]): Promise<void>;
}

/** What Better Auth holds for a member, revoked inside the core's own batch on removal. */
export interface AuthRevocation {
    /** How many sessions and OAuth access and refresh tokens the member holds, for the receipt. */
    countMemberCredentials(
        memberId: string,
    ): Promise<{ readonly sessions: number; readonly oauthTokens: number }>;
    /** Statements deleting the member's sessions and OAuth access and refresh tokens. */
    memberStatements(memberId: string): AtomicStatement[];
}

export interface ByteRange {
    /** First byte, from 0. */
    readonly offset: number;
    /** Number of bytes, at least 1. */
    readonly length: number;
}

export interface CompletedPart {
    readonly partNumber: number;
    /** What {@link ArtifactStorage.uploadPart} returned for this part. */
    readonly tag: string;
}

/**
 * Private object storage for IPAs, artwork and profile images: R2 on Workers, a directory or an
 * S3-compatible bucket on Node. Bodies are streamed in both directions; no method may hold a
 * whole IPA in memory.
 */
export interface ArtifactStorage {
    /** Starts a multipart write to `key` and returns the backend's id for it. */
    createMultipart(key: string): Promise<string>;
    /**
     * Stores one part (numbered from 1) of exactly `length` bytes, replacing an earlier upload of
     * the same part number, and returns the tag completion needs.
     */
    uploadPart(
        key: string,
        multipartId: string,
        partNumber: number,
        body: ReadableStream<Uint8Array>,
        length: number,
    ): Promise<string>;
    /** Concatenates the parts, in ascending part number, into the object at `key`. */
    completeMultipart(
        key: string,
        multipartId: string,
        parts: readonly CompletedPart[],
    ): Promise<void>;
    /** Discards an unfinished multipart write. Succeeds when it no longer exists. */
    abortMultipart(key: string, multipartId: string): Promise<void>;
    /** Stores a small object whole. */
    put(key: string, bytes: Uint8Array): Promise<void>;
    /** The object's size, or null when there is no object at `key`. */
    head(key: string): Promise<{ readonly size: number } | null>;
    /** Streams the object, or only `range` of it (which lies within it), or null when absent. */
    get(key: string, range?: ByteRange): Promise<ReadableStream<Uint8Array> | null>;
    /** Deletes the object. Succeeds when it does not exist. */
    delete(key: string): Promise<void>;
}

export interface Clock {
    now(): Date;
}

/** SHA-256 that never needs the whole input in memory. */
export interface Sha256 {
    /** Digest of bytes in hand, or of a stream read to its end. */
    digest(input: Uint8Array | ReadableStream<Uint8Array>): Promise<Uint8Array>;
    /** A digest fed chunk by chunk, such as one upload part while it streams to storage. */
    incremental(): IncrementalSha256;
}

export interface IncrementalSha256 {
    update(chunk: Uint8Array): Promise<void>;
    /** Ends the input. Call once, after the last update. */
    digest(): Promise<Uint8Array>;
}

/** Cryptographically secure random bytes. */
export interface RandomSource {
    bytes(length: number): Uint8Array;
}

export interface EmailMessage {
    readonly to: string;
    readonly subject: string;
    readonly text: string;
    readonly html: string;
}

export interface EmailSender {
    /** Resolves once the provider accepted the message; rejects when it did not. */
    send(message: EmailMessage): Promise<void>;
}

export type PushEnvironment = "development" | "production";

/** A generic new-build alert with an opaque app and build reference; never a grant or token. */
export interface PushPayload {
    readonly aps: {
        readonly alert: { readonly title: string; readonly body: string };
        readonly sound: "default";
        /** Present with `sealed`, so pkg's notification service extension can show the details. */
        readonly "mutable-content"?: 1;
    };
    readonly pkg: {
        /** Lets pkg ignore notifications from a server it no longer connects to. */
        readonly origin: string;
        readonly app: string;
        readonly artifact: string;
        /** The build's details, sealed under the subscription's content key. */
        readonly sealed?: string;
    };
}

export interface PushDelivery {
    /** Echoed in the result. */
    readonly id: string;
    /** Hex APNs device token. */
    readonly token: string;
    readonly environment: PushEnvironment;
    /** Always the configured pkg bundle ID. */
    readonly topic: string;
    readonly payload: PushPayload;
}

export type PushDeliveryResult =
    | { readonly id: string; readonly outcome: "accepted" }
    | {
          readonly id: string;
          readonly outcome: "retryable";
          readonly reason: string;
          readonly retryAfterSeconds?: number;
      }
    | { readonly id: string; readonly outcome: "token-invalid"; readonly reason: string }
    | { readonly id: string; readonly outcome: "permanent"; readonly reason: string };

/** The APNs sender: in process on Node, the private Container on Workers. */
export interface NotificationDelivery {
    /**
     * Sends each delivery once and reports one result per delivery, in any order. Rejecting
     * means none was attempted; the core retries them all later.
     */
    send(deliveries: readonly PushDelivery[]): Promise<readonly PushDeliveryResult[]>;
}

export type AppleDeviceStatus = "ENABLED" | "DISABLED" | "PROCESSING";

/** A device registered on the operator's Apple team, as App Store Connect reports it. */
export interface AppleDevice {
    /** App Store Connect's resource ID. */
    readonly id: string;
    readonly udid: string;
    readonly name: string;
    /** Apple may report statuses this server does not know; they count as not enabled. */
    readonly status: AppleDeviceStatus | (string & {});
}

export interface AppleCertificate {
    readonly id: string;
    /** Uppercase hexadecimal, as in the certificate. */
    readonly serialNumber: string;
    readonly certificateType: string;
    readonly expirationDate: Date;
}

export type AppleProfileType = "IOS_APP_DEVELOPMENT" | "IOS_APP_ADHOC";

export interface AppleProfile {
    readonly id: string;
    readonly name: string;
    readonly uuid: string;
    readonly expirationDate: Date;
    /** The signed .mobileprovision, base64. */
    readonly content: string;
}

/**
 * Why App Store Connect did not do what was asked. `transient` failures (network errors,
 * timeouts, 429 and 5xx answers) may succeed later; `permanent` ones need the operator.
 * `detail` is Apple's explanation, safe to show administrators; it never holds the key or token.
 */
export class AppleDeveloperError extends Error {
    readonly kind: "transient" | "permanent";
    readonly status: number | null;

    constructor(kind: "transient" | "permanent", detail: string, status: number | null = null) {
        super(detail);
        this.name = "AppleDeveloperError";
        this.kind = kind;
        this.status = status;
    }
}

/**
 * The operator's Apple developer team through App Store Connect's API: devices and provisioning
 * profiles only. It cannot sign code. Every method rejects with {@link AppleDeveloperError}.
 */
export interface AppleDeveloper {
    /** The team's device with this UDID, compared without regard to case, or null. */
    findDevice(udid: string): Promise<AppleDevice | null>;
    registerDevice(device: { readonly udid: string; readonly name: string }): Promise<AppleDevice>;
    readDevice(id: string): Promise<AppleDevice>;
    enableDevice(id: string): Promise<AppleDevice>;
    /** Every enabled iOS device of the team. */
    listEnabledDevices(): Promise<readonly AppleDevice[]>;
    /** The explicit App ID with exactly this identifier, or null. */
    findBundleId(identifier: string): Promise<{ readonly id: string } | null>;
    listCertificates(): Promise<readonly AppleCertificate[]>;
    /** The team's profiles with exactly this name. */
    listProfiles(name: string): Promise<readonly { readonly id: string; readonly name: string }[]>;
    deleteProfile(id: string): Promise<void>;
    createProfile(profile: {
        readonly name: string;
        readonly profileType: AppleProfileType;
        readonly bundleIdId: string;
        readonly certificateIds: readonly string[];
        readonly deviceIds: readonly string[];
    }): Promise<AppleProfile>;
}

export interface WebhookRequest {
    readonly url: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly body: string;
    readonly timeoutMs: number;
}

/** What one webhook POST got: the endpoint's status, or why no answer arrived. */
export type WebhookResponse =
    | { readonly status: number }
    | { readonly status: null; readonly error: string };

/** Sends signed webhook deliveries to operator endpoints: `fetch` on both runtimes. */
export interface WebhookTransport {
    /** POSTs once, never follows redirects, and never rejects. */
    post(request: WebhookRequest): Promise<WebhookResponse>;
}
