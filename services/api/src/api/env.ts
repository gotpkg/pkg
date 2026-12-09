import type { Caller } from "./security";

/** What every API handler sees: the caller the operation's security resolved. */
export type ApiEnv = {
    Variables: { caller: Caller };
};
