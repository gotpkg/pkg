import { type AppleDevice, type AppleDeveloper, AppleDeveloperError } from "../ports";

export type RegistrationOutcome =
    | { readonly kind: "enabled" | "processing"; readonly appleId: string }
    | { readonly kind: "transient" | "permanent"; readonly detail: string }
    /** A pending UDID that no active device holds, so it has no name to register under. */
    | { readonly kind: "skipped" };

export interface RegistrationStep {
    readonly udid: string;
    readonly state: "pending" | "processing";
    readonly appleId: string | null;
    /** What a new registration is called on the team; null when no active device holds the UDID. */
    readonly name: string | null;
}

const appleNameLength = 50;
const characters = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * A device's name on the team: its member's name and its label, cut to Apple's 50 characters.
 * It is cut between characters and measured in UTF-16 units, so no counting of Apple's exceeds it.
 */
export function appleDeviceName(memberName: string, label: string): string {
    let name = "";
    for (const { segment } of characters.segment(`${memberName} – ${label}`)) {
        if (name.length + segment.length > appleNameLength) break;
        name += segment;
    }
    return name;
}

/**
 * Moves one registration forward with Apple. A pending UDID is adopted when the team already has
 * it, and registered otherwise; a processing one is read again. Apple's disabled devices are
 * enabled again, since a slot they hold costs nothing more.
 */
export async function registrationStep(
    apple: AppleDeveloper,
    step: RegistrationStep,
): Promise<RegistrationOutcome> {
    if (step.state === "pending" && step.name === null) return { kind: "skipped" };
    try {
        const device = await locate(apple, step);
        return settled(device.status === "DISABLED" ? await apple.enableDevice(device.id) : device);
    } catch (error) {
        if (error instanceof AppleDeveloperError)
            return { kind: error.kind, detail: error.message };
        throw error;
    }
}

async function locate(apple: AppleDeveloper, step: RegistrationStep): Promise<AppleDevice> {
    if (step.state === "processing" && step.appleId !== null) {
        return apple.readDevice(step.appleId);
    }
    const existing = await apple.findDevice(step.udid);
    if (existing) return existing;
    if (step.name === null) throw new Error(`No name to register ${step.udid} under`);
    try {
        return await apple.registerDevice({ udid: step.udid, name: step.name });
    } catch (error) {
        // A run that outlived its lease may have registered the UDID meanwhile: adopt that device.
        const registered =
            error instanceof AppleDeveloperError && error.status === 409
                ? await apple.findDevice(step.udid)
                : null;
        if (registered) return registered;
        throw error;
    }
}

/** Statuses other than ENABLED, including ones Apple adds later, keep the server checking. */
function settled(device: AppleDevice): RegistrationOutcome {
    return { kind: device.status === "ENABLED" ? "enabled" : "processing", appleId: device.id };
}
