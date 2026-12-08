import { cx } from "../styles/cva.config";

/** An app's icon from the catalog, or a neutral tile with its first letter. */
export function AppArtwork({
    name,
    artworkUrl,
    className,
}: {
    name: string;
    artworkUrl: string | null;
    className?: string;
}) {
    const shape = cx("size-14 shrink-0 rounded-[22%]", className);
    if (artworkUrl !== null) {
        return <img src={artworkUrl} alt="" className={cx(shape, "object-cover")} />;
    }
    return (
        <span
            aria-hidden="true"
            className={cx(
                shape,
                "inline-flex items-center justify-center bg-surface-muted text-xl font-semibold text-ink-muted",
            )}
        >
            {name.slice(0, 1).toUpperCase()}
        </span>
    );
}
