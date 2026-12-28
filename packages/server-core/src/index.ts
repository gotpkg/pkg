// @gotpkg/server-core: the server's portable domain. Tables live in "@gotpkg/server-core/db",
// test doubles and fixtures in "@gotpkg/server-core/testing".
export { auditStatement, type AuditEntry } from "./audit";
export * from "./config/config";
export * from "./context";
export * from "./errors";
export type { CursorKey, Page, PageRequest } from "./pagination";
export * from "./ports";
export { hashSecret, newId, newSecret } from "./tokens";
export { commit, guard } from "./persistence/atomic";
export { compareVersions, parseVersion, type Version } from "./versions/version";

export { isValidEmail, normalizeEmail } from "./membership/email";
export {
    acceptInvitation,
    inspectInvitation,
    invitationUrl,
    type InvitationInspection,
    type InvitationState,
} from "./membership/invitations";
export {
    ensureBootstrapAdministrator,
    renewInvitation,
    requestSignInLink,
    type SignInLinkDecision,
} from "./membership/sign-in";
export type { MemberEntry, MemberState } from "./membership/entries";
export {
    changeMember,
    getActiveMember,
    listMembers,
    putMember,
    type MemberInvitationReceipt,
} from "./membership/members";
export * from "./membership/profile";
export {
    removeMember,
    type MemberRemovalReceipt,
    type RevocationCounts,
} from "./membership/removal";

export type { Compatibility, CompatibilityChange, CompatibilityKind } from "./ipa/compatibility";
export type { DeviceFamily, InspectedIpa, SigningMode } from "./ipa/inspection";
export { inspectIpa, type InspectionLimits } from "./ipa/inspect";
export type { RangeSource } from "./ipa/zip";

export * from "./publishing/automation";
export * from "./publishing/presence-schemes";
export * from "./publishing/publisher";
export type { Upload, UploadState } from "./uploads/records";
export { createUpload, deleteUpload, getUpload } from "./uploads/uploads";
export { parseContentDigest, putUploadPart, type PartBody, type UploadPart } from "./uploads/parts";
export { putUploadArtwork } from "./uploads/artwork";
export {
    publishUpload,
    type PublicationInput,
    type PublicationReceipt,
} from "./publication/publish";
export * from "./publication/preflight";
export type { PublicationProblem, PublicationProblemCode } from "./publication/rules";

export type { Artifact, ArtifactState } from "./catalog/artifacts";
export {
    getApp,
    getArtifact,
    listApps,
    listReleases,
    readAppArtwork,
    type App,
    type CallerAppState,
} from "./catalog/apps";
export { setCurrentArtifact, withdrawArtifact } from "./catalog/administration";
export { createInstallationGrant, type InstallationGrant } from "./downloads/grants";
export { serveDownload, type DownloadRequest } from "./downloads/downloads";
export {
    deleteMyInstallation,
    listAppInstallations,
    listMyInstallations,
    recordLaunchReport,
    type AppInstallation,
    type Installation,
    type LaunchReport,
} from "./installations/installations";
export {
    authenticateUpdateCredential,
    issueUpdateCredential,
    revokeFoundUpdateCredential,
    revokeUpdateCredentials,
    type IssuedUpdateCredential,
    type UpdateCaller,
} from "./updates/credentials";
export {
    checkForUpdate,
    createUpdateGrant,
    type UpdateCheck,
    type UpdateCheckRequest,
    type UpdateRelease,
} from "./updates/check";
export { ALL_MEMBERS, loadAppAccess, memberAppAccess, type AppAccess } from "./access/rule";
export type { GroupReference } from "./access/memberships";
export {
    createGroup,
    deleteGroup,
    getGroup,
    listGroups,
    updateGroup,
    type Group,
    type GroupApp,
    type GroupDeletionReceipt,
    type GroupDetails,
} from "./access/groups";
export { addGroupMember, listGroupMembers, removeGroupMember } from "./access/group-members";
export { setAppGroups } from "./access/app-groups";
export * from "./clients/clients";
export * from "./notifications/drain";
export * from "./notifications/failures";
export * from "./maintenance";
export * from "./devices";
export * from "./provisioning";
export * from "./reprovisioning";
export * from "./webhooks";
