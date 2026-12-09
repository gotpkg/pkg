import type { AppProvisioning, ProvisioningProfiles } from "@gotpkg/server-core";

import type {
    AppProvisioning as WireAppProvisioning,
    ProvisioningProfiles as WireProvisioningProfiles,
} from "./generated/types.gen";

export function presentAppProvisioning(provisioning: AppProvisioning): WireAppProvisioning {
    const { artifact } = provisioning;
    return {
        app: { ...provisioning.app },
        artifact: {
            ...artifact,
            profileExpiresAt: artifact.profileExpiresAt.toISOString(),
            extensions: artifact.extensions === null ? null : [...artifact.extensions],
        },
        missingDevices: provisioning.missingDevices.map(device => ({
            ...device,
            member: { ...device.member },
        })),
    };
}

export function presentProvisioningProfiles(
    generated: ProvisioningProfiles,
): WireProvisioningProfiles {
    return {
        artifactId: generated.artifactId,
        signingMode: generated.signingMode,
        devices: [...generated.devices],
        profiles: generated.profiles.map(profile => ({
            ...profile,
            expiresAt: profile.expiresAt.toISOString(),
        })),
    };
}
