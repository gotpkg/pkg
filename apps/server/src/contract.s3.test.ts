import { contractSuite } from "@gotpkg/store-api/contract";
import { inject } from "vitest";

import { nodeHarnessFactory } from "./testing/contract-harness";

const s3 = inject("s3");

contractSuite(
    "node: SQLite + S3",
    nodeHarnessFactory({
        STORE_STORAGE: "s3",
        STORE_S3_ENDPOINT: s3.endpoint,
        STORE_S3_BUCKET: s3.bucket,
        STORE_S3_REGION: s3.region,
        STORE_S3_ACCESS_KEY_ID: s3.accessKeyId,
        STORE_S3_SECRET_ACCESS_KEY: s3.secretAccessKey,
    }),
);
