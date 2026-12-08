import { cx } from "../styles/cva.config";

/** A member's photo, or their initials when they have none. */
export function Avatar({
    name,
    initials,
    imageUrl,
    className,
}: {
    name: string;
    initials: string;
    imageUrl: string | null;
    className?: string;
}) {
    const shape = cx("size-10 shrink-0 rounded-full", className);
    if (imageUrl !== null) {
        return <img src={imageUrl} alt={name} className={cx(shape, "object-cover")} />;
    }
    return (
        <svg role="img" aria-label={name} viewBox="0 0 40 40" className={cx(shape, "bg-accent/15")}>
            <text
                x="50%"
                y="50%"
                dominantBaseline="central"
                textAnchor="middle"
                className="fill-accent text-[15px] font-semibold"
            >
                {initials}
            </text>
        </svg>
    );
}
