// Deterministic legal calculators. No LLM, no storage: inputs are processed in memory only.
// Every result states the basis date: the statutes and public-holiday rules applied are those
// in force on BASIS_DATE. Verified against the official texts on that date (see data/ and docs).
import { z } from "zod";
import holidaysJson from "@/data/kr_public_holidays.json";
import { HttpError } from "./http";
import { ARTICLE_RE, mapQuery, statuteByCode, statutes } from "./registry";
import { fieldErrors } from "./validate";

export const BASIS_DATE = holidaysJson.basis_date; // "2026-12-18"
export const BASIS = {
  basis_date: BASIS_DATE,
  basis_note: `Calculated under the statutes and public-holiday rules in force on ${BASIS_DATE} (KST). Later amendments are not reflected.`,
};
const DISCLAIMER = "Deterministic calculation for navigation, not legal advice. Verify against the official text and any case-specific rules (court orders, contracts, special statutes).";

/** Link to an article on law.go.kr built from a fixed Korean statute name (never from user input). */
function lawLink(nameKo: string, article?: string) {
  const p = `/법령/${nameKo}${article ? `/${article}` : ""}`;
  return new URL(encodeURI(p), "https://www.law.go.kr").toString();
}

function parse<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
  const r = schema.safeParse(body);
  if (!r.success) throw new HttpError(422, "VALIDATION_FAILED", "Invalid calculator input.", fieldErrors(r.error));
  return r.data;
}

// ------------------------------------------------------------------ dates (UTC, date-only)

const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD").refine((s) => {
  const d = new Date(s + "T00:00:00Z");
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}, "invalid date");

const toDate = (s: string) => new Date(s + "T00:00:00Z");
const fmt = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86400000);
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const daysInMonth = (y: number, m0: number) => new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate();
const isLeap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const dayDiff = (a: Date, b: Date) => Math.round((b.getTime() - a.getTime()) / 86400000);

const HOLIDAYS = new Map(holidaysJson.holidays.map((h) => [h.date, h.name]));
const COVER_FROM = holidaysJson.coverage.from;
const COVER_TO = holidaysJson.coverage.to;

// ------------------------------------------------------------------ 1. citation normalizer

const CitationSchema = z.object({ citation: z.string().min(1).max(200) }).strict();

const KO_ART = /제\s*(\d{1,4})\s*조(?:\s*의\s*(\d{1,2}))?/;
const KO_PARA = /제\s*(\d{1,3})\s*항/;
const KO_ITEM = /제\s*(\d{1,3})\s*호/;
const EN_ART = /(?:\bart(?:icle)?s?\b\.?|§)\s*(\d{1,4})(?:\s*-\s*(\d{1,2}))?(?:\s*\(\s*(\d{1,3})\s*\))?(?:\s*\(\s*(\d{1,3})\s*\))?/i;
const EN_PARA = /\b(?:paragraph|para)\.?\s*\(?(\d{1,3})\)?/i;
const EN_ITEM = /\b(?:item|subparagraph|subpara)\.?\s*\(?(\d{1,3})\)?/i;
const BARE = /(?:^|\s)(\d{1,4})(?:-(\d{1,2}))?(?:\s|$)/;

