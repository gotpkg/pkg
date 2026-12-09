export type RegistrationState = "manual" | "pending" | "processing" | "enabled" | "failed";

export type DevicePkgStatus =
    | "ready"
    | "waiting-for-build"
    | "registering"
    | "processing"
    | "action-needed";

export interface Registration {
    readonly state: RegistrationState;
    readonly detail: string | null;
    readonly updatedAt: Date;
}

interface StoredRegistration {
    readonly state: Exclude<RegistrationState, "manual">;
    readonly detail: string | null;
    readonly updatedAt: Date;
}

/**
 * A device's registration as members and administrators see it. Without an App Store Connect key
 * a device the server has not seen enabled is `manual`: the operator registers it by hand.
 */
export function presentedRegistration(
    stored: StoredRegistration,
    appleConfigured: boolean,
): Registration {
    if (!appleConfigured && stored.state === "pending") {
        return { state: "manual", detail: null, updatedAt: stored.updatedAt };
    }
    return { state: stored.state, detail: stored.detail, updatedAt: stored.updatedAt };
}

/** The device relative to pkg's current build: a covering profile is evidence enough. */
export function pkgStatus(registration: RegistrationState, coveredByPkg: boolean): DevicePkgStatus {
    if (coveredByPkg) return "ready";
    switch (registration) {
        case "enabled":
            return "waiting-for-build";
        case "processing":
            return "processing";
        case "pending":
            return "registering";
        case "manual":
        case "failed":
            return "action-needed";
    }
}
