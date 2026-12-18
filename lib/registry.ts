// Curated registries (checked-in JSON). Korean names/aliases are internal-only:
// they are used for transient query mapping and official deep links and are
// never serialized in public responses.
import sourcesJson from "@/data/source_registry.json";
import statutesJson from "@/data/statute_registry.json";
import topicsJson from "@/data/topic_registry.json";
import vocabJson from "@/data/vocabulary.json";

export type Source = (typeof sourcesJson.sources)[number];
export type Statute = (typeof statutesJson.statutes)[number];
export type Topic = (typeof topicsJson.topics)[number];
export type Category = (typeof topicsJson.categories)[number];
export type Objective = (typeof vocabJson.objectives)[number];
export type Method = (typeof vocabJson.methods)[number];

export const sources = sourcesJson.sources;
export const statutes = statutesJson.statutes;
export const topics = topicsJson.topics;
export const categories = topicsJson.categories;
export const objectives = vocabJson.objectives;
export const methods = vocabJson.methods;
export const outcomes = vocabJson.outcomes;
export const channels = vocabJson.channels;

const byCode = <T extends { code: string }>(xs: T[]) => new Map(xs.map((x) => [x.code, x]));
export const sourceById = new Map(sources.map((s) => [s.source_id, s]));
export const statuteByCode = byCode(statutes);
export const topicByCode = byCode(topics);
export const categoryByCode = byCode(categories);
export const objectiveByCode = byCode(objectives);
export const methodByCode = byCode(methods);
export const outcomeByCode = byCode(outcomes);

export const ARTICLE_RE = /^([1-9][0-9]{0,3})(?:-([1-9][0-9]?))?$/;

export function articleLabel(ref: string): string {
  return `Article ${ref}`;
}

function articleKo(ref: string): string | null {
  const m = ARTICLE_RE.exec(ref);
  if (!m) return null;
  return `제${m[1]}조${m[2] ? `의${m[2]}` : ""}`;
}

/** Official link generated only from trusted registry data (never from agent input). */
export function officialUrl(sourceId: string, statuteCode?: string | null, articleRef?: string | null): string {
  const src = sourceById.get(sourceId);
  if (!src) throw new Error("unknown source");
  const st = statuteCode ? statuteByCode.get(statuteCode) : undefined;
  if (sourceId === "KR_LAW" && st) {
    let p = `/법령/${st.name_ko}`;
    const a = articleRef ? articleKo(articleRef) : null;
    if (a) p += `/${a}`;
    return new URL(encodeURI(p), "https://www.law.go.kr").toString();
  }
  return src.url;
}

// ------------------------------------------------------------- public projections

export function publicSource(s: Source) {
  return {
    source_id: s.source_id,
    label: s.label,
    operator: s.operator,
    url: s.url,
    objectives: s.objectives,
    navigation: s.navigation,
  };
}

export function publicStatute(s: Statute) {
  return { code: s.code, name_en: s.name_en, topics: s.topics };
}

export function publicTopic(t: Topic) {
  return { code: t.code, category: t.category, label: t.label };
}

export function publicVocabulary() {
  return {
    categories: categories.map((c) => ({ code: c.code, label: c.label })),
    topics: topics.map(publicTopic),
    objectives: objectives.map((o) => ({ code: o.code, label: o.label, allowed_methods: o.methods, allowed_sources: sourcesForObjective(o.code) })),
    methods: methods.map((m) => ({ code: m.code, label: m.label, description: m.description, statute_code: m.statute, article_ref: m.article })),
    outcomes: outcomes,
    statutes: statutes.map(publicStatute),
    article_ref_syntax: "Digits, optionally followed by '-' and a branch number: '382' or '382-3' (branch article 3 after Article 382). Max 9999-99. Korean forms are explained in the guides.",
    channels: channels,
  };
}

export function sourcesForObjective(objective: string): string[] {
  return sources.filter((s) => s.objectives.includes(objective)).map((s) => s.source_id);
}

// ------------------------------------------------------------- transient query mapping

function norm(q: string): string {
  return q.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}\s&'\-]/gu, " ").replace(/\s+/g, " ").trim();
}
const nospace = (s: string) => s.replace(/\s+/g, "");
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const hangul = /[\uac00-\ud7a3]/;

function aliasHit(qNorm: string, qCompact: string, alias: string): boolean {
  const a = norm(alias);
  if (!a) return false;
  if (hangul.test(a)) return qCompact.includes(nospace(a));
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(a)}s?($|[^\\p{L}\\p{N}])`, "u").test(qNorm);
}

/**
 * Maps a free-text query (English or Korean) to controlled codes. The text is
 * processed in memory only; callers must not persist or echo it.
 */
export function mapQuery(query: string): { topicCodes: string[]; statuteCodes: string[] } {
  const qn = norm(query);
  const qc = nospace(qn);
  const statuteCodes = statutes
    .filter((s) => [s.name_ko, ...s.aliases_ko, s.name_en, ...s.aliases_en].some((a) => aliasHit(qn, qc, a)))
    .map((s) => s.code);
  const topicSet = new Set<string>();
  for (const t of topics) {
    if ([...t.aliases_en, ...t.aliases_ko, t.label].some((a) => aliasHit(qn, qc, a))) topicSet.add(t.code);
  }
  return { topicCodes: [...topicSet], statuteCodes };
}
