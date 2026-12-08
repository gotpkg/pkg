import { createFileRoute, Link, notFound, Outlet } from "@tanstack/react-router";

/** Administration. Other members get the not-found page; the API refuses them regardless. */
export const Route = createFileRoute("/_member/admin")({
    beforeLoad: ({ context }) => {
        if (context.me.role !== "administrator") {
            throw notFound();
        }
    },
    component: Administration,
});

const tab =
    "rounded-md px-3 py-1.5 text-sm hover:bg-surface-muted data-[status=active]:bg-surface-muted data-[status=active]:font-semibold";

function Administration() {
    return (
        <div className="flex flex-col gap-6">
            <nav aria-label="Administration" className="flex flex-wrap gap-1">
                <Link to="/admin/members" className={tab}>
                    Members
                </Link>
                <Link to="/admin/automation" className={tab}>
                    Publishing credentials
                </Link>
                <Link to="/admin/notifications" className={tab}>
                    Notification failures
                </Link>
            </nav>
            <Outlet />
        </div>
    );
}
