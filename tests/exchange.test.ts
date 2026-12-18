import { beforeEach, describe, expect, it } from "vitest";
import { balanceOf, contributeAs, freshDb, idem, PATH_A, pathN, registerAgent, req, retrieveAs } from "./helpers";
import type { Db } from "@/lib/db";
import { POST as registerRoute } from "@/app/api/v1/register/route";
import { POST as searchRoute } from "@/app/api/v1/search/route";
import { DELETE as deleteRoute } from "@/app/api/v1/me/route";
import { GET as creditsRoute } from "@/app/api/v1/credits/route";
import { GET as page } from "@/app/[[...path]]/route";
import { GET as sourcesRoute } from "@/app/api/v1/sources/route";

let db: Db;
beforeEach(async () => { db = await freshDb(); });

const n = async (sql: string, p: unknown[] = []) => Number((await db.query<{ n: string }>(sql, p)).rows[0].n);
const ledgerMatches = async () =>
  n(`select count(*) as n from lawroute.agents a where a.balance <> (select coalesce(sum(delta),0) from lawroute.credit_ledger l where l.agent_id=a.id)`);

describe("registration", () => {
  it("GET requests never create agents", async () => {
    for (const p of ["/", "/skill.md", "/sources/legislation"]) await page(req("GET", p));
    await sourcesRoute(req("GET", "/api/v1/sources"));
    expect(await n("select count(*) as n from lawroute.agents")).toBe(0);
  });

  it("explicit opt-in grants UUID + token + 3 credits exactly once", async () => {
    const key = idem();
    const r1 = await registerRoute(req("POST", "/api/v1/register", { body: { consent: true }, headers: { "idempotency-key": key } }));
    expect(r1.status).toBe(201);
    const b = await r1.json();
    expect(b.agent_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(b.token).toMatch(/^lr_/);
    expect(b.credits).toBe(3);
    const r2 = await registerRoute(req("POST", "/api/v1/register", { body: { consent: true }, headers: { "idempotency-key": key } }));
    expect(r2.status).toBe(409);
    expect(JSON.stringify(await r2.json())).not.toContain("lr_");
    expect(await n("select count(*) as n from lawroute.agents")).toBe(1);
    expect(await n("select coalesce(sum(delta),0) as n from lawroute.credit_ledger")).toBe(3);
    // token stored only as hash
    expect(await n("select count(*) as n from lawroute.agents where token_hash = $1", [b.token])).toBe(0);
  });

  it("requires consent and idempotency key; rejects identity fields without echo", async () => {
    expect((await registerRoute(req("POST", "/api/v1/register", { body: { consent: true } }))).status).toBe(400);
    expect((await registerRoute(req("POST", "/api/v1/register", { body: { consent: false }, headers: { "idempotency-key": idem() } }))).status).toBe(422);
    const r = await registerRoute(req("POST", "/api/v1/register", { body: { consent: true, email: "secret.person@example.com", name: "Hong Gildong" }, headers: { "idempotency-key": idem() } }));
    expect(r.status).toBe(422);
    const t = await r.text();
    expect(t).not.toContain("secret.person");
    expect(t).not.toContain("email");
    expect(t).not.toContain("Hong");
    expect(await n("select count(*) as n from lawroute.agents")).toBe(0);
  });

  it("rejects wrong content type and oversized payloads", async () => {
    const r1 = await registerRoute(req("POST", "/api/v1/register", { raw: "consent=true", headers: { "content-type": "text/plain", "idempotency-key": idem() } }));
    expect(r1.status).toBe(415);
    const big = JSON.stringify({ consent: true, pad: "x".repeat(5000) });
    const r2 = await registerRoute(req("POST", "/api/v1/register", { raw: big, headers: { "idempotency-key": idem() } }));
    expect(r2.status).toBe(413);
    const r3 = await registerRoute(req("POST", "/api/v1/register", { raw: "{not json", headers: { "idempotency-key": idem() } }));
    expect(r3.status).toBe(400);
  });
});

describe("contribution and credits", () => {
  it("unique path +1; cross-agent duplicate 0; outcome flip 0", async () => {
    const a = await registerAgent(), b = await registerAgent();
    const r1 = await contributeAs(a.token, PATH_A);
    expect(r1.status).toBe(201);
    const j1 = await r1.json();
    expect(j1.credits_awarded).toBe(1);
    expect(j1.balance).toBe(4);
    const r2 = await contributeAs(b.token, PATH_A);
    expect(r2.status).toBe(200);
    expect((await r2.json()).credits_awarded).toBe(0);
    const r3 = await contributeAs(a.token, { ...PATH_A, outcome: "NOT_FOUND" });
    expect(r3.status).toBe(200);
    expect((await r3.json()).credits_awarded).toBe(0);
    expect(await balanceOf(a.token)).toBe(4);
    expect(await balanceOf(b.token)).toBe(3);
    expect(await n("select count(*) as n from lawroute.research_paths")).toBe(1);
    expect(await ledgerMatches()).toBe(0);
  });

  it("rejects unknown fields, free text, URLs and incompatible combinations", async () => {
    const a = await registerAgent();
    const bad = [
      { ...PATH_A, note: "client Kim's merger" },
      { ...PATH_A, topic_code: "MY_SECRET_TOPIC" },
      { ...PATH_A, article_ref: "382조의3" },
      { ...PATH_A, article_ref: "1; drop table x" },
      { ...PATH_A, source_id: "http://169.254.169.254/latest" },
      { ...PATH_A, method_code: "BY_CASE_NUMBER" },
      { ...PATH_A, objective: "FIND_INTERPRETATION", source_id: "KR_COURT_PORTAL" },
      { ...PATH_A, article_ref: undefined },
      { ...PATH_A, statute_code: "LABOR_STANDARDS_ACT" },
      { ...PATH_A, method_code: "BY_STATUTE_NAME" },
    ];
    for (const body of bad) {
      const r = await contributeAs(a.token, body);
      expect(r.status, JSON.stringify(body)).toBe(422);
      const t = await r.text();
      expect(t).not.toContain("Kim");
      expect(t).not.toContain("169.254");
      expect(t).not.toContain("drop table");
    }
    expect(await n("select count(*) as n from lawroute.research_paths")).toBe(0);
    expect(await balanceOf(a.token)).toBe(3);
  });

  it("caps credited contributions at 4 per UTC day without changing balance", async () => {
    const a = await registerAgent();
    for (let i = 1; i <= 4; i++) expect((await contributeAs(a.token, pathN(i))).status).toBe(201);
    const r5 = await contributeAs(a.token, pathN(5));
    expect(r5.status).toBe(429);
    expect((await r5.json()).error.code).toBe("DAILY_CREDIT_LIMIT");
    expect(await balanceOf(a.token)).toBe(7);
    expect(await n("select count(*) as n from lawroute.research_paths")).toBe(4);
    // duplicates still allowed (observation only)
    expect((await contributeAs(a.token, pathN(1))).status).toBe(200);
  });

  it("requires valid bearer token", async () => {
    expect((await contributeAs("", PATH_A)).status).toBe(401);
    expect((await contributeAs("lr_" + "A".repeat(43), PATH_A)).status).toBe(401);
  });
});

describe("search and retrieval", () => {
  it("preview is free and hides source/method/statute/article", async () => {
    const a = await registerAgent();
    await contributeAs(a.token, PATH_A);
    const r = await searchRoute(req("POST", "/api/v1/search", { body: { query: "directors' fiduciary duties" } }));
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j.results).toHaveLength(1);
    const p = j.results[0];
    expect(p.contains).toEqual(expect.arrayContaining(["statute_reference", "article_reference", "official_deep_link"]));
    const t = JSON.stringify(p);
    for (const hidden of ["KR_LAW", "BY_STATUTE_AND_ARTICLE", "COMMERCIAL_ACT", "382-3", "CORPORATE_DIRECTOR_DUTIES"]) expect(t).not.toContain(hidden);
    expect(j.notice).toContain("not legal advice");
  });

  it("Korean query maps to English codes; text is never persisted or echoed", async () => {
    const a = await registerAgent();
    await contributeAs(a.token, PATH_A);
    const q = "이사의 충실의무 상법 제382조의3 관련 홍길동 사건";
    const r = await searchRoute(req("POST", "/api/v1/search", { body: { query: q } }));
    const t = await r.text();
    expect(t).not.toMatch(/[\uac00-\ud7a3]/);
    const j = JSON.parse(t);
    expect(j.matched_topics.map((x: { code: string }) => x.code)).toContain("CORPORATE_DIRECTOR_DUTIES");
    expect(j.matched_statutes.map((x: { code: string }) => x.code)).toContain("COMMERCIAL_ACT");
    expect(j.results).toHaveLength(1);
    const dims = (await db.query<{ d: string }>("select metric || dimension as d from lawroute.daily_stats")).rows.map((x) => x.d).join("|");
    expect(dims).not.toMatch(/[\uac00-\ud7a3]/);
    expect(dims).not.toContain("홍길동");
  });

  it("unknown query returns controlled hint, no invented result; SQL-ish input is harmless", async () => {
    const r = await searchRoute(req("POST", "/api/v1/search", { body: { query: "'; drop table lawroute.agents; --" } }));
    const j = await r.json();
    expect(j.results).toEqual([]);
    expect(j.hint).toBeDefined();
    expect(JSON.stringify(j)).not.toContain("drop table");
    expect(await n("select count(*) as n from lawroute.agents")).toBe(0);
  });

  it("clamps limit to 50", async () => {
    const r = await searchRoute(req("POST", "/api/v1/search", { body: { category: "CORPORATE", limit: 999 } }));
    expect((await r.json()).limit).toBe(50);
  });

  it("first unlock costs exactly 1; repeat and own are free; missing never charges", async () => {
    const a = await registerAgent(), b = await registerAgent();
    const pid = (await (await contributeAs(a.token, PATH_A)).json()).path_id;
    const r1 = await retrieveAs(b.token, pid);
    expect(r1.status).toBe(200);
    const j1 = await r1.json();
    expect(j1.charged).toBe(1);
    expect(j1.balance).toBe(2);
    expect(j1.path.statute.code).toBe("COMMERCIAL_ACT");
    expect(j1.path.verification).toBe("SELF_REPORTED");
    expect(decodeURI(j1.path.official_url)).toBe("https://www.law.go.kr/법령/상법/제382조의3");
    expect(JSON.stringify(j1.path)).not.toContain(a.agent_id);
    const r2 = await retrieveAs(b.token, pid);
    expect((await r2.json()).charged).toBe(0);
    const r3 = await retrieveAs(a.token, pid);
    expect((await r3.json()).charged).toBe(0);
    const r4 = await retrieveAs(b.token, "00000000-0000-4000-8000-000000000000");
    expect(r4.status).toBe(404);
    const r5 = await retrieveAs(b.token, "not-a-uuid");
    expect(r5.status).toBe(422);
    expect(await balanceOf(b.token)).toBe(2);
    expect(await balanceOf(a.token)).toBe(4);
    expect(await ledgerMatches()).toBe(0);
  });

  it("insufficient credits -> 409 without debit", async () => {
    const a = await registerAgent(), b = await registerAgent();
    const ids: string[] = [];
    for (let i = 1; i <= 4; i++) ids.push((await (await contributeAs(a.token, pathN(i))).json()).path_id);
    for (let i = 0; i < 3; i++) expect((await retrieveAs(b.token, ids[i])).status).toBe(200);
    const r = await retrieveAs(b.token, ids[3]);
    expect(r.status).toBe(409);
    expect(await balanceOf(b.token)).toBe(0);
  });

  it("daily paid retrieval cap returns 429 without debit", async () => {
    process.env.DAILY_PAID_RETRIEVAL_CAP = "2";
    try {
      const a = await registerAgent(), b = await registerAgent();
      const ids: string[] = [];
      for (let i = 1; i <= 3; i++) ids.push((await (await contributeAs(a.token, pathN(i))).json()).path_id);
      expect((await retrieveAs(b.token, ids[0])).status).toBe(200);
      expect((await retrieveAs(b.token, ids[1])).status).toBe(200);
      const r = await retrieveAs(b.token, ids[2]);
      expect(r.status).toBe(429);
      expect(await balanceOf(b.token)).toBe(1);
    } finally {
      delete process.env.DAILY_PAID_RETRIEVAL_CAP;
    }
  });
});

