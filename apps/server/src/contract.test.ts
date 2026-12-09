import { contractSuite } from "@gotpkg/server-api/contract";

import { nodeHarnessFactory } from "./testing/contract-harness";

contractSuite(
    "node: SQLite + filesystem",
    nodeHarnessFactory({ PKG_SERVER_STORAGE: "filesystem" }),
);
