import { beforeEach, describe, expect, it } from "vitest";
import { ADMIN_PASSWORD, contributeAs, freshDb, PATH_A, registerAgent, req, retrieveAs } from "./helpers";
import type { Db } from "@/lib/db";
import { GET as adminPage } from "@/app/admin/route";
import { GET as statsJson } from "@/app/admin/stats.json/route";
import { GET as statsMd } from "@/app/admin/stats.md/route";
import { GET as exportCsv } from "@/app/admin/export.csv/route";
import { computeStats } from "@/lib/stats";

let db: Db;
beforeEach(async () => { db = await freshDb(); });
const basic = (u: string, p: string) => ({ authorization: "Basic " + Buffer.from(`${u}:${p}`).toString("base64") });
const val = (s: Awaited<ReturnType<typeof computeStats>>, metric: string, dim = "") => s.rows.find((r) => r.metric === metric && r.dimension === dim)?.value;

describe("admin auth", () => {
  it("rejects anonymous and wrong credentials on every admin route", async () => {
    for (const h of [adminPage, statsJson, statsMd, exportCsv]) {
      expect((await h(req("GET", "/admin"))).status).toBe(401);
      expect((await h(req("GET", "/admin", { headers: basic("admin", "wrong") }))).status).toBe(401);
      const ok = await h(req("GET", "/admin", { headers: basic("admin", ADMIN_PASSWORD) }));
      expect(ok.status).toBe(200);
      expect(ok.headers.get("cache-control")).toBe("no-store");
      expect(ok.headers.get("x-robots-tag")).toContain("noindex");
    }
  });

  it("fails closed when admin is not configured", async () => {
    delete process.env.ADMIN_PASSWORD_SHA256;
    expect((await adminPage(req("GET", "/admin", { headers: basic("admin", ADMIN_PASSWORD) }))).status).toBe(503);
  });
});

describe("statistics", () => {
  it("empty database shows real zeros", async () => {
    const s = await computeStats("all");
    expect(val(s, "registered_agents_cumulative")).toBe(0);
    expect(val(s, "accepted_paths")).toBe(0);
    expect(val(s, "d7_retention_rate")).toBeNull();
    const html = await (await adminPage(req("GET", "/admin?period=all", { headers: basic("admin", ADMIN_PASSWORD) }))).text();
    expect(html).toContain("registered_agents_cumulative");
  });

  it("reflects actual actions; exports contain no IDs, tokens or raw queries", async () => {
    const a = await registerAgent(), b = await registerAgent();
    const pid = (await (await contributeAs(a.token, PATH_A)).json()).path_id;
    await contributeAs(b.token, { ...PATH_A, outcome: "NOT_FOUND" });
    await retrieveAs(b.token, pid);
    const s = await computeStats("today");
    expect(val(s, "registered_agents_cumulative")).toBe(2);
    expect(val(s, "new_agents")).toBe(2);
    expect(val(s, "active_agents")).toBe(2);
    expect(val(s, "accepted_paths")).toBe(1);
    expect(val(s, "reported_searches")).toBe(2);
    expect(val(s, "paid_retrievals")).toBe(1);
    expect(val(s, "credits_issued_starter")).toBe(6);
    expect(val(s, "credits_issued_contribution")).toBe(1);
    expect(val(s, "credits_redeemed")).toBe(1);
    expect(val(s, "reported_outcome", "FOUND")).toBe(1);
    expect(val(s, "reported_outcome", "NOT_FOUND")).toBe(1);
    expect(val(s, "observations_by_article", "COMMERCIAL_ACT:382-3")).toBe(2);
    expect(val(s, "paths_reported_by_2plus_agents")).toBe(1);
    for (const h of [statsJson, statsMd, exportCsv]) {
      const t = await (await h(req("GET", "/admin?period=today", { headers: basic("admin", ADMIN_PASSWORD) }))).text();
      for (const secret of [a.agent_id, b.agent_id, a.token, b.token, pid]) expect(t).not.toContain(secret);
    }
    const csv = await (await exportCsv(req("GET", "/admin/export.csv", { headers: basic("admin", ADMIN_PASSWORD) }))).text();
    expect(csv.split("\n")[0]).toBe("section,metric,period_start_utc,period_end_utc,dimension,value,eligible_denominator,provenance,generated_at");
  });

  it("D7 retention uses only observable cohorts (deterministic fixture)", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const day = (k: number) => new Date(Date.parse(today + "T00:00:00Z") + k * 86400000).toISOString().slice(0, 10);
    // cohort day -10: 3 agents, 2 active on day -3 (d+7). cohort day -5: not yet observable.
    const ids = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333", "44444444-4444-4444-8444-444444444444"];
    for (const [i, id] of ids.entries()) {
      const created = i < 3 ? day(-10) : day(-5);
      await db.query("insert into lawroute.agents (id, token_hash, created_at, balance) values ($1, $2, $3::date + time '12:00', 0)", [id, "h" + i, created]);
      await db.query("insert into lawroute.agent_activity_days values ($1, $2)", [id, created]);
    }
    await db.query("insert into lawroute.agent_activity_days values ($1, $2), ($3, $2)", [ids[0], day(-3), ids[1]]);
    const s = await computeStats("30d");
    const r = s.rows.find((x) => x.metric === "d7_retained_agents")!;
    expect(r.value).toBe(2);
    expect(r.eligible_denominator).toBe(3);
    expect(val(s, "d7_retention_rate")).toBe(0.667);
    const ret = await computeStats("7d");
    // agents active in last 7 days whose registration predates the window: ids[0], ids[1] (day -3)
    expect(val(ret, "returning_agents")).toBe(2);
  });

  it("retention job removes old raw activity but keeps aggregates", async () => {
    await db.query("insert into lawroute.agents (id, token_hash, balance) values ('55555555-5555-4555-8555-555555555555','hx',0)");
    await db.query("insert into lawroute.agent_activity_days values ('55555555-5555-4555-8555-555555555555', current_date - 200)");
    await db.query("insert into lawroute.daily_stats values (current_date - 200, 'registrations', '', 1)");
    const r = await db.query<{ r: { activity_days_deleted: number } }>("select lawroute.maintenance(90) as r");
    expect(r.rows[0].r.activity_days_deleted).toBe(1);
    const s = await computeStats("all");
    expect(val(s, "registered_agents_cumulative")).toBe(1);
  });
});
