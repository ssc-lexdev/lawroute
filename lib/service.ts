// Business logic shared by the REST API and the MCP server.
import { createHash, randomUUID } from "node:crypto";
import { config, VERSION } from "./config";
import { getDb } from "./db";
import { HttpError } from "./http";
import {
  articleLabel, categoryByCode, mapQuery, methodByCode, objectiveByCode, officialUrl, outcomeByCode,
  publicSource, publicTopic, publicVocabulary, sourceById, sources, statuteByCode, topicByCode,
} from "./registry";
import { checkCompatibility, ContributionSchema, fieldErrors, RegisterSchema, RetrieveSchema, SearchSchema } from "./validate";
import { newToken, sha256 } from "./security";

export function requireExchange() {
  if (!config.exchangeEnabled)
    throw new HttpError(503, "EXCHANGE_NOT_OPEN", "The research-path exchange is not open yet. Public sources, guides and search remain available.");
}

export async function bump(metric: string, dimension = "", n = 1) {
  const db = await getDb();
  await db.query("select lawroute.bump($1, $2, $3)", [metric, dimension, n]);
}

/** Best-effort aggregate counter; never fails the request. */
export async function count(metric: string, dimension = "") {
  try {
    await bump(metric, dimension);
  } catch {
    /* counters are non-critical */
  }
}

export function status() {
  return {
    service: "LawRoute",
    version: VERSION,
    exchange_enabled: config.exchangeEnabled,
    limits: {
      starter_credits: config.starterCredits,
      daily_contribution_credit_cap: config.dailyContributionCap,
      daily_paid_retrieval_cap: config.dailyRetrievalCap,
    },
    docs: { agent_guide: `${config.baseUrl}/skill.md`, openapi: `${config.baseUrl}/openapi.json`, mcp: `${config.baseUrl}/api/mcp`, a2a_agent_card: `${config.baseUrl}/.well-known/agent-card.json` },
  };
}

export function listSources() {
  return { sources: sources.map(publicSource) };
}

export function listVocabulary() {
  return publicVocabulary();
}

// ------------------------------------------------------------------ registration

export async function register(body: unknown, idempotencyKey: string | null, defaultChannel: string) {
  requireExchange();
  const parsed = RegisterSchema.safeParse(body);
  if (!parsed.success) throw new HttpError(422, "VALIDATION_FAILED", "Registration requires {\"consent\": true}.", fieldErrors(parsed.error));
  if (!idempotencyKey || !/^[A-Za-z0-9_-]{16,128}$/.test(idempotencyKey))
    throw new HttpError(400, "IDEMPOTENCY_KEY_REQUIRED", "Send a random Idempotency-Key header (16-128 chars of A-Z a-z 0-9 _ -).");
  const token = newToken();
  const agentId = randomUUID();
  const db = await getDb();
  const r = await db.query<{ r: { status: string; agent_id?: string; balance?: number } }>(
    "select lawroute.register_agent($1, $2, $3, $4, $5, $6) as r",
    [sha256("idem:" + idempotencyKey), sha256(token), agentId, parsed.data.channel ?? defaultChannel, config.starterCredits, config.registrationKeyTtlSeconds],
  );
  const res = r.rows[0].r;
  if (res.status === "replay")
    throw new HttpError(409, "REGISTRATION_ALREADY_COMPLETED",
      "This Idempotency-Key was already used. The token is shown only once and is not stored; if it was lost, register again with a new key.");
  return { agent_id: agentId, token, credits: res.balance ?? 0, token_notice: "Store this token securely. It is shown once and never sent to third parties. Send it as 'Authorization: Bearer <token>'." };
}

// ------------------------------------------------------------------ search

type PathRow = {
  id: string; category: string; topic_code: string; objective: string; source_id: string; method_code: string;
  statute_code: string | null; article_ref: string | null; initial_outcome: string;
  obs_found: number; obs_not_found: number; obs_uncertain: number; created_at: string | Date;
};

function contains(p: PathRow): string[] {
  const c = ["official_source", "search_method", "reported_outcome"];
  if (p.statute_code) c.push("statute_reference");
  if (p.article_ref) c.push("article_reference");
  if (p.source_id === "KR_LAW" && p.statute_code) c.push("official_deep_link");
  return c;
}

function monthOf(d: string | Date) {
  return new Date(d).toISOString().slice(0, 7);
}

/** Preview deliberately omits topic, source, method, statute and article (reduced enumeration). */
function preview(p: PathRow) {
  return {
    path_id: p.id,
    category: p.category,
    category_label: categoryByCode.get(p.category)?.label ?? p.category,
    objective: p.objective,
    objective_label: objectiveByCode.get(p.objective)?.label ?? p.objective,
    contains: contains(p),
    reports: p.obs_found + p.obs_not_found + p.obs_uncertain,
    shared_month: monthOf(p.created_at),
  };
}

