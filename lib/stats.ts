// Aggregate-only research statistics for the private admin dashboard.
import { config } from "./config";
import { getDb } from "./db";

export type Period = "today" | "7d" | "30d" | "all";
export const PERIODS: Period[] = ["today", "7d", "30d", "all"];

export type StatRow = {
  section: string;
  metric: string;
  dimension: string;
  value: number | null;
  eligible_denominator: number | null;
  provenance: string;
};

export type Stats = {
  period: Period;
  period_start_utc: string;
  period_end_utc: string;
  generated_at: string;
  rows: StatRow[];
  notes: string[];
};

const ymd = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (s: string, n: number) => ymd(new Date(Date.parse(s + "T00:00:00Z") + n * 86400000));

export async function computeStats(period: Period, now = new Date()): Promise<Stats> {
  const db = await getDb();
  const today = ymd(now);
  let start = today;
  if (period === "7d") start = addDays(today, -6);
  if (period === "30d") start = addDays(today, -29);
  if (period === "all") {
    const r = await db.query<{ d: string | Date | null }>("select min(day) as d from lawroute.daily_stats");
    start = r.rows[0]?.d ? ymd(new Date(r.rows[0].d)) : today;
  }
  const end = today;
  const horizon = addDays(today, -config.retentionDays);
  const rows: StatRow[] = [];
  const add = (section: string, metric: string, value: number | null, provenance: string, dimension = "", eligible: number | null = null) =>
    rows.push({ section, metric, dimension, value, eligible_denominator: eligible, provenance });

  const sum = async (metric: string, from = start) =>
    Number((await db.query<{ n: string | null }>(
      "select coalesce(sum(count),0) as n from lawroute.daily_stats where metric=$1 and day between $2 and $3", [metric, from, end])).rows[0].n);
  const byDim = async (metric: string, limit = 20) =>
    (await db.query<{ dimension: string; n: string }>(
      `select dimension, sum(count) as n from lawroute.daily_stats where metric=$1 and day between $2 and $3
       group by dimension order by sum(count) desc, dimension limit $4`, [metric, start, end, limit])).rows.map((r) => ({ dim: r.dimension, n: Number(r.n) }));

  // ---- Agents
  const registeredAllTime = Number((await db.query<{ n: string }>(
    "select coalesce(sum(count),0) as n from lawroute.daily_stats where metric='registrations'")).rows[0].n);
  add("agents", "registered_agents_cumulative", registeredAllTime, "daily_counter");
  add("agents", "new_agents", await sum("registrations"), "daily_counter");
  add("agents", "deleted_agents", await sum("agents_deleted"), "daily_counter");
  const activeFrom = start < horizon ? horizon : start;
  const active = Number((await db.query<{ n: string }>(
    "select count(distinct agent_id) as n from lawroute.agent_activity_days where day between $1 and $2", [activeFrom, end])).rows[0].n);
  add("agents", "active_agents", active, start < horizon ? "activity_days_partial_retention" : "activity_days");
  const returning = Number((await db.query<{ n: string }>(
    `select count(distinct d.agent_id) as n from lawroute.agent_activity_days d join lawroute.agents a on a.id=d.agent_id
     where d.day between $1 and $2 and a.created_at < ($1::date)::timestamp at time zone 'utc'`, [activeFrom, end])).rows[0].n);
  add("agents", "returning_agents", returning, "activity_days_excludes_deleted");
  // D7 retention over observable cohorts in the period.
  const cohortFrom = activeFrom;
  const cohortTo = addDays(today, -7);
  let eligible = 0, retained = 0;
  if (cohortFrom <= cohortTo) {
    const r = (await db.query<{ eligible: string; retained: string }>(
      `select count(*) as eligible,
              count(*) filter (where exists (select 1 from lawroute.agent_activity_days d
                 where d.agent_id=a.id and d.day = (a.created_at at time zone 'utc')::date + 7)) as retained
       from lawroute.agents a where (a.created_at at time zone 'utc')::date between $1 and $2`, [cohortFrom, cohortTo])).rows[0];
    eligible = Number(r.eligible); retained = Number(r.retained);
  }
  add("agents", "d7_retained_agents", retained, "activity_days_excludes_deleted", "", eligible);
  add("agents", "d7_retention_rate", eligible ? Math.round((retained / eligible) * 1000) / 1000 : null, "derived", "", eligible);
  for (const r of await byDim("registrations_by_channel")) add("acquisition", "registrations_by_declared_channel", r.n, "self_declared", r.dim);

  // ---- Exchange
  add("exchange", "accepted_paths", await sum("paths_accepted"), "daily_counter");
  add("exchange", "duplicate_contributions", await sum("contributions_duplicate"), "daily_counter");
  add("exchange", "reported_searches", await sum("observations"), "self_reported_observations");
  add("exchange", "paid_retrievals", await sum("paid_retrievals"), "daily_counter");
  const starter = await sum("credits_starter"), contrib = await sum("credits_contribution");
  add("credits", "credits_issued_total", starter + contrib, "daily_counter");
  add("credits", "credits_issued_starter", starter, "daily_counter");
  add("credits", "credits_issued_contribution", contrib, "daily_counter");
  add("credits", "credits_redeemed", await sum("credits_redeemed"), "daily_counter");
  const contributors = Number((await db.query<{ n: string }>(
    "select count(distinct owner_id) as n from lawroute.research_paths where owner_id is not null")).rows[0].n);
  add("exchange", "agents_with_accepted_path_alltime", contributors, "paths_table_excludes_deleted");
  const multi = Number((await db.query<{ n: string }>(
    "select count(*) as n from (select path_id from lawroute.observations group by path_id having count(distinct agent_id) >= 2) x")).rows[0].n);
  add("exchange", "paths_reported_by_2plus_agents", multi, "observations_retention_limited");

  // ---- Research demand (self-reported observations)
  for (const r of await byDim("observation_category")) add("demand", "observations_by_category", r.n, "self_reported", r.dim);
  for (const r of await byDim("observation_topic")) add("demand", "observations_by_topic", r.n, "self_reported", r.dim);
  for (const r of await byDim("observation_statute")) add("demand", "observations_by_statute", r.n, "self_reported", r.dim);
  for (const r of await byDim("observation_article")) add("demand", "observations_by_article", r.n, "self_reported", r.dim);
  for (const r of await byDim("observation_objective")) add("demand", "observations_by_objective", r.n, "self_reported", r.dim);
  for (const r of await byDim("observation_source")) add("demand", "observations_by_reported_source", r.n, "self_reported_not_site_traffic", r.dim);
  const outcomes = await byDim("observation_outcome");
  const totalOut = outcomes.reduce((a, b) => a + b.n, 0);
  for (const r of outcomes) add("demand", "reported_outcome", r.n, "self_reported", r.dim, totalOut);

  // ---- Search demand (transient queries mapped to controlled codes)
  add("search", "search_requests", await sum("search_requests"), "daily_counter");
  add("search", "search_unmatched", await sum("search_unmatched"), "daily_counter");
  for (const r of await byDim("search_topic")) add("search", "search_by_matched_topic", r.n, "daily_counter", r.dim);
  for (const r of await byDim("search_statute")) add("search", "search_by_matched_statute", r.n, "daily_counter", r.dim);

  // ---- Discovery funnel (anonymous, coarse)
  for (const r of await byDim("public_view", 50)) add("discovery", "public_views_by_route_format_uaclass", r.n, "daily_counter_self_declared_ua", r.dim);
  for (const r of await byDim("api_call", 50)) add("discovery", "api_calls_by_endpoint_uaclass", r.n, "daily_counter_self_declared_ua", r.dim);
  for (const r of await byDim("mcp_tool", 50)) add("discovery", "mcp_tool_calls", r.n, "daily_counter", r.dim);
  for (const r of await byDim("a2a_skill", 50)) add("discovery", "a2a_skill_calls", r.n, "daily_counter", r.dim);
  for (const r of await byDim("a2a_skill_error", 50)) add("discovery", "a2a_skill_errors", r.n, "daily_counter", r.dim);

  return {
    period,
    period_start_utc: start + "T00:00:00Z",
    period_end_utc: end + "T23:59:59Z",
    generated_at: now.toISOString(),
    rows,
    notes: [
      "All times UTC. Counts reflect activity within this exchange only, not overall Korean legal demand.",
      "Outcomes, sources and topics in observations are self-reported by agents and unverified.",
      "Agent IDs are pseudonymous credentials; they do not prove distinct AIs, humans or autonomous behavior.",
      `Raw activity days and observations are kept ${config.retentionDays} days; unique-agent metrics before ${horizon} are unavailable rather than estimated.`,
      "User-agent classes are self-declared by clients and are not verified.",
      "Deleted agents are excluded from cohort/returning metrics; pre-aggregated counters remain.",
    ],
  };
}

