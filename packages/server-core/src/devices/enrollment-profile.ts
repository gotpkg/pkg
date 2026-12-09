import { base64url, hex } from "../encoding";

const challengeLabel = "pkg-server device enrollment";

/**
 * An enrollment's challenge: HMAC-SHA256, keyed from the auth secret, of the enrollment's ID. The
 * server stores only its hash and derives it again for every download of the profile.
 */
export async function enrollmentChallenge(
    authSecret: string,
    enrollmentId: string,
): Promise<string> {
    const encoder = new TextEncoder();
    const hmac = { name: "HMAC", hash: "SHA-256" };
    const secret = await crypto.subtle.importKey("raw", encoder.encode(authSecret), hmac, false, [
        "sign",
    ]);
    const derived = await crypto.subtle.sign("HMAC", secret, encoder.encode(challengeLabel));
    const key = await crypto.subtle.importKey("raw", derived, hmac, false, ["sign"]);
    const challenge = await crypto.subtle.sign("HMAC", key, encoder.encode(enrollmentId));
    return base64url(new Uint8Array(challenge));
}

/** A UUID (version 8, RFC 9562) from the first 16 bytes of a SHA-256: the same for the same input. */
export function uuidFromDigest(digest: Uint8Array): string {
    const bytes = digest.slice(0, 16);
    bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x80;
    bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
    const text = hex(bytes).toUpperCase();
    return `${text.slice(0, 8)}-${text.slice(8, 12)}-${text.slice(12, 16)}-${text.slice(16, 20)}-${text.slice(20)}`;
}

/**
 * A Profile Service configuration profile (Apple's over-the-air profile delivery): installing it
 * makes iOS post the device's UDID, PRODUCT, VERSION and DEVICE_NAME with the challenge to the
 * server, which answers with a redirect, so nothing stays installed.
 */
export function enrollmentProfileXml(profile: {
    readonly origin: string;
    readonly uuid: string;
    readonly challenge: string;
}): Uint8Array {
    const url = new URL(profile.origin);
    const identifier = `${url.hostname.split(".").reverse().join(".")}.pkg.enrollment`;
    const string = (value: string) => `<string>${escapeXml(value)}</string>`;
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>PayloadContent</key>
	<dict>
		<key>URL</key>
		${string(`${profile.origin}/api/device-enrollments/responses`)}
		<key>DeviceAttributes</key>
		<array>
			<string>UDID</string>
			<string>PRODUCT</string>
			<string>VERSION</string>
			<string>DEVICE_NAME</string>
		</array>
		<key>Challenge</key>
		${string(profile.challenge)}
	</dict>
	<key>PayloadType</key>
	<string>Profile Service</string>
	<key>PayloadVersion</key>
	<integer>1</integer>
	<key>PayloadIdentifier</key>
	${string(identifier)}
	<key>PayloadUUID</key>
	${string(profile.uuid)}
	<key>PayloadDisplayName</key>
	${string(`Enroll this device with ${url.host}`)}
	<key>PayloadDescription</key>
	${string(`Sends this device's identifier, model, iOS version and name to ${url.host}, so its operator can include the device in app builds. Nothing stays installed.`)}
	<key>PayloadOrganization</key>
	${string(url.host)}
</dict>
</plist>
`;
    return new TextEncoder().encode(xml);
}

function escapeXml(text: string): string {
    return text
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&apos;");
}
