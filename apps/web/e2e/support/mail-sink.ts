import { createServer, type Server } from "node:http";

import type { EmailMessage } from "@gotpkg/server-core";

/**
 * The suite's stand-in for an email provider: `POST /<mailbox>` stores a message, and
 * `GET /<mailbox>?to=<address>` lists that address's messages, oldest first. Each server under test
 * has its own mailbox.
 */
export async function startMailSink(port: number): Promise<{ close(): Promise<void> }> {
    const mailboxes = new Map<string, EmailMessage[]>();
    const server: Server = createServer(async (request, response) => {
        const url = new URL(request.url ?? "/", "http://sink");
        const mailbox = url.pathname.slice(1);
        if (request.method === "POST") {
            const chunks: Buffer[] = [];
            for await (const chunk of request) {
                chunks.push(chunk as Buffer);
            }
            const message = JSON.parse(Buffer.concat(chunks).toString("utf8")) as EmailMessage;
            mailboxes.set(mailbox, [...(mailboxes.get(mailbox) ?? []), message]);
            response.writeHead(204).end();
            return;
        }
        const to = url.searchParams.get("to")?.toLowerCase();
        const messages = (mailboxes.get(mailbox) ?? []).filter(
            message => to === undefined || message.to.toLowerCase() === to,
        );
        response
            .writeHead(200, { "content-type": "application/json" })
            .end(JSON.stringify(messages));
    });
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
    await promise;
    return {
        close: () => {
            const closed = Promise.withResolvers<void>();
            server.close(error => (error ? closed.reject(error) : closed.resolve()));
            return closed.promise;
        },
    };
}
