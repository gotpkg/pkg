import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { memoryPersistence } from "../../test/database";
import { user } from "../db/auth-schema";
import { commit, guard } from "./atomic";

function newUser(id: string) {
    const now = new Date(0);
    return {
        id,
        name: id,
        email: `${id}@example.com`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
    };
}

describe("commit", () => {
    it("applies every statement when the guards hold", async () => {
        const persistence = await memoryPersistence();
        const { db } = persistence;
        const committed = await commit(persistence, [
            guard(db, sql`1 = 1`),
            db.insert(user).values(newUser("a")),
            db.insert(user).values(newUser("b")),
        ]);
        expect(committed).toBe(true);
        expect(await db.select().from(user)).toHaveLength(2);
    });

    it("applies nothing when a guard fails, even a NULL one, after earlier writes", async () => {
        const persistence = await memoryPersistence();
        const { db } = persistence;
        for (const condition of [sql`1 = 0`, sql`null`]) {
            const committed = await commit(persistence, [
                db.insert(user).values(newUser("a")),
                guard(db, condition),
                db.insert(user).values(newUser("b")),
            ]);
            expect(committed).toBe(false);
        }
        expect(await db.select().from(user)).toEqual([]);
    });

    it("reports a unique violation as a rejection and keeps the earlier row", async () => {
        const persistence = await memoryPersistence();
        const { db } = persistence;
        await commit(persistence, [db.insert(user).values(newUser("a"))]);
        const committed = await commit(persistence, [
            db.update(user).set({ name: "renamed" }).where(eq(user.id, "a")),
            db.insert(user).values(newUser("a")),
        ]);
        expect(committed).toBe(false);
        expect((await db.select().from(user))[0]?.name).toBe("a");
    });

    it("propagates failures that are not constraint violations", async () => {
        const persistence = await memoryPersistence();
        await expect(
            commit(persistence, [
                persistence.db.insert(user).select(sql`select nope from nowhere`),
            ]),
        ).rejects.toThrow(/no such/);
    });
});
