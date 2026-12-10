import type { ReprovisionReceipt, ServerContext } from "@gotpkg/server-core";

import { readArtifactIpa, reprovisionArtifact } from "@gotpkg/server-core";

import type { ApiEnv } from "../env";
import type { RouteHandlers } from "../generated/hono.gen";
import type { ReprovisionReceipt as WireReceipt } from "../generated/types.gen";

import { publisherOf } from "../caller";
import { uncheckedResponse } from "../generated/hono.gen";

type Operations = "downloadArtifactIpa" | "reprovisionArtifact";

export function reprovisioningHandlers(
    context: ServerContext,
): Pick<RouteHandlers<ApiEnv>, Operations> {
    return {
        async downloadArtifactIpa(c) {
            const ipa = await readArtifactIpa(
                context,
                publisherOf(c),
                c.req.valid("param").artifactId,
            );
            // A stream from private storage: the typed helpers cannot carry one.
            return uncheckedResponse(
                new Response(ipa.body, {
                    headers: {
                        "Content-Type": "application/octet-stream",
                        "Content-Length": String(ipa.size),
                        "Cache-Control": "private, no-store",
                    },
                }),
            );
        },

        async reprovisionArtifact(c) {
            const receipt = await reprovisionArtifact(
                context,
                publisherOf(c),
                c.req.valid("param").uploadId,
                { artifactId: c.req.valid("json").artifactId },
            );
            return c.json(presentReprovisionReceipt(receipt), 200);
        },
    };
}

function presentReprovisionReceipt(receipt: ReprovisionReceipt): WireReceipt {
    return {
        ...receipt,
        artifact: {
            ...receipt.artifact,
            profileExpiresAt: receipt.artifact.profileExpiresAt.toISOString(),
            reprovisionedAt: receipt.artifact.reprovisionedAt.toISOString(),
        },
        devices: { added: [...receipt.devices.added], removed: [...receipt.devices.removed] },
    };
}
