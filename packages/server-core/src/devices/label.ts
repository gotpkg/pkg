import { ServerError } from "../errors";

/** The longest label, in characters. */
export const labelMaxLength = 100;

/** A label as given, trimmed; device.label-required when it is blank or too long. */
export function validLabel(label: string): string {
    const trimmed = label.trim();
    if (trimmed === "" || Array.from(trimmed).length > labelMaxLength) {
        throw new ServerError(
            "device.label-required",
            `Enter a label of 1 to ${labelMaxLength} characters.`,
        );
    }
    return trimmed;
}
