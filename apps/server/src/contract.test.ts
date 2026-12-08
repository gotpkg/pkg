import { contractSuite } from "@gotpkg/store-api/contract";

import { nodeHarnessFactory } from "./testing/contract-harness";

contractSuite("node: SQLite + filesystem", nodeHarnessFactory({ STORE_STORAGE: "filesystem" }));
