// Only for `mise run store:auth:schema`: Better Auth's CLI reads the plugins from this instance to
// write store-core's src/db/auth-schema.ts. The store builds its own instance with `createAuth`.
import { createAuth } from "../src/auth/auth";
import { offlineStoreContext } from "./offline-context";

export const auth = createAuth({
    context: offlineStoreContext(),
    clientAddressHeader: "cf-connecting-ip",
});
