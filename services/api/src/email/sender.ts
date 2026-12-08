/** A sender as `Name <address>` or a bare address; `null` when it holds no valid address. */
export function parseSender(from: string): { name: string | null; address: string } | null {
    const trimmed = from.trim();
    const named = /^(.*?)\s*<([^<>]*)>$/.exec(trimmed);
    const address = named ? named[2]!.trim() : trimmed;
    if (!/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(address)) return null;
    const name = named?.[1]!.replace(/^"(.*)"$/, "$1").trim();
    return { name: name || null, address };
}
