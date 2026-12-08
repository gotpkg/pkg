/** The link that points an installed pkg at this store. It carries no credential. */
export function connectionLink(origin: string): string {
    return `pkg-store://connect?${new URLSearchParams({ origin, protocol: "1" })}`;
}
