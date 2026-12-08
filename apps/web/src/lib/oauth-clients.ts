const CLIENT_NAMES: Record<string, string> = {
    "pkg-ios": "pkg on iPhone",
    "pkg-cli": "pkg on the command line",
};

/** What the consent page calls an OAuth client. */
export function oauthClientName(clientId: string): string {
    return CLIENT_NAMES[clientId] ?? clientId;
}
