import type { DeviceEnrollment, EnrolledDevice } from "@gotpkg/server-core";

import type { Device, DeviceEnrollment as WireEnrollment } from "./generated/types.gen";

export function presentDevice(device: EnrolledDevice): Device {
    return {
        id: device.id,
        udid: device.udid,
        label: device.label,
        name: device.name,
        model: device.model,
        osBuild: device.osBuild,
        member: device.member,
        registration: {
            state: device.registration.state,
            detail: device.registration.detail,
            updatedAt: device.registration.updatedAt.toISOString(),
        },
        pkgStatus: device.pkgStatus,
        missingApps: device.missingApps,
        enrolledAt: device.enrolledAt.toISOString(),
        updatedAt: device.updatedAt.toISOString(),
    };
}

export function presentEnrollment(origin: string, enrollment: DeviceEnrollment): WireEnrollment {
    return {
        id: enrollment.id,
        profileUrl: `${origin}/api/me/device-enrollments/${encodeURIComponent(enrollment.id)}/profile`,
        expiresAt: enrollment.expiresAt.toISOString(),
    };
}
