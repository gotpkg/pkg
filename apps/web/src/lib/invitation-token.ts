/** The token in an invitation link's fragment, `#token=…`. */
export function invitationToken(hash: string): string | undefined {
    const token = new URLSearchParams(hash.replace(/^#/, "")).get("token");
    return token === null || token === "" ? undefined : token;
}
