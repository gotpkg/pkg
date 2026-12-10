import {
    type AppleCertificate,
    type AppleDevice,
    type AppleDeveloper,
    AppleDeveloperError,
    type AppleDeviceStatus,
    type AppleProfile,
    type AppleProfileType,
} from "../ports";

export interface CreatedProfile {
    readonly id: string;
    readonly name: string;
    readonly profileType: AppleProfileType;
    readonly bundleIdId: string;
    readonly certificateIds: readonly string[];
    readonly deviceIds: readonly string[];
}

/**
 * An in-memory Apple developer team. New devices get `registrationStatus`; `failures` makes the
 * named method's next calls reject, in order; `calls` records every method called.
 */
export class FakeAppleDeveloper implements AppleDeveloper {
    readonly devices = new Map<string, AppleDevice>();
    readonly bundleIds = new Map<string, string>();
    readonly certificates: AppleCertificate[] = [];
    readonly profiles = new Map<string, CreatedProfile>();
    readonly calls: string[] = [];
    readonly failures = new Map<keyof AppleDeveloper, AppleDeveloperError[]>();
    registrationStatus: AppleDeviceStatus = "ENABLED";
    profileExpiration = new Date("2027-12-08T12:00:00.000Z");
    private nextId = 1;

    /** Adds a device to the team, as the operator registering it by hand would. */
    addDevice(udid: string, status: AppleDeviceStatus = "ENABLED", name = udid): AppleDevice {
        const device = { id: this.id("DEV"), udid, name, status };
        this.devices.set(device.id, device);
        return device;
    }

    setStatus(udid: string, status: AppleDeviceStatus): void {
        const device = this.byUdid(udid);
        if (!device) throw new Error(`No device ${udid}`);
        this.devices.set(device.id, { ...device, status });
    }

    fail(method: keyof AppleDeveloper, error: AppleDeveloperError): void {
        this.failures.set(method, [...(this.failures.get(method) ?? []), error]);
    }

    async findDevice(udid: string) {
        this.enter("findDevice");
        return this.byUdid(udid) ?? null;
    }

    async registerDevice(device: { udid: string; name: string }) {
        this.enter("registerDevice");
        if (this.byUdid(device.udid)) {
            throw new AppleDeveloperError(
                "permanent",
                "A device with this UDID already exists.",
                409,
            );
        }
        return this.addDevice(device.udid, this.registrationStatus, device.name);
    }

    async readDevice(id: string) {
        this.enter("readDevice");
        const device = this.devices.get(id);
        if (!device) throw new AppleDeveloperError("permanent", "No such device.", 404);
        return device;
    }

    async enableDevice(id: string) {
        this.enter("enableDevice");
        const device = await this.readDevice(id);
        const enabled = { ...device, status: "ENABLED" };
        this.devices.set(id, enabled);
        return enabled;
    }

    async listEnabledDevices() {
        this.enter("listEnabledDevices");
        return [...this.devices.values()].filter(device => device.status === "ENABLED");
    }

    async findBundleId(identifier: string) {
        this.enter("findBundleId");
        const id = this.bundleIds.get(identifier);
        return id === undefined ? null : { id };
    }

    async listCertificates() {
        this.enter("listCertificates");
        return [...this.certificates];
    }

    async listProfiles(name: string) {
        this.enter("listProfiles");
        return [...this.profiles.values()]
            .filter(profile => profile.name === name)
            .map(({ id, name: profileName }) => ({ id, name: profileName }));
    }

    async deleteProfile(id: string) {
        this.enter("deleteProfile");
        this.profiles.delete(id);
    }

    async createProfile(profile: Omit<CreatedProfile, "id">): Promise<AppleProfile> {
        this.enter("createProfile");
        const created = { ...profile, id: this.id("PRF") };
        this.profiles.set(created.id, created);
        const content = btoa(JSON.stringify({ ...created, uuid: `uuid-${created.id}` }));
        return {
            id: created.id,
            name: created.name,
            uuid: `uuid-${created.id}`,
            expirationDate: this.profileExpiration,
            content,
        };
    }

    private enter(method: keyof AppleDeveloper): void {
        this.calls.push(method);
        const failure = this.failures.get(method)?.shift();
        if (failure) throw failure;
    }

    private byUdid(udid: string): AppleDevice | undefined {
        return [...this.devices.values()].find(
            device => device.udid.toUpperCase() === udid.toUpperCase(),
        );
    }

    private id(prefix: string): string {
        return `${prefix}${this.nextId++}`;
    }
}
