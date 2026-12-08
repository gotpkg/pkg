import { encode } from "uqr";

/** `text` as a QR code, for scanning with a phone. */
export function QrCode({ text, label }: { text: string; label: string }) {
    const { data, size } = encode(text, { border: 2 });
    const cells = data.flatMap((row, y) =>
        row.flatMap((dark, x) => (dark ? [`M${x} ${y}h1v1h-1z`] : [])),
    );
    return (
        <svg
            role="img"
            aria-label={label}
            viewBox={`0 0 ${size} ${size}`}
            className="size-48 rounded-md bg-white p-1"
            shapeRendering="crispEdges"
        >
            <path d={cells.join("")} fill="#000" />
        </svg>
    );
}
