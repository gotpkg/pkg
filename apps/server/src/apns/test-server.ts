import { once } from "node:events";
import http2 from "node:http2";
import type { AddressInfo } from "node:net";

export interface RecordedNotification {
    path: string;
    headers: http2.IncomingHttpHeaders;
    body: string;
}

export interface ScriptedReply {
    status: number;
    reason?: string;
    /**
     * Retires the connection with GOAWAY while answering this request, as APNs does; the request
     * itself still completes.
     */
    goAway?: boolean;
    /** Never answers, so the sender's timeout fires. */
    hang?: boolean;
}

/** A cleartext HTTP/2 stand-in for one APNs environment that records what it receives. */
export interface ApnsTestServer {
    origin: string;
    notifications: RecordedNotification[];
    /** Connections opened so far. */
    connectionCount(): number;
    /** Replies used for the next requests, in order; afterwards every request is accepted. */
    script(...replies: ScriptedReply[]): void;
    close(): Promise<void>;
}

export async function startApnsTestServer(): Promise<ApnsTestServer> {
    const server = http2.createServer();
    const notifications: RecordedNotification[] = [];
    const replies: ScriptedReply[] = [];
    const sessions: http2.ServerHttp2Session[] = [];
    let delivered = 0;

    server.on("session", session => sessions.push(session));
    server.on("stream", (stream: http2.ServerHttp2Stream, headers: http2.IncomingHttpHeaders) => {
        const chunks: Buffer[] = [];
        stream.on("data", (chunk: Buffer) => chunks.push(chunk));
        stream.on("end", () => {
            notifications.push({
                path: String(headers[":path"]),
                headers,
                body: Buffer.concat(chunks).toString("utf8"),
            });
            const reply = replies.shift() ?? { status: 200 };
            if (reply.hang) return;
            delivered += 1;
            if (reply.goAway) stream.session?.goaway(http2.constants.NGHTTP2_NO_ERROR, stream.id);
            const reasonBody = reply.reason ? JSON.stringify({ reason: reply.reason }) : "";
            stream.respond({
                ":status": reply.status,
                "apns-id": `00000000-0000-4000-8000-${String(delivered).padStart(12, "0")}`,
            });
            stream.end(reasonBody);
        });
    });

    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;

    return {
        origin: `http://127.0.0.1:${port}`,
        notifications,
        connectionCount: () => sessions.length,
        script: (...next) => replies.push(...next),
        close: () => {
            const { promise, resolve } = Promise.withResolvers<void>();
            server.close(() => resolve());
            for (const session of sessions) session.destroy();
            return promise;
        },
    };
}
