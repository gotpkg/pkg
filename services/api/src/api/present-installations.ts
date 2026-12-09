import type { AppInstallation, Installation } from "@gotpkg/server-core";

import type {
    AppInstallation as WireAppInstallation,
    Installation as WireInstallation,
} from "./generated/types.gen";

export function presentInstallation(installation: Installation): WireInstallation {
    return {
        ...installation,
        firstSeenAt: installation.firstSeenAt.toISOString(),
        lastSeenAt: installation.lastSeenAt.toISOString(),
    };
}

export function presentAppInstallation(installation: AppInstallation): WireAppInstallation {
    return {
        ...installation,
        firstSeenAt: installation.firstSeenAt.toISOString(),
        lastSeenAt: installation.lastSeenAt.toISOString(),
    };
}
