import { BlockList, isIP } from "node:net";

/** Set by the harness from the connection (and trusted proxies), never by the client. */
export const CLIENT_ADDRESS_HEADER = "x-pkg-server-client-address";

/**
 * Decides which address a request came from. Only when the connection's peer is one of
 * `PKG_SERVER_TRUSTED_PROXIES` (addresses or CIDR ranges) does X-Forwarded-For count, and then
 * only its nearest hop that is not itself a trusted proxy; anything a direct client claims is
 * ignored.
 */
export function createClientAddressResolver(trustedProxies: readonly string[]) {
    const trusted = new BlockList();
    for (const entry of trustedProxies) addTrusted(trusted, entry);
    const isTrusted = (address: string) => {
        const family = isIP(address);
        return family !== 0 && trusted.check(address, family === 4 ? "ipv4" : "ipv6");
    };

    return (peerAddress: string, headers: Headers): string => {
        const peer = unmapIpv4(peerAddress);
        if (!isTrusted(peer)) return peer;
        const hops = (headers.get("x-forwarded-for") ?? "")
            .split(",")
            .map(hop => unmapIpv4(hop.trim()));
        for (const hop of hops.reverse()) {
            if (isTrusted(hop)) continue;
            return isIP(hop) === 0 ? peer : hop;
        }
        return peer;
    };
}

function addTrusted(list: BlockList, entry: string): void {
    const [address = "", prefix] = entry.split("/");
    const type = isIP(address) === 6 ? "ipv6" : "ipv4";
    if (prefix === undefined) list.addAddress(address, type);
    else list.addSubnet(address, Number(prefix), type);
}

/** `::ffff:192.0.2.1`, as a dual-stack socket reports an IPv4 peer, is 192.0.2.1. */
function unmapIpv4(address: string): string {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
    return mapped?.[1] ?? address;
}
