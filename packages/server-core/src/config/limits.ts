const KiB = 1024;
const MiB = 1024 * KiB;
const GiB = 1024 * MiB;
const minute = 60 * 1000;
const hour = 60 * minute;
const day = 24 * hour;

/** Sizes in bytes, durations in milliseconds. Harnesses may lower them; tests do. */
export interface ServerLimits {
    readonly ipaMaxBytes: number;
    /** Every upload part but the last has exactly this size. */
    readonly uploadPartBytes: number;
    readonly uploadLifetimeMs: number;
    /** How long a request may hold a part it is storing before another request takes it over. */
    readonly uploadPartClaimStaleMs: number;
    readonly grantLifetimeMs: number;
    readonly invitationLifetimeMs: number;
    readonly signInLinkLifetimeMs: number;
    readonly updateCredentialLifetimeMs: number;
    /** How long a rotated update credential keeps working. */
    readonly updateCredentialOverlapMs: number;
    readonly launchReportRetentionMs: number;
    readonly profileImageMaxBytes: number;
    /** Largest width and height of a profile image or app artwork, in pixels. */
    readonly imageMaxDimension: number;
    readonly artworkMaxBytes: number;
    readonly updateCheckMaxBytes: number;
    readonly releaseNotesMaxLength: number;
    readonly appDescriptionMaxLength: number;
    readonly zipMaxEntries: number;
    readonly zipCentralDirectoryMaxBytes: number;
    /** Largest Info.plist, provisioning profile, entitlements or Mach-O header read from an IPA. */
    readonly ipaMetadataMaxBytes: number;
    /** Largest main executable whose code signature the inspection reaches by inflating it. */
    readonly ipaExecutableMaxBytes: number;
    /** Notifications sent per drain and how long a drain holds them. */
    readonly notificationBatchSize: number;
    readonly notificationLeaseMs: number;
    readonly notificationMaxAttempts: number;
    readonly notificationRetryBaseMs: number;
    readonly notificationRetryMaxMs: number;
}

export const defaultLimits: ServerLimits = {
    ipaMaxBytes: 4 * GiB,
    uploadPartBytes: 64 * MiB,
    uploadLifetimeMs: day,
    uploadPartClaimStaleMs: 15 * minute,
    grantLifetimeMs: 15 * minute,
    invitationLifetimeMs: 7 * day,
    signInLinkLifetimeMs: 10 * minute,
    updateCredentialLifetimeMs: 30 * day,
    updateCredentialOverlapMs: day,
    launchReportRetentionMs: 180 * day,
    profileImageMaxBytes: 2 * MiB,
    imageMaxDimension: 1024,
    artworkMaxBytes: MiB,
    updateCheckMaxBytes: 256 * KiB,
    releaseNotesMaxLength: 10_000,
    appDescriptionMaxLength: 4_000,
    zipMaxEntries: 100_000,
    zipCentralDirectoryMaxBytes: 32 * MiB,
    ipaMetadataMaxBytes: MiB,
    ipaExecutableMaxBytes: 2 * GiB,
    notificationBatchSize: 100,
    notificationLeaseMs: 5 * minute,
    notificationMaxAttempts: 10,
    notificationRetryBaseMs: 30 * 1000,
    notificationRetryMaxMs: hour,
};
