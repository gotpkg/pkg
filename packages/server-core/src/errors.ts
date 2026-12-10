// Every refusal the core reports, with the HTTP status and title of its problem response. The API
// turns a ServerError into `application/problem+json` with `code`, this status and title, and the
// error's message as `detail`.
export const serverErrors = {
    "request.invalid": { status: 422, title: "The request is not valid" },
    "pagination.invalid-cursor": { status: 400, title: "The page cursor is not valid" },

    "auth.forbidden": { status: 403, title: "Administrator access is required" },
    "member.inactive": { status: 403, title: "This account is not an active member" },
    "member.not-found": { status: 404, title: "No such member" },
    "member.invalid-email": { status: 422, title: "The email address is not valid" },
    "member.name-required": { status: 422, title: "A name is required" },
    "member.last-administrator": { status: 409, title: "The last administrator cannot be removed" },
    "member.disabled": { status: 409, title: "The account is disabled" },
    "invitation.not-found": { status: 404, title: "The invitation link is not valid" },
    "invitation.expired": { status: 410, title: "The invitation link has expired" },
    "invitation.used": { status: 410, title: "The invitation link was already used" },
    "invitation.superseded": { status: 410, title: "A newer invitation link replaced this one" },
    "invitation.withdrawn": { status: 410, title: "The invitation was withdrawn" },

    "group.not-found": { status: 404, title: "No such group" },
    "group.unknown": { status: 422, title: "A group in the request does not exist" },
    "group.name-taken": { status: 409, title: "Another group has this name" },
    "group.built-in": { status: 409, title: "All members cannot be changed" },

    "image.unsupported-type": { status: 415, title: "Only JPEG and PNG images are accepted" },
    "image.too-large": { status: 413, title: "The image is too large" },
    "image.dimensions-too-large": { status: 422, title: "The image has too many pixels" },
    "image.malformed": { status: 422, title: "The image is damaged" },
    "image.not-found": { status: 404, title: "No image" },

    "app.not-found": { status: 404, title: "No such app" },
    "app.current-changed": { status: 409, title: "The current build changed" },
    "app.all-members-required": {
        status: 409,
        title: "pkg must stay available to All members",
    },
    "app.all-members-combined": {
        status: 422,
        title: "All members can't be combined with other groups",
    },
    "artifact.not-found": { status: 404, title: "No such build" },
    "artifact.wrong-app": { status: 422, title: "The build belongs to another app" },
    "artifact.withdrawn": { status: 410, title: "The build was withdrawn" },
    "artifact.expired": { status: 410, title: "The build's provisioning profile has expired" },

    "upload.not-found": { status: 404, title: "No such upload" },
    "upload.invalid": { status: 422, title: "The upload request is not valid" },
    "upload.too-large": { status: 413, title: "The IPA is larger than the server accepts" },
    "upload.idempotency-conflict": {
        status: 409,
        title: "The idempotency key was used for different content",
    },
    "upload.expired": { status: 410, title: "The upload expired" },
    "upload.closed": { status: 409, title: "The upload no longer accepts changes" },
    "upload.part-out-of-range": { status: 422, title: "No such part number" },
    "upload.part-length-mismatch": { status: 422, title: "The part has the wrong length" },
    "upload.part-digest-mismatch": { status: 422, title: "The part does not match its digest" },
    "upload.part-conflict": { status: 409, title: "The part was uploaded with other content" },
    "upload.part-in-progress": {
        status: 409,
        title: "Another request is storing this part; retry shortly",
    },
    "upload.parts-missing": { status: 409, title: "Some parts have not been uploaded" },
    "upload.length-mismatch": { status: 422, title: "The assembled IPA has the wrong length" },
    "upload.digest-mismatch": { status: 422, title: "The assembled IPA does not match its digest" },

    "ipa.invalid-archive": { status: 422, title: "The IPA is not a readable ZIP archive" },
    "ipa.limits-exceeded": { status: 422, title: "The IPA's metadata exceeds the server's limits" },
    "ipa.unsafe-path": { status: 422, title: "The IPA contains an unsafe path" },
    "ipa.app-bundle": { status: 422, title: "The IPA must contain exactly one app" },
    "ipa.metadata-invalid": { status: 422, title: "The app's metadata is missing or invalid" },
    "ipa.unsigned": { status: 422, title: "The app is not signed for devices" },
    "ipa.simulator": { status: 422, title: "The app is built for the simulator" },
    "ipa.profile-unsupported": {
        status: 422,
        title: "The provisioning profile is not a development or ad hoc profile",
    },
    "ipa.profile-mismatch": {
        status: 422,
        title: "The provisioning profile does not match the app",
    },
    "ipa.profile-expired": { status: 422, title: "The provisioning profile has expired" },

    "publication.version-build-reused": {
        status: 409,
        title: "This version and build were already published with different contents",
    },
    "publication.metadata-conflict": {
        status: 409,
        title: "This build was already published with different notes or description",
    },
    "publication.not-newer": {
        status: 409,
        title: "The version and build are not newer than the newest published build",
    },
    "publication.compatibility-change": {
        status: 409,
        title: "The build changes entitlements that affect existing installations",
    },
    "publication.compatibility-notes-required": {
        status: 422,
        title: "Release notes must explain the compatibility change",
    },
    "publication.current-changed": { status: 409, title: "The current build changed" },
    "publication.app-not-in-scope": {
        status: 403,
        title: "The automation credential may not publish this app",
    },
    "publication.existing-app-groups": {
        status: 409,
        title: "Groups can be chosen only for a new app",
    },
    "publication.text-too-long": { status: 422, title: "The notes or description are too long" },

    "download.not-found": { status: 404, title: "The download link is not valid" },
    "download.expired": { status: 410, title: "The download link has expired" },
    "download.revoked": { status: 403, title: "The download link was revoked" },
    "download.range-invalid": { status: 400, title: "The Range header is not valid" },
    "download.range-unsatisfiable": { status: 416, title: "The range is outside the file" },

    "update.credential-missing": { status: 401, title: "An update credential is required" },
    "update.credential-expired": { status: 401, title: "The update credential has expired" },
    "update.credential-revoked": { status: 401, title: "The update credential was revoked" },
    "update.team-mismatch": {
        status: 403,
        title: "The update credential does not cover this signing team",
    },
    "update.offer-stale": { status: 409, title: "The build is no longer the current offer" },
    "update.invalid-request": { status: 422, title: "The update request is not valid" },

    "push.unsupported": {
        status: 422,
        title: "This server cannot send notifications to this app",
    },
    "push.invalid-token": { status: 422, title: "The device token is not valid" },

    "automation.credential-invalid": {
        status: 401,
        title: "The automation credential is not valid",
    },
    "automation.not-found": { status: 404, title: "No such automation credential" },

    "device.not-found": { status: 404, title: "No such device" },
    "device.invalid-identifier": { status: 422, title: "The device identifier is not valid" },
    "device.label-required": { status: 422, title: "A device needs a label" },
    "device.limit-reached": {
        status: 409,
        title: "The member already has as many devices as the server allows",
    },
    "device.taken": { status: 409, title: "The device is enrolled to another member" },
    "device.unsupported": { status: 422, title: "Only iPhones, iPads and iPod touches enroll" },
    "device.registration-not-failed": {
        status: 409,
        title: "The device's registration has not failed",
    },

    "enrollment.not-found": { status: 404, title: "No such enrollment" },
    "enrollment.expired": { status: 410, title: "The enrollment has expired" },
    "enrollment.used": { status: 409, title: "The enrollment was already completed" },
    "enrollment.malformed": { status: 400, title: "The device's response is not valid" },

    "artifact.not-current": { status: 409, title: "The build is not the app's current build" },

    "provisioning.unconfigured": {
        status: 409,
        title: "The server has no App Store Connect credentials",
    },
    "provisioning.team-mismatch": {
        status: 409,
        title: "The App Store Connect key manages another team",
    },
    "provisioning.bundle-id-invalid": {
        status: 422,
        title: "The bundle identifier is not the app's or one of its extensions'",
    },
    "provisioning.bundle-id-unregistered": {
        status: 422,
        title: "The bundle identifier is not registered on the team",
    },
    "provisioning.certificate-unavailable": {
        status: 422,
        title: "No certificate the build may be signed with is left on the team",
    },
    "provisioning.apple-refused": { status: 422, title: "App Store Connect refused the request" },
    "provisioning.apple-unavailable": {
        status: 503,
        title: "App Store Connect could not be reached",
    },

    "reprovision.mismatch": {
        status: 422,
        title: "The IPA is not the same build signed again",
    },
    "reprovision.compatibility-change": {
        status: 422,
        title: "The IPA changes entitlements that affect existing installations",
    },
    "reprovision.devices-inconsistent": {
        status: 422,
        title: "The app and its extensions are provisioned for different devices",
    },

    "webhook.not-found": { status: 404, title: "No such webhook endpoint" },
    "webhook.invalid-url": { status: 422, title: "The webhook URL is not allowed" },
    "webhook.invalid-events": { status: 422, title: "The webhook events are not valid" },
    "webhook.limit-reached": {
        status: 409,
        title: "The server has as many endpoints as it allows",
    },
} as const satisfies Record<string, { status: number; title: string }>;

export type ServerErrorCode = keyof typeof serverErrors;

/** A refusal with a stable code. `facts` are safe to show the caller; never put secrets in them. */
export class ServerError extends Error {
    readonly code: ServerErrorCode;
    readonly status: number;
    readonly title: string;
    readonly facts: Readonly<Record<string, unknown>>;
    /** Response headers the refusal needs, such as `Content-Range` on 416. */
    readonly headers: Readonly<Record<string, string>>;

    constructor(
        code: ServerErrorCode,
        detail: string,
        options: {
            facts?: Record<string, unknown>;
            headers?: Record<string, string>;
            cause?: unknown;
        } = {},
    ) {
        super(detail, { cause: options.cause });
        this.name = "ServerError";
        this.code = code;
        this.status = serverErrors[code].status;
        this.title = serverErrors[code].title;
        this.facts = options.facts ?? {};
        this.headers = options.headers ?? {};
    }
}

export function isServerError(error: unknown, code?: ServerErrorCode): error is ServerError {
    return error instanceof ServerError && (code === undefined || error.code === code);
}
