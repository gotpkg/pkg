import { hasProblemCode, isMalformedAt, problemMessage } from "./problems";

/** A message for the page, in the tone of `Notice`. */
export interface Outcome {
    tone: "success" | "danger";
    message: string;
}

/** Where a member enrolls a device: the home page, or Devices in their account settings. */
export type EnrollmentPage = "home" | "devices";

const REFUSALS: Record<string, string> = {
    expired: "That enrollment expired before the profile was installed. Start again.",
    used: "That enrollment was already completed. Start again to enroll another device.",
    unknown: "This server didn’t start that enrollment. Start again.",
    taken: "This device is enrolled to another member. Ask the server’s administrator for help.",
    unsupported: "Only an iPhone, iPad or iPod touch can be enrolled.",
};

/**
 * What the page says when iOS brings the member back after enrolling, from the `?enrollment=`
 * outcome (README "Enrolling a device"), or null when the address holds none.
 */
export function enrollmentOutcome(value: string | null, page: EnrollmentPage): Outcome | null {
    if (value === null || value === "") {
        return null;
    }
    if (value === "received") {
        return { tone: "success", message: "Your device was received. Its status is below." };
    }
    if (value === "limit-reached") {
        const where = page === "home" ? "under Devices in your account settings" : "below";
        return {
            tone: "danger",
            message: `You already have as many devices as this server allows. Remove one ${where} first.`,
        };
    }
    const refusal = Object.hasOwn(REFUSALS, value) ? REFUSALS[value] : undefined;
    return { tone: "danger", message: refusal ?? "Your device wasn’t enrolled. Start again." };
}

/** A device's status for pkg: a short label and what it means for the member. */
export interface DeviceStatus {
    label: string;
    description: string;
}

const STATUSES: Record<string, DeviceStatus> = {
    registering: {
        label: "Registering",
        description: "Received, and being registered with Apple.",
    },
    processing: {
        label: "Processing at Apple",
        description:
            "Apple is processing it, which can take 24 to 72 hours. No build can include it until then.",
    },
    "waiting-for-build": {
        label: "Waiting for a build",
        description:
            "Registered with Apple, and waiting for a build of pkg that includes it. You’ll get an email when pkg is ready.",
    },
    ready: { label: "Ready", description: "pkg’s current build includes it." },
    "action-needed": {
        label: "Waiting for the operator",
        description:
            "Its identifier reached the server, and the server’s operator needs to finish registering it.",
    },
};

/** `Device.pkgStatus` in the README's words. A status the page doesn't know is never "ready". */
export function deviceStatus(pkgStatus: string): DeviceStatus {
    return (
        STATUSES[pkgStatus] ?? {
            label: pkgStatus,
            description: "This page can’t tell what this status means for pkg.",
        }
    );
}

const REGISTRATION_STATES: Record<string, string> = {
    manual: "Manual registration",
    pending: "Registering",
    processing: "Processing at Apple",
    enabled: "Enabled at Apple",
    failed: "Registration failed",
};

/** `Device.registration.state`, for administrators. */
export function registrationStateLabel(state: string): string {
    return REGISTRATION_STATES[state] ?? state;
}

/** Why recording a device failed, tied to the field the administrator should change. */
export function recordDeviceRefusal(problem: unknown): {
    field: "email" | "udid" | null;
    message: string;
} {
    if (hasProblemCode(problem, "member.not-found")) {
        return {
            field: "email",
            message: "No member has this address. Add it under Members first.",
        };
    }
    if (hasProblemCode(problem, "member.inactive")) {
        return {
            field: "email",
            message:
                "This member hasn’t joined yet, or was removed. Devices can be recorded only for members who have joined.",
        };
    }
    if (hasProblemCode(problem, "device.invalid-identifier") || isMalformedAt(problem, "udid")) {
        return {
            field: "udid",
            message:
                "Enter the UDID as 40 hexadecimal digits, or as 8 and 16 hexadecimal digits joined by a hyphen.",
        };
    }
    if (hasProblemCode(problem, "device.taken")) {
        return {
            field: "udid",
            message: "This device is enrolled to another member, who has to remove it first.",
        };
    }
    return { field: null, message: problemMessage(problem) };
}
