/** Allow-list addresses match case-insensitively after trimming. */
export function normalizeEmail(address: string): string {
    return address.trim().toLowerCase();
}

const addressPattern = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export function isValidEmail(normalized: string): boolean {
    return normalized.length <= 320 && addressPattern.test(normalized);
}
