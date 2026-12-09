import { desc, eq, type SQL } from "drizzle-orm";

import type { ActiveMember, Role, ServerContext } from "../context";
import { user } from "../db/auth-schema";
import { allowList } from "../db/membership";
import { appleDevices, devices } from "../db/provisioning";
import { ServerError } from "../errors";
import {
    type CurrentBuild,
    currentBuilds,
    type MissingApp,
    missingApps,
    pkgBuild,
} from "../provisioning/coverage";
import { type AppEligibility, loadAppEligibility } from "../provisioning/eligibility";
import {
    type DevicePkgStatus,
    pkgStatus,
    presentedRegistration,
    type Registration,
} from "../provisioning/status";
import type { MemberReference } from "./statements";

/** A device enrolled to a member, with its registration and coverage as the caller may see them. */
export interface EnrolledDevice {
    readonly id: string;
    readonly udid: string;
    readonly label: string;
    readonly name: string | null;
    readonly model: string | null;
    readonly osBuild: string | null;
    readonly member: MemberReference;
    readonly registration: Registration;
    readonly pkgStatus: DevicePkgStatus;
    /** For administrators: the apps whose current build misses the enabled device; else null. */
    readonly missingApps: MissingApp[] | null;
    readonly enrolledAt: Date;
    readonly updatedAt: Date;
}

/** A device with its member and its registration's stored state, as {@link deviceRows} reads it. */
export interface DeviceRow {
    readonly device: typeof devices.$inferSelect;
    readonly member: {
        readonly memberId: string;
        readonly name: string;
        readonly email: string;
        readonly role: Role;
    };
    readonly registration: Pick<typeof appleDevices.$inferSelect, "state" | "detail" | "updatedAt">;
}
/** Devices with their member and registration, newest enrollment first. */
export function deviceRows(context: ServerContext, where: SQL | undefined) {
    return context.persistence.db
        .select({
            device: devices,
            member: {
                memberId: user.id,
                name: user.name,
                email: allowList.email,
                role: allowList.role,
            },
            registration: {
                state: appleDevices.state,
                detail: appleDevices.detail,
                updatedAt: appleDevices.updatedAt,
            },
        })
        .from(devices)
        .innerJoin(user, eq(user.id, devices.memberId))
        .innerJoin(allowList, eq(allowList.memberId, devices.memberId))
        .innerJoin(appleDevices, eq(appleDevices.udid, devices.udid))
        .where(where)
        .orderBy(desc(devices.enrolledAt), desc(devices.id));
}

interface Coverage {
    readonly builds: readonly CurrentBuild[];
    readonly pkg: CurrentBuild | null;
    /** Null unless the viewer is an administrator. */
    readonly eligibility: AppEligibility | null;
}

/** The rows as `viewer` sees them: only administrators see which apps miss a device. */
export async function presentDevices(
    context: ServerContext,
    viewer: ActiveMember,
    rows: readonly DeviceRow[],
): Promise<EnrolledDevice[]> {
    if (rows.length === 0) return [];
    const builds = await currentBuilds(context);
    const coverage: Coverage = {
        builds,
        pkg: pkgBuild(context, builds),
        eligibility: viewer.role === "administrator" ? await loadAppEligibility(context) : null,
    };
    return rows.map(row => presentDevice(context, row, coverage));
}

function presentDevice(context: ServerContext, row: DeviceRow, coverage: Coverage): EnrolledDevice {
    const { device, member } = row;
    const registration = presentedRegistration(row.registration, context.apple !== null);
    return {
        id: device.id,
        udid: device.udid,
        label: device.label,
        name: device.name,
        model: device.model,
        osBuild: device.osBuild,
        member: { memberId: member.memberId, name: member.name, email: member.email },
        registration,
        pkgStatus: pkgStatus(registration.state, coverage.pkg?.covered.has(device.udid) ?? false),
        missingApps: devicesMissingApps(device.udid, member, registration, coverage),
        enrolledAt: device.enrolledAt,
        updatedAt: device.updatedAt,
    };
}

function devicesMissingApps(
    udid: string,
    member: { readonly memberId: string; readonly role: Role },
    registration: Registration,
    coverage: Coverage,
): MissingApp[] | null {
    if (coverage.eligibility === null) return null;
    if (registration.state !== "enabled") return [];
    return missingApps({ udid, member }, coverage.builds, coverage.eligibility);
}

/** One device as `viewer` sees it, or device.not-found. */
export async function loadDevice(
    context: ServerContext,
    viewer: ActiveMember,
    where: SQL | undefined,
): Promise<EnrolledDevice> {
    const rows = await deviceRows(context, where).limit(1);
    const [device] = await presentDevices(context, viewer, rows);
    if (!device) throw deviceNotFound();
    return device;
}

export function deviceNotFound(): ServerError {
    return new ServerError("device.not-found", "No such device.");
}