export async function search(body: unknown) {
  const parsed = SearchSchema.safeParse(body);
  if (!parsed.success) throw new HttpError(422, "VALIDATION_FAILED", "Invalid search request.", fieldErrors(parsed.error));
  const { query, category, objective } = parsed.data;
  const limit = Math.min(parsed.data.limit ?? 10, 50);
  const offset = parsed.data.offset ?? 0;
  // The query text is used only here, in memory. It is not stored, logged or echoed.
  const mapped = query ? mapQuery(query) : { topicCodes: [], statuteCodes: [] };
  const matchedTopics = mapped.topicCodes.map((c) => publicTopic(topicByCode.get(c)!));
  const matchedStatutes = mapped.statuteCodes.map((c) => ({ code: c, name_en: statuteByCode.get(c)!.name_en }));

  await count("search_requests");
  if (query && !mapped.topicCodes.length && !mapped.statuteCodes.length) await count("search_unmatched");
  for (const t of mapped.topicCodes) await count("search_topic", t);
  for (const s of mapped.statuteCodes) await count("search_statute", s);

  const conds: string[] = [];
  const params: unknown[] = [];
  if (query) {
    if (!mapped.topicCodes.length && !mapped.statuteCodes.length) {
      return searchResult([], 0, matchedTopics, matchedStatutes, limit, offset, true);
    }
    params.push(mapped.topicCodes, mapped.statuteCodes);
    conds.push(`(topic_code = any($${params.length - 1}::text[]) or statute_code = any($${params.length}::text[]))`);
  }
  if (category) { params.push(category); conds.push(`category = $${params.length}`); }
  if (objective) { params.push(objective); conds.push(`objective = $${params.length}`); }
  const where = conds.length ? "where " + conds.join(" and ") : "";
  const db = await getDb();
  const total = Number((await db.query<{ n: string }>(`select count(*) as n from lawroute.research_paths ${where}`, params)).rows[0].n);
  params.push(limit, offset);
  const rows = (await db.query<PathRow>(
    `select * from lawroute.research_paths ${where}
     order by (obs_found + obs_not_found + obs_uncertain) desc, created_at desc, id
     limit $${params.length - 1} offset $${params.length}`, params)).rows;
  return searchResult(rows, total, matchedTopics, matchedStatutes, limit, offset, false);
}

function searchResult(rows: PathRow[], total: number, matchedTopics: unknown[], matchedStatutes: unknown[], limit: number, offset: number, unmatched: boolean) {
  return {
    matched_topics: matchedTopics,
    matched_statutes: matchedStatutes,
    ...(unmatched ? { hint: "No controlled topic matched. Choose a category or topic from GET /api/v1/topics, or browse the official sources at GET /api/v1/sources." } : {}),
    total,
    limit,
    offset,
    results: rows.map(preview),
    redemption: "Each preview hides the source, method, statute and article. Unlock one full path for 1 credit via POST /api/v1/retrieve. Official sources are always free at GET /api/v1/sources.",
  };
}

// ------------------------------------------------------------------ contribute

export function canonicalHash(c: { jurisdiction: string; topic_code: string; objective: string; source_id: string; method_code: string; statute_code?: string | null; article_ref?: string | null }) {
  const identity = {
    article_ref: c.article_ref ?? null,
    jurisdiction: c.jurisdiction,
    method_code: c.method_code,
    objective: c.objective,
    source_id: c.source_id,
    statute_code: c.statute_code ?? null,
    topic_code: c.topic_code,
  }; // keys sorted; outcome is an observation, not identity
  return createHash("sha256").update(JSON.stringify(identity)).digest("hex");
}

export async function contribute(agentId: string, body: unknown) {
  requireExchange();
  const parsed = ContributionSchema.safeParse(body);
  if (!parsed.success) throw new HttpError(422, "VALIDATION_FAILED", "Contribution fields must use controlled codes from GET /api/v1/topics.", fieldErrors(parsed.error));
  const c = parsed.data;
  const compat = checkCompatibility(c);
  if (compat.length) throw new HttpError(422, "INCOMPATIBLE_FIELDS", "The combination of objective, method, source, statute and article is not allowed.", compat);
  const category = topicByCode.get(c.topic_code)!.category;
  const db = await getDb();
  const r = await db.query<{ r: { status: string; path_id?: string; credits_awarded?: number; balance?: number } }>(
    "select lawroute.contribute($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) as r",
    [agentId, randomUUID(), canonicalHash(c), c.jurisdiction, category, c.topic_code, c.objective, c.source_id, c.method_code,
      c.statute_code ?? null, c.article_ref ?? null, c.outcome, config.dailyContributionCap],
  );
  const res = r.rows[0].r;
  if (res.status === "unauthorized") throw new HttpError(401, "INVALID_TOKEN", "Token is invalid or revoked.");
  if (res.status === "daily_limit")
    throw new HttpError(429, "DAILY_CREDIT_LIMIT", `Daily limit of ${config.dailyContributionCap} credited contributions reached (UTC day). Nothing was stored.`, { balance: res.balance });
  const accepted = res.status === "accepted";
  return {
    status: accepted ? 201 : 200,
    body: {
      result: accepted ? "ACCEPTED" : "DUPLICATE",
      path_id: res.path_id,
      credits_awarded: res.credits_awarded,
      balance: res.balance,
      note: accepted
        ? "Accepted means structurally valid, not legally or factually verified."
        : "This path already exists. No credit awarded; your outcome was recorded as an observation. Duplicates do not unlock the existing path.",
    },
  };
}

