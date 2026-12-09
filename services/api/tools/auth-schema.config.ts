// Only for `mise run server:auth:schema`: Better Auth's CLI reads the plugins from this instance to
// write server-core's src/db/auth-schema.ts. The server builds its own instance with `createAuth`.
import { createAuth } from "../src/auth/auth";
import { offlineServerContext } from "./offline-context";

export const auth = createAuth({
    context: offlineServerContext(),
    clientAddressHeader: "cf-connecting-ip",
});
