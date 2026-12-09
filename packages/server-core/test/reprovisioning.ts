import type { Publisher } from "../src/publishing/publisher";
import { reprovisionArtifact } from "../src/reprovisioning/reprovision";
import { buildFixtureIpa, type FixtureIpaOptions } from "../src/testing/fixtures/ipa";
import type { TestContext } from "./context";
import { boxie, sha256Hex, stageIpa } from "./publishing";

/** Stages `options` (over boxie's) signed again, and re-provisions the artifact with it. */
export async function reprovisionFixture(
    context: TestContext,
    publisher: Publisher,
    artifactId: string,
    options: Partial<FixtureIpaOptions> = {},
) {
    const bytes = buildFixtureIpa({ ...boxie, ...options });
    const uploadId = await stageIpa(context, publisher, bytes);
    const receipt = await reprovisionArtifact(context, publisher, uploadId, { artifactId });
    return { uploadId, bytes, sha256: sha256Hex(bytes), receipt };
}
