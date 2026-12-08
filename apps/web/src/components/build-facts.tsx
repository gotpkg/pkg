import type { Artifact } from "../api/generated";
import { compatibilityNotice } from "../lib/compatibility";
import { deviceFamiliesLabel, formatBytes, formatVersion, signingModeLabel } from "../lib/format";
import { Time } from "./time";

const term = "text-sm text-ink-muted";
const value = "text-sm";

/** One build's facts, release notes and compatibility notices. */
export function BuildFacts({ artifact }: { artifact: Artifact }) {
    return (
        <div className="flex flex-col gap-4">
            <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1.5">
                <dt className={term}>Version</dt>
                <dd className={value}>{formatVersion(artifact)}</dd>
                <dt className={term}>Requires</dt>
                <dd className={value}>iOS {artifact.minimumOS} or later</dd>
                <dt className={term}>Runs on</dt>
                <dd className={value}>{deviceFamiliesLabel(artifact.supportedDevices)}</dd>
                <dt className={term}>Published</dt>
                <dd className={value}>
                    <Time value={artifact.publishedAt} />
                </dd>
                <dt className={term}>Size</dt>
                <dd className={value}>{formatBytes(artifact.size)}</dd>
                <dt className={term}>Signing</dt>
                <dd className={value}>{signingModeLabel(artifact.signingMode)}</dd>
                <dt className={term}>Profile expires</dt>
                <dd className={value}>
                    <Time value={artifact.profileExpiresAt} />
                </dd>
            </dl>
            {artifact.notes === "" ? null : (
                <p className="whitespace-pre-line text-sm">{artifact.notes}</p>
            )}
            {artifact.compatibilityChanges.length === 0 ? null : (
                <div
                    role="note"
                    className="flex flex-col gap-1 rounded-md border border-danger/40 bg-danger/10 px-4 py-3 text-sm"
                >
                    <p className="font-medium">This build changes how the app reaches its data</p>
                    <ul className="list-disc pl-5">
                        {artifact.compatibilityChanges.map(change => (
                            <li key={change.kind}>{compatibilityNotice(change)}</li>
                        ))}
                    </ul>
                </div>
            )}
            {artifact.provisionedDevices === null ? null : (
                <details className="text-sm">
                    <summary className="cursor-pointer">
                        Registered devices ({artifact.provisionedDevices.length})
                    </summary>
                    <ul className="mt-2 font-mono text-xs">
                        {artifact.provisionedDevices.map(device => (
                            <li key={device}>{device}</li>
                        ))}
                    </ul>
                </details>
            )}
        </div>
    );
}
