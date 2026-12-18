// Runs only with TEST_DATABASE_URL and TEST_DATABASE_ALLOW_TRUNCATE=1.
// WARNING: it TRUNCATES every table in schema "lawroute" before and after the run.
// Use a disposable database, or the production one only before any real data exists.
// Uses a real connection pool so function calls execute truly in parallel.
import { describe, expect, it } from "vitest";
import { contributeAs, PATH_A, registerAgent } from "./helpers";
import { migrate, setDb } from "@/lib/db";

const url = process.env.TEST_DATABASE_URL;
const allowed = process.env.TEST_DATABASE_ALLOW_TRUNCATE === "1";

const TABLES = [
  "credit_ledger", "unlocks", "observations", "research_paths", "registration_keys",
  "agent_activity_days", "daily_stats", "rate_buckets", "agents",
].map((t) => `lawroute.${t}`).join(", ");

describe.skipIf(!url || !allowed)("concurrency on real Postgres", () => {
  it("parallel duplicate submissions from 10 agents earn 1 credit", async () => {
    const pg = (await import("pg")).default;
    const local = /@(localhost|127\.0\.0\.1)[:/]/.test(url!);
    const pool = new pg.Pool({ connectionString: url, max: 10, ssl: local ? false : { rejectUnauthorized: false } });
    try {
      await migrate(pool as never);
      await pool.query(`truncate ${TABLES}`);
      setDb(pool as never);
      process.env.RATE_LIMIT_SECRET = "x".repeat(40);
      process.env.EXCHANGE_ENABLED = "true";
      const agents = await Promise.all(Array.from({ length: 10 }, () => registerAgent()));
      const res = await Promise.all(agents.map((a) => contributeAs(a.token, PATH_A)));
      expect(res.filter((r) => r.status === 201)).toHaveLength(1);
      expect(res.filter((r) => r.status === 200)).toHaveLength(9);
      const r = await pool.query("select sum(delta)::int as n from lawroute.credit_ledger where reason='CONTRIBUTION'");
      expect(r.rows[0].n).toBe(1);
      const p = await pool.query("select count(*)::int as n, max(obs_found)::int as f from lawroute.research_paths");
      expect(p.rows[0]).toEqual({ n: 1, f: 10 });
    } finally {
      await pool.query(`truncate ${TABLES}`).catch(() => {});
      setDb(undefined);
      await pool.end();
    }
  }, 60_000);
});
