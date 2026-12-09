import type { AutomationCredential, PublicationReceipt, Upload } from "@gotpkg/server-core";

import type {
    AutomationCredential as WireCredential,
    PublicationReceipt as WireReceipt,
    Upload as WireUpload,
} from "./generated/types.gen";

export function presentUpload(upload: Upload): WireUpload {
    return {
        ...upload,
        receivedParts: [...upload.receivedParts],
        expiresAt: upload.expiresAt.toISOString(),
    };
}

export function presentReceipt(receipt: PublicationReceipt): WireReceipt {
    return {
        ...receipt,
        release: { ...receipt.release, publishedAt: receipt.release.publishedAt.toISOString() },
    };
}

export function presentCredential(credential: AutomationCredential): WireCredential {
    return {
        ...credential,
        scopes: [...credential.scopes],
        appIds: credential.appIds === null ? null : [...credential.appIds],
        createdAt: credential.createdAt.toISOString(),
        expiresAt: credential.expiresAt.toISOString(),
        lastUsedAt: credential.lastUsedAt?.toISOString() ?? null,
        revokedAt: credential.revokedAt?.toISOString() ?? null,
    };
}
