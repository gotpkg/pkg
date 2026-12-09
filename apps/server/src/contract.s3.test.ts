import { contractSuite } from "@gotpkg/server-api/contract";
import { inject } from "vitest";

import { nodeHarnessFactory } from "./testing/contract-harness";

const s3 = inject("s3");

contractSuite(
    "node: SQLite + S3",
    nodeHarnessFactory({
        PKG_SERVER_STORAGE: "s3",
        PKG_SERVER_S3_ENDPOINT: s3.endpoint,
        PKG_SERVER_S3_BUCKET: s3.bucket,
        PKG_SERVER_S3_REGION: s3.region,
        PKG_SERVER_S3_ACCESS_KEY_ID: s3.accessKeyId,
        PKG_SERVER_S3_SECRET_ACCESS_KEY: s3.secretAccessKey,
    }),
);
