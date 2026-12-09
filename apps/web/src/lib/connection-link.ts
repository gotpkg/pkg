/** The link that points an installed pkg at this server. It carries no credential. */
export function connectionLink(origin: string): string {
    return `pkg-server://connect?${new URLSearchParams({ origin, protocol: "1" })}`;
}
