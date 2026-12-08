import { needsRecentSignIn, problemMessage } from "../lib/problems";
import { RecentSignInNotice } from "./recent-sign-in";
import { Notice } from "./ui/notice";

/** A failed credential change: either the recent-sign-in rule, or the store's own reason. */
export function CredentialError({ error }: { error: unknown }) {
    if (error === null || error === undefined) {
        return null;
    }
    return needsRecentSignIn(error) ? (
        <RecentSignInNotice />
    ) : (
        <Notice tone="danger">{problemMessage(error)}</Notice>
    );
}
