/** The server's password length rule (services/api: 12 to 256 characters). */
export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 256;

/** Why a new password cannot be used, or null when it can. */
export function newPasswordProblem(password: string, repeated: string): string | null {
    if (password.length < PASSWORD_MIN) {
        return `Use at least ${PASSWORD_MIN} characters.`;
    }
    if (password.length > PASSWORD_MAX) {
        return `Use at most ${PASSWORD_MAX} characters.`;
    }
    if (password !== repeated) {
        return "The two passwords are different.";
    }
    return null;
}
