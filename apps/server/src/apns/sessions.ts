import http2 from "node:http2";

import type { PushEnvironment } from "@gotpkg/server-core";

/** One reusable HTTP/2 connection per APNs environment, reopened after APNs retires it. */
export interface SessionPool {
    get(environment: PushEnvironment): http2.ClientHttp2Session;
    close(): Promise<void>;
}

export function createSessionPool(endpoints: Record<PushEnvironment, string>): SessionPool {
    const open = new Map<PushEnvironment, http2.ClientHttp2Session>();

    function connect(environment: PushEnvironment): http2.ClientHttp2Session {
        const session = http2.connect(endpoints[environment]);
        const forget = () => {
            if (open.get(environment) === session) open.delete(environment);
        };
        // Failures surface on the streams using the session; the pool only stops reusing it.
        session.on("error", forget);
        session.on("goaway", forget);
        session.on("close", forget);
        open.set(environment, session);
        return session;
    }

    return {
        get(environment) {
            const session = open.get(environment);
            if (session !== undefined && !session.closed && !session.destroyed) return session;
            return connect(environment);
        },
        async close() {
            const sessions = [...open.values()];
            open.clear();
            await Promise.all(sessions.map(closeSession));
        },
    };
}

function closeSession(session: http2.ClientHttp2Session): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>();
    session.close(() => resolve());
    return promise;
}
