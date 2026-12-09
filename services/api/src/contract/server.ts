import type { EmailMessage } from "@gotpkg/server-core";

import type { ContractHarness } from "./harness";

import { ADMIN_EMAIL, PKG_SERVER_ORIGIN } from "./harness";

type Body = Record<string, unknown> | undefined;

let clientsCreated = 0;

/**
 * A new address in 198.18.0.0/15, the range reserved for network tests, for each client. Rate
 * limits count requests by address, so two clients of one server must never share one, or one is
 * refused for the other's requests.
 */
function nextClientAddress(): string {
    clientsCreated += 1;
    return `198.${18 + (clientsCreated >> 16)}.${(clientsCreated >> 8) & 255}.${clientsCreated & 255}`;
}

/**
 * A client of the server under test. A browser keeps cookies and sends the headers a browser sends
 * on the server's own pages; a bearer client sends one Authorization header and nothing else.
 */
export class Client {
    readonly #cookies = new Map<string, string>();
    /** Each client has its own address, so rate limits count it apart from the others. */
    readonly #address = nextClientAddress();

    constructor(
        readonly server: TestServer,
        readonly kind: "browser" | "native",
        readonly authorization: string | null = null,
    ) {}

    async request(
        method: string,
        path: string,
        init: { json?: Body; body?: RequestInit["body"]; headers?: Record<string, string> } = {},
    ) {
        const headers = new Headers(init.headers);
        headers.set("x-test-client-address", this.#address);
        if (this.authorization !== null) {
            headers.set("Authorization", this.authorization);
        }
        if (this.kind === "browser") {
            if (this.#cookies.size > 0) {
                headers.set(
                    "Cookie",
                    [...this.#cookies].map(([name, value]) => `${name}=${value}`).join("; "),
                );
            }
            if (method !== "GET" && method !== "HEAD") {
                headers.set("Origin", PKG_SERVER_ORIGIN);
                headers.set("Sec-Fetch-Site", "same-origin");
            }
        }
        let body = init.body;
        if (init.json !== undefined) {
            headers.set("Content-Type", "application/json");
            body = JSON.stringify(init.json);
        }
        // A streamed body must say so on Node; workerd ignores the option.
        const streaming = body instanceof ReadableStream ? { duplex: "half" } : {};
        const response = await this.server.fetch(
            new Request(new URL(path, PKG_SERVER_ORIGIN), {
                method,
                headers,
                body,
                redirect: "manual",
                ...streaming,
            } as RequestInit),
        );
        for (const cookie of response.headers.getSetCookie()) {
            const [pair = ""] = cookie.split(";");
            const separator = pair.indexOf("=");
            const name = pair.slice(0, separator);
            const value = pair.slice(separator + 1);
            if (value === "" || /max-age=0/i.test(cookie)) {
                this.#cookies.delete(name);
            } else {
                this.#cookies.set(name, value);
            }
        }
        return response;
    }

    get(path: string, headers?: Record<string, string>) {
        return this.request("GET", path, headers === undefined ? {} : { headers });
    }

    post(path: string, json?: Body) {
        return this.request("POST", path, json === undefined ? {} : { json });
    }

    put(path: string, json?: Body) {
        return this.request("PUT", path, json === undefined ? {} : { json });
    }

    patch(path: string, json: Body) {
        return this.request("PATCH", path, {
            body: JSON.stringify(json),
            headers: { "Content-Type": "application/merge-patch+json" },
        });
    }

    delete(path: string) {
        return this.request("DELETE", path);
    }

    hasSession(): boolean {
        return [...this.#cookies.keys()].some(name => name.endsWith("pkg-server.session_token"));
    }

    /** A copy of this browser's cookies, as an attacker who stole them would hold. */
    cookieHeader(): string {
        return [...this.#cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    }
}

/** A member the suite signed in: their browser and their member ID. */
export interface SignedIn {
    readonly browser: Client;
    readonly memberId: string;
    readonly email: string;
}

/** The server under test, with the flows most cases start from. */
export class TestServer {
    constructor(readonly harness: ContractHarness) {}

    fetch(request: Request): Promise<Response> {
        return this.harness.fetch(request);
    }

    browser(): Client {
        return new Client(this, "browser");
    }

    bearer(token: string): Client {
        return new Client(this, "native", `Bearer ${token}`);
    }

    anonymous(): Client {
        return new Client(this, "native");
    }

    /** Emails sent to an address since the server started, oldest first. */
    emailsTo(address: string): EmailMessage[] {
        return this.harness.email.sent.filter(message => message.to === address);
    }

    lastEmailTo(address: string): EmailMessage {
        const message = this.emailsTo(address).at(-1);
        if (message === undefined) {
            throw new Error(`No email was sent to ${address}`);
        }
        return message;
    }

    /** The bootstrap administrator joins through the sign-in page, as an operator would. */
    async bootstrapAdministrator(name = "Ada Admin"): Promise<SignedIn> {
        const browser = this.browser();
        const requested = await browser.post("/api/auth/sign-in/magic-link", {
            email: ADMIN_EMAIL,
        });
        expectStatus(requested, 200);
        return this.join(browser, invitationToken(this.lastEmailTo(ADMIN_EMAIL)), name);
    }

    /** An administrator invites an address (by link) and its owner joins. */
    async member(
        administrator: SignedIn,
        email: string,
        role: "member" | "administrator" = "member",
        name = "Member",
    ): Promise<SignedIn> {
        const token = await this.invitationLink(administrator, email, role);
        return this.join(this.browser(), token, name);
    }

    /** An invitation token an administrator created with delivery "link". */
    async invitationLink(
        administrator: SignedIn,
        email: string,
        role: "member" | "administrator" = "member",
    ): Promise<string> {
        const response = await administrator.browser.put(
            `/api/members/${encodeURIComponent(email)}`,
            {
                role,
                delivery: "link",
            },
        );
        expectStatus(response, 200);
        const receipt = (await response.json()) as { invitationUrl: string };
        return tokenFromUrl(receipt.invitationUrl);
    }

    async join(browser: Client, token: string, name: string): Promise<SignedIn> {
        const response = await browser.post("/api/auth/invitation/accept", { token, name });
        expectStatus(response, 200);
        const joined = (await response.json()) as { memberId: string; email: string };
        return { browser, memberId: joined.memberId, email: joined.email };
    }
}

/** The token in an invitation URL's fragment (`/join#token=…`). */
export function tokenFromUrl(url: string): string {
    const token = new URLSearchParams(new URL(url).hash.slice(1)).get("token");
    if (token === null) {
        throw new Error("The invitation URL has no token");
    }
    return token;
}

/** The invitation token in an invitation or sign-in email. */
export function invitationToken(message: EmailMessage): string {
    const url = /https?:\/\/\S+\/join#token=[A-Za-z0-9_-]+/.exec(message.text)?.[0];
    if (url === undefined) {
        throw new Error("The email holds no invitation link");
    }
    return tokenFromUrl(url);
}

/** The sign-in link in a sign-in email. */
export function signInLink(message: EmailMessage): URL {
    const url = /https?:\/\/\S+\/api\/auth\/magic-link\/verify\S*/.exec(message.text)?.[0];
    if (url === undefined) {
        throw new Error("The email holds no sign-in link");
    }
    return new URL(url);
}

/** A response's JSON body, as the case expects it; the generated routes checked it against the document. */
export async function json<T>(response: Response): Promise<T> {
    const body: unknown = await response.json();
    return body as T;
}

export function expectStatus(response: Response, status: number): void {
    if (response.status !== status) {
        throw new Error(
            `Expected ${status}, got ${response.status} for ${response.url || "the request"}`,
        );
    }
}