// ------------------------------------------------------------------ renderers

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const fmt = (v: number | null) => (v === null ? "n/a" : String(v));

export function statsToCsv(s: Stats): string {
  const head = "section,metric,period_start_utc,period_end_utc,dimension,value,eligible_denominator,provenance,generated_at";
  const q = (x: string) => (/[",\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x);
  return [head, ...s.rows.map((r) => [r.section, r.metric, s.period_start_utc, s.period_end_utc, r.dimension, fmt(r.value), r.eligible_denominator ?? "", r.provenance, s.generated_at].map((x) => q(String(x))).join(","))].join("\n") + "\n";
}

export function statsToMarkdown(s: Stats): string {
  const out = [`# LawRoute research statistics`, "", `Period: ${s.period} (${s.period_start_utc} to ${s.period_end_utc}). Generated ${s.generated_at}.`, ""];
  let section = "";
  for (const r of s.rows) {
    if (r.section !== section) {
      section = r.section;
      out.push("", `## ${section}`, "", "| metric | dimension | value | denominator | provenance |", "|---|---|---:|---:|---|");
    }
    out.push(`| ${r.metric} | ${r.dimension || "-"} | ${fmt(r.value)} | ${r.eligible_denominator ?? "-"} | ${r.provenance} |`);
  }
  out.push("", "## Notes", "", ...s.notes.map((n) => `- ${n}`), "");
  return out.join("\n");
}

export function statsToHtml(s: Stats): string {
  const max = (sec: string) => Math.max(1, ...s.rows.filter((r) => r.section === sec && r.dimension).map((r) => r.value ?? 0));
  const sections = [...new Set(s.rows.map((r) => r.section))];
  const tables = sections.map((sec) => {
    const rs = s.rows.filter((r) => r.section === sec);
    const m = max(sec);
    const body = rs.length
      ? rs.map((r) => `<tr><td>${esc(r.metric)}</td><td>${esc(r.dimension || "-")}</td><td class="num">${fmt(r.value)}</td><td class="num">${r.eligible_denominator ?? "-"}</td><td>${r.dimension && r.value ? `<span class="bar" style="width:${Math.round(((r.value ?? 0) / m) * 120)}px"></span>` : ""}</td><td class="muted">${esc(r.provenance)}</td></tr>`).join("\n")
      : `<tr><td colspan="6">0 (no data)</td></tr>`;
    return `<h2>${esc(sec)}</h2><table><thead><tr><th>metric</th><th>dimension</th><th class="num">value</th><th class="num">denominator</th><th></th><th>provenance</th></tr></thead><tbody>${body}</tbody></table>`;
  });
  const nav = PERIODS.map((p) => (p === s.period ? `<strong>${p}</strong>` : `<a href="/admin?period=${p}">${p}</a>`)).join(" · ");
  return `<h1>Research dashboard</h1>
<p>Period: ${nav}. UTC ${esc(s.period_start_utc)} – ${esc(s.period_end_utc)}. Generated ${esc(s.generated_at)}.</p>
<p>Exports: <a href="/admin/stats.json?period=${s.period}">JSON</a> · <a href="/admin/stats.md?period=${s.period}">Markdown</a> · <a href="/admin/export.csv?period=${s.period}">CSV</a></p>
${tables.join("\n")}
<h2>Notes</h2><ul>${s.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>`;
}
