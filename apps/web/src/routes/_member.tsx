import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, Outlet, redirect, useNavigate } from "@tanstack/react-router";

import { Avatar } from "../components/avatar";
import { Button } from "../components/ui/button";
import { authClient } from "../lib/auth-client";
import { currentMember } from "../lib/current-member";

/** Every page behind sign-in. A visitor without a session gets a 307 to the sign-in page. */
export const Route = createFileRoute("/_member")({
    beforeLoad: async ({ context, location }) => {
        const me = await currentMember(context);
        if (me === null) {
            throw redirect({ to: "/sign-in", search: { redirect: location.href } });
        }
        return { me };
    },
    component: SignedIn,
});

const navLink =
    "rounded-md px-3 py-1.5 text-sm hover:bg-surface-muted data-[status=active]:font-semibold";

function SignedIn() {
    const { me, store } = Route.useRouteContext();
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    return (
        <>
            <header className="border-b border-border bg-surface">
                <nav
                    className="mx-auto flex min-h-14 max-w-4xl flex-wrap items-center gap-1 px-4 py-2"
                    aria-label="Main"
                >
                    <Link to="/" className="mr-3 font-semibold">
                        {store.name}
                    </Link>
                    <Link to="/" className={navLink} activeOptions={{ exact: true }}>
                        Apps
                    </Link>
                    <Link to="/get-pkg" className={navLink}>
                        Get pkg
                    </Link>
                    <Link to="/installations" className={navLink}>
                        Installations
                    </Link>
                    {me.role === "administrator" ? (
                        <Link to="/admin/members" className={navLink}>
                            Administration
                        </Link>
                    ) : null}
                    <span className="ml-auto flex items-center gap-2">
                        <Link
                            to="/profile"
                            className="flex items-center gap-2 rounded-md px-2 py-1 hover:bg-surface-muted"
                        >
                            <Avatar
                                name={me.name}
                                initials={me.initials}
                                imageUrl={me.imageUrl}
                                className="size-8 text-xs"
                            />
                            <span className="text-sm">Profile</span>
                        </Link>
                        <Button
                            variant="ghost"
                            size="sm"
                            onPress={async () => {
                                await authClient.signOut();
                                queryClient.clear();
                                await navigate({ to: "/sign-in" });
                            }}
                        >
                            Sign out
                        </Button>
                    </span>
                </nav>
            </header>
            <main className="mx-auto max-w-4xl px-4 py-8">
                <Outlet />
            </main>
        </>
    );
}