function nospace(s: string) {
  return s.normalize("NFKC").toLowerCase().replace(/[\s「」『』"'.,]/g, "");
}

/**
 * True if the alias occurs as a whole statute name: not followed by more Hangul (so 헌법 does
 * not match 헌법재판소법), except "제" which starts an article reference (상법제382조).
 */
function aliasAt(text: string, alias: string): boolean {
  for (let i = text.indexOf(alias); i >= 0; i = text.indexOf(alias, i + 1)) {
    const next = text[i + alias.length];
    if (next === undefined || next === "제" || !/[\uac00-\ud7a3]/.test(next)) return true;
  }
  return false;
}

/** Picks the registry statute whose name/alias is the longest match (so 상법 does not win over a longer name). */
function findStatute(text: string) {
  const codes = mapQuery(text).statuteCodes;
  const t = nospace(text);
  let best: { code: string; len: number } | null = null;
  for (const code of codes) {
    const s = statuteByCode.get(code)!;
    for (const a of [s.name_ko, ...s.aliases_ko, s.name_en, ...s.aliases_en]) {
      const an = nospace(a);
      if (!an || !aliasAt(t, an)) continue;
      if (!best || an.length > best.len) best = { code, len: an.length };
    }
  }
  return best ? statuteByCode.get(best.code)! : null;
}

export function normalizeCitation(body: unknown) {
  const { citation } = parse(CitationSchema, body);
  const text = citation.normalize("NFKC");
  const statute = findStatute(text);

  let art: string | null = null, sub: string | null = null, para: string | null = null, item: string | null = null;
  const ko = KO_ART.exec(text);
  const en = EN_ART.exec(text);
  if (ko) [art, sub] = [ko[1], ko[2] ?? null];
  else if (en) [art, sub, para, item] = [en[1], en[2] ?? null, en[3] ?? null, en[4] ?? null];
  else if (statute) {
    const b = BARE.exec(text.replace(/\d{4}-\d{2}-\d{2}/g, " "));
    if (b) [art, sub] = [b[1], b[2] ?? null];
  }
  para = KO_PARA.exec(text)?.[1] ?? EN_PARA.exec(text)?.[1] ?? para;
  item = KO_ITEM.exec(text)?.[1] ?? EN_ITEM.exec(text)?.[1] ?? item;

  const articleRef = art ? `${Number(art)}${sub ? `-${Number(sub)}` : ""}` : null;
  if (articleRef && !ARTICLE_RE.test(articleRef)) throw new HttpError(422, "VALIDATION_FAILED", "Article number out of range.");
  if (!statute && !articleRef) {
    return {
      ...BASIS, recognized: false,
      message: `No statute from the LawRoute registry (${statutes.length} statutes) and no article reference were recognized. Use lawroute_list_vocabulary for statute codes, or forms like "Commercial Act Article 382-3(1)".`,
    };
  }
  const koArticle = articleRef ? `제${Number(art)}조${sub ? `의${Number(sub)}` : ""}` : null;
  const koParts = [statute?.name_ko, koArticle, para ? `제${Number(para)}항` : null, item ? `제${Number(item)}호` : null].filter(Boolean);
  const enArticle = articleRef ? `Article ${articleRef}${para ? `(${Number(para)})` : ""}${item ? ` item ${Number(item)}` : ""}` : null;
  return {
    ...BASIS,
    recognized: true,
    statute: statute ? { code: statute.code, name_en: statute.name_en, name_ko: statute.name_ko } : null,
    article_ref: articleRef,
    paragraph: para ? Number(para) : null,
    item: item ? Number(item) : null,
    citation: {
      korean: koParts.join(" "),
      english: [statute?.name_en, enArticle].filter(Boolean).join(", "),
      lawroute: { statute_code: statute?.code ?? null, article_ref: articleRef },
    },
    official_url: statute ? lawLink(statute.name_ko, koArticle ?? undefined) : null,
    notes: [
      statute ? null : `Statute not recognized or not in the LawRoute registry (${statutes.length} statutes); only the article reference was parsed.`,
      "article_ref syntax: 382-3 = 제382조의3 (Article 382-3). Paragraph = 항, item = 호.",
      "The official link points to the current version of the article; check the effective date for past events.",
    ].filter(Boolean),
    disclaimer: DISCLAIMER,
  };
}

// ------------------------------------------------------------------ 2. deadline (Civil Act Arts. 157-161)

const DeadlineSchema = z.object({
  start_date: DATE,
  amount: z.number().int().min(1).max(3650),
  unit: z.enum(["days", "weeks", "months", "years"]),
  starts_at_midnight: z.boolean().optional(),
  extra_holidays: z.array(DATE).max(20).optional(),
}).strict();

const UNIT_MAX = { days: 3650, weeks: 520, months: 120, years: 10 } as const;

export function computeDeadline(body: unknown) {
  const b = parse(DeadlineSchema, body);
  if (b.amount > UNIT_MAX[b.unit]) throw new HttpError(422, "VALIDATION_FAILED", `amount for ${b.unit} must be at most ${UNIT_MAX[b.unit]}.`);
  const midnight = b.starts_at_midnight === true;
  const event = toDate(b.start_date);
  // Art. 157: the first day is not counted unless the period starts at 00:00.
  const first = midnight ? event : addDays(event, 1);
  const steps: string[] = [
    midnight
      ? "Art. 157 proviso: the period starts at 00:00, so the first day is counted."
      : `Art. 157: the first day (${b.start_date}) is not counted; counting starts on ${fmt(first)}.`,
  ];

  let nominal: Date;
  if (b.unit === "days") {
    nominal = addDays(first, b.amount - 1);
    steps.push(`${b.amount} day(s) counted from ${fmt(first)}: the last day is ${fmt(nominal)} (Art. 159: the period ends at the end of the last day).`);
  } else if (b.unit === "weeks") {
    nominal = addDays(first, 7 * b.amount - 1);
    steps.push(`Art. 160(1)-(2): ${b.amount} week(s) by the calendar; ends the day before the same weekday as ${fmt(first)}: ${fmt(nominal)}.`);
  } else {
    const months = b.unit === "months" ? b.amount : 12 * b.amount;
    const y = first.getUTCFullYear(), m = first.getUTCMonth() + months, d = first.getUTCDate();
    const ty = y + Math.floor(m / 12), tm = ((m % 12) + 12) % 12;
    if (d > daysInMonth(ty, tm)) {
      nominal = new Date(Date.UTC(ty, tm, daysInMonth(ty, tm)));
      steps.push(`Art. 160(3): the final month has no day ${d}, so the period ends on the last day of that month: ${fmt(nominal)}.`);
    } else {
      nominal = addDays(new Date(Date.UTC(ty, tm, d)), -1);
      steps.push(`Art. 160(1)-(2): ${b.amount} ${b.unit} by the calendar; ends the day before the corresponding day ${fmt(addDays(nominal, 1))}: ${fmt(nominal)}.`);
    }
  }

  const extra = new Set(b.extra_holidays ?? []);
  const check = (d: Date) => {
    const s = fmt(d);
    if (s < COVER_FROM || s > COVER_TO) return null;
    return true;
  };
  if (!check(nominal)) throw new HttpError(422, "OUT_OF_COVERAGE", `Public-holiday data covers ${COVER_FROM} to ${COVER_TO}; the last day falls outside it.`);
  let last = nominal;
  const extensions: { date: string; reason: string }[] = [];
  for (;;) {
    const s = fmt(last), wd = last.getUTCDay();
    const reason = wd === 6 ? "Saturday" : wd === 0 ? "Sunday (public holiday)" : HOLIDAYS.get(s) ? `Public holiday: ${HOLIDAYS.get(s)}` : extra.has(s) ? "Public holiday supplied by caller (extra_holidays)" : null;
    if (!reason) break;
    extensions.push({ date: s, reason });
    last = addDays(last, 1);
    if (!check(last)) throw new HttpError(422, "OUT_OF_COVERAGE", `Public-holiday data covers ${COVER_FROM} to ${COVER_TO}; the extended last day falls outside it.`);
  }
  if (extensions.length) steps.push(`Art. 161: the last day is a Saturday or public holiday, so the period ends on the next day: ${fmt(last)}.`);

  return {
    ...BASIS,
    input: { start_date: b.start_date, amount: b.amount, unit: b.unit, starts_at_midnight: midnight },
    counting_starts: fmt(first),
    nominal_last_day: fmt(nominal),
    last_day: fmt(last),
    last_day_weekday: WEEKDAYS[last.getUTCDay()],
    extended: extensions.length > 0,
    extensions,
    expires: `End of ${fmt(last)} (24:00 KST)`,
    steps,
    legal_basis: [
      { ref: "Civil Act Arts. 155-161 (computation of periods)", url: lawLink("민법", "제157조") },
      { ref: "Civil Act Art. 160 (calendar computation)", url: lawLink("민법", "제160조") },
      { ref: "Civil Act Art. 161 (Saturday or public holiday)", url: lawLink("민법", "제161조") },
      { ref: "Regulation on Holidays of Government Offices Arts. 2-3", url: lawLink("관공서의공휴일에관한규정") },
    ],
    holiday_data: {
      coverage: holidaysJson.coverage,
      sources: holidaysJson.sources,
      not_included: holidaysJson.not_included,
    },
    notes: [
      "Art. 155: these rules apply unless a statute, court order or juristic act provides otherwise (e.g. some procedural or tax deadlines have special rules).",
      "Only the last day is extended (Art. 161); holidays inside the period are counted.",
    ],
    disclaimer: DISCLAIMER,
  };
}

// ------------------------------------------------------------------ 3. statutory interest

const RATES = {
  CIVIL: { percent: 5, ref: "Civil Act Art. 379 (5% per year)", url: lawLink("민법", "제379조") },
  COMMERCIAL: { percent: 6, ref: "Commercial Act Art. 54 (6% per year, obligations from commercial activity)", url: lawLink("상법", "제54조") },
  LITIGATION_PROMOTION: {
    percent: 12,
    ref: "Act on Special Cases Concerning Expedition of Legal Proceedings Art. 3(1) and its rate decree (12% per year since 2019-06-01)",
    url: lawLink("소송촉진등에관한특례법", "제3조"),
  },
} as const;

const InterestSchema = z.object({
  principal: z.number().int().min(1).max(10_000_000_000_000),
  from_date: DATE,
  to_date: DATE,
  rate_type: z.enum(["CIVIL", "COMMERCIAL", "LITIGATION_PROMOTION", "CUSTOM"]),
  annual_rate_percent: z.number().gt(0).max(100).optional(),
  include_both_ends: z.boolean().optional(),
}).strict();

export function computeInterest(body: unknown) {
  const b = parse(InterestSchema, body);
  if (b.rate_type === "CUSTOM" && b.annual_rate_percent === undefined)
    throw new HttpError(422, "VALIDATION_FAILED", "rate_type CUSTOM requires annual_rate_percent.");
  if (b.rate_type !== "CUSTOM" && b.annual_rate_percent !== undefined)
    throw new HttpError(422, "VALIDATION_FAILED", "annual_rate_percent is only accepted with rate_type CUSTOM.");
  const from = toDate(b.from_date), to = toDate(b.to_date);
  if (to < from) throw new HttpError(422, "VALIDATION_FAILED", "to_date must not be before from_date.");
  if (from.getUTCFullYear() < 1990 || to.getUTCFullYear() > 2100) throw new HttpError(422, "VALIDATION_FAILED", "Dates must be between 1990 and 2100.");
  if (b.rate_type === "LITIGATION_PROMOTION" && b.from_date < "2019-06-01")
    throw new HttpError(422, "OUT_OF_COVERAGE", "The 12% rate applies from 2019-06-01; earlier periods (15% / 20%) and transitional rules are not modeled.");
  const percent = b.rate_type === "CUSTOM" ? b.annual_rate_percent! : RATES[b.rate_type].percent;
  const both = b.include_both_ends !== false;
  const end = both ? addDays(to, 1) : to; // exclusive end
  const days = dayDiff(from, end);

  // Fixed 365-day year, and actual/actual (366 in leap years), split by calendar year.
  const fixed = (b.principal * percent * days) / (100 * 365);
  let actual = 0;
  for (let y = from.getUTCFullYear(); y <= end.getUTCFullYear(); y++) {
    const s = new Date(Math.max(from.getTime(), Date.UTC(y, 0, 1)));
    const e = new Date(Math.min(end.getTime(), Date.UTC(y + 1, 0, 1)));
    const n = dayDiff(s, e);
    if (n > 0) actual += (b.principal * percent * n) / (100 * (isLeap(y) ? 366 : 365));
  }
  const round2 = (x: number) => Math.round(x * 100) / 100;
  return {
    ...BASIS,
    input: { principal: b.principal, from_date: b.from_date, to_date: b.to_date, rate_type: b.rate_type, annual_rate_percent: percent, include_both_ends: both },
    days,
    day_count_note: both ? "Both from_date and to_date are counted (as in judgments: \"from X to Y\")." : "to_date is not counted.",
    interest: {
      fixed_365: { exact: round2(fixed), won: Math.floor(fixed) },
      actual_actual: { exact: round2(actual), won: Math.floor(actual) },
    },
    formula: `principal x ${percent}% x days / 365 (fixed_365); leap-year days / 366 (actual_actual). Amounts below 1 won truncated.`,
    legal_basis: b.rate_type === "CUSTOM"
      ? [{ ref: "Contractual or other rate supplied by caller (check the Interest Limitation Act cap for loans)", url: lawLink("이자제한법") }]
      : [{ ref: RATES[b.rate_type].ref, url: RATES[b.rate_type].url }],
    notes: [
      "Practice differs on the leap-year convention; both results are shown. Use the one your court, contract or agency applies.",
      b.rate_type === "LITIGATION_PROMOTION"
        ? "The 12% rate runs from the day after the complaint (or equivalent) is served (Art. 3(1)); it does not apply where the debtor's dispute was justified, until the fact-finding judgment (Art. 3(2)), or to claims for future performance."
        : null,
    ].filter(Boolean),
    disclaimer: DISCLAIMER,
  };
}

// ------------------------------------------------------------------ 4. court stamp fee (Civil Procedure Stamp Act)

const FILINGS = {
  COMPLAINT: { num: 1, den: 1, ref: "Art. 2 (complaint, first instance)", article: "제2조" },
  APPEAL: { num: 3, den: 2, ref: "Art. 3 (appeal: 1.5x)", article: "제3조" },
  FINAL_APPEAL: { num: 2, den: 1, ref: "Art. 3 (appeal to the Supreme Court: 2x)", article: "제3조" },
  SETTLEMENT: { num: 1, den: 5, ref: "Art. 7(1) (application for settlement: 1/5)", article: "제7조" },
  PAYMENT_ORDER: { num: 1, den: 10, ref: "Art. 7(2) (application for payment order: 1/10)", article: "제7조" },
} as const;

const StampSchema = z.object({
  claim_value: z.number().int().min(0).max(100_000_000_000_000),
  filing: z.enum(["COMPLAINT", "APPEAL", "FINAL_APPEAL", "SETTLEMENT", "PAYMENT_ORDER"]),
  electronic: z.boolean().optional(),
}).strict();

/** Art. 2(2): under 1,000 won -> 1,000 won; otherwise amounts under 100 won are dropped. */
const art2Round = (x: number) => (x < 1000 ? 1000 : Math.floor(x / 100) * 100);

/** Art. 2(1) tiers, computed exactly in integer arithmetic (1/10,000 won units). */
function art2Raw(v: number): number {
  const units = v < 10_000_000 ? v * 50
    : v < 100_000_000 ? v * 45 + 5_000 * 10_000
    : v < 1_000_000_000 ? v * 40 + 55_000 * 10_000
    : v * 35 + 555_000 * 10_000;
  return units / 10_000;
}

export function computeStampFee(body: unknown) {
  const b = parse(StampSchema, body);
  const f = FILINGS[b.filing];
  const electronic = b.electronic === true;
  const raw = art2Raw(b.claim_value);
  const base = art2Round(raw);
  let amount = (base * f.num) / f.den;
  const steps = [
    `Art. 2(1): claim value ${b.claim_value.toLocaleString("en-US")} won -> ${raw.toLocaleString("en-US")} won.`,
    `Art. 2(2): rounded to ${base.toLocaleString("en-US")} won (minimum 1,000 won; amounts under 100 won dropped).`,
  ];
  if (f.num !== f.den) steps.push(`${f.ref}: x ${f.num}/${f.den} = ${amount.toLocaleString("en-US")} won.`);
  if (electronic) {
    amount = (amount * 9) / 10;
    steps.push(`Art. 16 (electronic filing by a registered user): x 9/10 = ${amount.toLocaleString("en-US")} won.`);
  }
  const fee = art2Round(amount);
  if (fee !== amount) steps.push(`Final amount rounded under Art. 2(2): ${fee.toLocaleString("en-US")} won.`);
  return {
    ...BASIS,
    input: { claim_value: b.claim_value, filing: b.filing, electronic },
    base_fee_article_2: base,
    stamp_fee: fee,
    steps,
    legal_basis: [
      { ref: `Civil Procedure Stamp Act ${f.ref}`, url: lawLink("민사소송등인지법", f.article) },
      ...(electronic ? [{ ref: "Civil Procedure Stamp Act Art. 16 (electronic filing)", url: lawLink("민사소송등인지법", "제16조") }] : []),
    ],
    notes: [
      "The claim value (소송목적의 값) must be assessed under Civil Procedure Act Arts. 26-27 and the Supreme Court Rules on stamps; it is an input here, not computed.",
      f.num !== f.den || electronic
        ? "LawRoute applies the Art. 2(2) rounding (100-won truncation, 1,000-won minimum) to the final multiplied amount; Art. 7(4) prescribes this for settlement and payment orders."
        : null,
      "Not included: service-of-process fees, counterclaims, amendments of claims (Arts. 4-5), other applications (Arts. 9-11) and refunds (Art. 14).",
    ].filter(Boolean),
    disclaimer: DISCLAIMER,
  };
}