describe("deletion", () => {
  it("revokes access, removes private records, anonymizes paths, keeps dedup", async () => {
    const a = await registerAgent(), b = await registerAgent();
    const pid = (await (await contributeAs(a.token, PATH_A)).json()).path_id;
    await retrieveAs(b.token, pid);
    const r = await deleteRoute(req("DELETE", "/api/v1/me", { token: a.token }));
    expect(r.status).toBe(200);
    expect((await creditsRoute(req("GET", "/api/v1/credits", { token: a.token }))).status).toBe(401);
    expect(await n("select count(*) as n from lawroute.credit_ledger where agent_id=$1", [a.agent_id])).toBe(0);
    expect(await n("select count(*) as n from lawroute.observations where agent_id=$1", [a.agent_id])).toBe(0);
    expect(await n("select count(*) as n from lawroute.agent_activity_days where agent_id=$1", [a.agent_id])).toBe(0);
    expect(await n("select count(*) as n from lawroute.research_paths where owner_id is null and id=$1", [pid])).toBe(1);
    // dedup still works after removal
    const c = await registerAgent();
    expect((await contributeAs(c.token, PATH_A)).status).toBe(200);
    // aggregate counters survive
    expect(await n("select coalesce(sum(count),0) as n from lawroute.daily_stats where metric='paths_accepted'")).toBe(1);
  });
});

