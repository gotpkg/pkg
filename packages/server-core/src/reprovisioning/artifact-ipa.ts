import type { ServerContext } from "../context";
import { ServerError } from "../errors";
import { type Publisher, requirePublisher } from "../publishing/publisher";
import { readTarget } from "./target";

export interface ArtifactIpa {
    readonly body: ReadableStream<Uint8Array>;
    readonly size: number;
    readonly sha256: string;
}

/** A build's current IPA, streamed from storage, for re-signing it. Withdrawn builds have none. */
export async function readArtifactIpa(
    context: ServerContext,
    publisher: Publisher,
    artifactId: string,
): Promise<ArtifactIpa> {
    requirePublisher(publisher);
    const { artifact } = await readTarget(context, publisher, artifactId);
    if (artifact.withdrawnAt !== null)
        throw new ServerError("artifact.not-found", "No available build has this ID.");
    const body = await context.storage.get(artifact.storageKey);
    if (!body) throw new Error(`The IPA ${artifact.storageKey} is missing from storage.`);
    return { body, size: artifact.size, sha256: artifact.sha256 };
}
