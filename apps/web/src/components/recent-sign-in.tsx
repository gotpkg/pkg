import { Link, useLocation } from "@tanstack/react-router";

import { Notice } from "./ui/notice";

/** Shown when Better Auth refuses a credential change from a session older than 10 minutes. */
export function RecentSignInNotice() {
    const location = useLocation();
    return (
        <Notice tone="danger">
            Changing how you sign in needs a sign-in from the last 10 minutes.{" "}
            <Link
                to="/sign-in"
                search={{ reauthenticate: true, redirect: location.href }}
                className="font-medium underline underline-offset-4"
            >
                Sign in again
            </Link>{" "}
            and then make the change.
        </Notice>
    );
}