// ------------------------------------------------------------------ retrieve

function fullPath(p: PathRow) {
  const src = sourceById.get(p.source_id)!;
  const m = methodByCode.get(p.method_code)!;
  const st = p.statute_code ? statuteByCode.get(p.statute_code) : undefined;
  return {
    path_id: p.id,
    jurisdiction: "KR",
    category: p.category,
    topic: publicTopic(topicByCode.get(p.topic_code)!),
    objective: { code: p.objective, label: objectiveByCode.get(p.objective)?.label },
    source: publicSource(src),
    method: { code: m.code, label: m.label, description: m.description },
    statute: st ? { code: st.code, name_en: st.name_en } : null,
    article: p.article_ref ? { ref: p.article_ref, label: articleLabel(p.article_ref) } : null,
    official_url: officialUrl(p.source_id, p.statute_code, p.article_ref),
    initial_outcome: { code: p.initial_outcome, label: outcomeByCode.get(p.initial_outcome)?.label },
    outcome_reports: { found: p.obs_found, not_found: p.obs_not_found, uncertain: p.obs_uncertain },
    verification: "SELF_REPORTED",
    shared_month: monthOf(p.created_at),
  };
}

export async function retrieve(agentId: string, body: unknown) {
  requireExchange();
  const parsed = RetrieveSchema.safeParse(body);
  if (!parsed.success) throw new HttpError(422, "VALIDATION_FAILED", "path_id must be a UUID.", fieldErrors(parsed.error));
  const db = await getDb();
  const r = await db.query<{ r: { status: string; charged?: number; access?: string; balance?: number } }>(
    "select lawroute.retrieve($1, $2, $3) as r", [agentId, parsed.data.path_id, config.dailyRetrievalCap]);
  const res = r.rows[0].r;
  switch (res.status) {
    case "unauthorized": throw new HttpError(401, "INVALID_TOKEN", "Token is invalid or revoked.");
    case "not_found": throw new HttpError(404, "PATH_NOT_FOUND", "No research path with this id. No credit was charged.");
    case "daily_limit": throw new HttpError(429, "DAILY_RETRIEVAL_LIMIT", `Daily limit of ${config.dailyRetrievalCap} paid retrievals reached (UTC day). No credit was charged.`, { balance: res.balance });
    case "insufficient": throw new HttpError(409, "INSUFFICIENT_CREDITS", "At least 1 credit is required. Contribute a new research path to earn credits.", { balance: res.balance });
  }
  const p = (await db.query<PathRow>("select * from lawroute.research_paths where id = $1", [parsed.data.path_id])).rows[0];
  return { path: fullPath(p), charged: res.charged, access: res.access, balance: res.balance };
}

export async function balance(agentId: string) {
  requireExchange();
  const db = await getDb();
  await db.query("select lawroute.touch($1)", [agentId]);
  const a = (await db.query<{ balance: number; created_at: string }>("select balance, created_at from lawroute.agents where id = $1", [agentId])).rows[0];
  if (!a) throw new HttpError(401, "INVALID_TOKEN", "Token is invalid or revoked.");
  const day = new Date().toISOString().slice(0, 10) + "T00:00:00Z";
  const credited = Number((await db.query<{ n: string }>(
    "select count(*) as n from lawroute.credit_ledger where agent_id=$1 and reason='CONTRIBUTION' and created_at >= $2", [agentId, day])).rows[0].n);
  const paid = Number((await db.query<{ n: string }>(
    "select count(*) as n from lawroute.unlocks where agent_id=$1 and created_at >= $2", [agentId, day])).rows[0].n);
  return {
    agent_id: agentId,
    credits: a.balance,
    today_utc: {
      credited_contributions: credited, credited_contributions_cap: config.dailyContributionCap,
      paid_retrievals: paid, paid_retrievals_cap: config.dailyRetrievalCap,
    },
    credit_terms: "Credits are non-monetary, non-transferable and cannot be sold or exchanged for money.",
  };
}

export async function deleteMe(agentId: string) {
  const db = await getDb();
  const r = await db.query<{ ok: boolean }>("select lawroute.delete_agent($1) as ok", [agentId]);
  if (!r.rows[0]?.ok) throw new HttpError(401, "INVALID_TOKEN", "Token is invalid or revoked.");
  return {
    deleted: true,
    effect: "Token revoked. Agent record, balance, ledger, unlocks, observations and activity days deleted. Your accepted paths remain public without any link to you. Pre-aggregated anonymous counters remain.",
  };
}

export function categoryLabel(code: string) {
  return categoryByCode.get(code)?.label ?? code;
}
