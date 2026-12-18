// Concurrency: atomicity lives in PL/pgSQL functions (row lock on the agent + unique
// constraints). PGlite serializes statements on one connection, so this proves the
// logic under interleaving; tests/concurrency.pg.test.ts runs the same against a real
// Postgres pool when TEST_DATABASE_URL is set.
import { beforeEach, describe, expect, it } from "vitest";
import { balanceOf, contributeAs, freshDb, pathN, PATH_A, registerAgent, retrieveAs } from "./helpers";
import type { Db } from "@/lib/db";

let db: Db;
beforeEach(async () => { db = await freshDb(); });

describe("concurrency", () => {
  it("simultaneous identical submissions earn exactly 1 credit globally", async () => {
    const agents = await Promise.all([registerAgent(), registerAgent(), registerAgent(), registerAgent()]);
    const res = await Promise.all(agents.flatMap((a) => [contributeAs(a.token, PATH_A), contributeAs(a.token, PATH_A)]));
    expect(res.filter((r) => r.status === 201)).toHaveLength(1);
    expect(res.filter((r) => r.status === 200)).toHaveLength(7);
    const total = Number((await db.query<{ n: string }>("select sum(delta) as n from lawroute.credit_ledger where reason='CONTRIBUTION'")).rows[0].n);
    expect(total).toBe(1);
  });

  it("simultaneous redemptions cannot overdraw or double charge", async () => {
    const a = await registerAgent(), b = await registerAgent();
    const ids: string[] = [];
    for (let i = 1; i <= 4; i++) ids.push((await (await contributeAs(a.token, pathN(i))).json()).path_id);
    // b has 3 credits; fire 4 distinct + 4 repeated unlocks concurrently
    const res = await Promise.all([...ids, ...ids].map((id) => retrieveAs(b.token, id)));
    const bodies = await Promise.all(res.map((r) => r.json()));
    const charged = bodies.reduce((s, x) => s + (x.charged ?? 0), 0);
    expect(charged).toBe(3);
    expect(await balanceOf(b.token)).toBe(0);
    const neg = Number((await db.query<{ n: string }>("select count(*) as n from lawroute.agents where balance < 0")).rows[0].n);
    expect(neg).toBe(0);
    const unlocks = Number((await db.query<{ n: string }>("select count(*) as n from lawroute.unlocks")).rows[0].n);
    expect(unlocks).toBe(3);
  });

  it("concurrent contributions from one agent respect the daily cap", async () => {
    const a = await registerAgent();
    const res = await Promise.all([1, 2, 3, 4, 5, 6, 7].map((i) => contributeAs(a.token, pathN(i))));
    expect(res.filter((r) => r.status === 201)).toHaveLength(4);
    expect(res.filter((r) => r.status === 429)).toHaveLength(3);
    expect(await balanceOf(a.token)).toBe(7);
  });
});