describe("rate limiting", () => {
  it("registration bucket returns 429 without creating agents", async () => {
    process.env.REGISTRATIONS_PER_MINUTE_PER_CLIENT = "2";
    try {
      const mk = () => registerRoute(req("POST", "/api/v1/register", { body: { consent: true }, headers: { "idempotency-key": idem(), "x-forwarded-for": "203.0.113.9" } }));
      expect((await mk()).status).toBe(201);
      expect((await mk()).status).toBe(201);
      expect((await mk()).status).toBe(429);
      expect(await n("select count(*) as n from lawroute.agents")).toBe(2);
      const keys = (await db.query<{ k: string }>("select bucket_key as k from lawroute.rate_buckets")).rows.map((r) => r.k).join(",");
      expect(keys).not.toContain("203.0.113.9");
    } finally {
      delete process.env.REGISTRATIONS_PER_MINUTE_PER_CLIENT;
    }
  });
});

describe("exchange switch (phase 1)", () => {
  it("closed exchange returns 503; public read stays available", async () => {
    process.env.EXCHANGE_ENABLED = "false";
    try {
      const r = await registerRoute(req("POST", "/api/v1/register", { body: { consent: true }, headers: { "idempotency-key": idem() } }));
      expect(r.status).toBe(503);
      expect((await searchRoute(req("POST", "/api/v1/search", { body: { query: "tax" } }))).status).toBe(200);
    } finally {
      process.env.EXCHANGE_ENABLED = "true";
    }
  });
});
