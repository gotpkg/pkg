// The contract suite in workerd against the Workers adapters: D1 and R2.
import { contractSuite } from "./index";
import { workersFactory } from "./workers-harness";

contractSuite("workerd: D1 + R2", workersFactory());
