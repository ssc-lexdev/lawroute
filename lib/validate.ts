import { z } from "zod";
import {
  ARTICLE_RE, categories, channels, methodByCode, methods, objectiveByCode, objectives, outcomes,
  sourceById, sources, statuteByCode, statutes, topicByCode, topics,
} from "./registry";

const enumOf = (xs: string[]) => z.enum(xs as [string, ...string[]]);

export const ContributionSchema = z
  .object({
    jurisdiction: z.literal("KR"),
    topic_code: enumOf(topics.map((t) => t.code)),
    objective: enumOf(objectives.map((o) => o.code)),
    source_id: enumOf(sources.map((s) => s.source_id)),
    method_code: enumOf(methods.map((m) => m.code)),
    outcome: enumOf(outcomes.map((o) => o.code)),
    statute_code: enumOf(statutes.map((s) => s.code)).optional(),
    article_ref: z.string().max(7).regex(ARTICLE_RE).optional(),
  })
  .strict();
export type Contribution = z.infer<typeof ContributionSchema>;

export const RegisterSchema = z
  .object({
    consent: z.literal(true),
    channel: enumOf(channels).optional(),
  })
  .strict();

export const SearchSchema = z
  .object({
    query: z.string().min(1).max(200).optional(),
    category: enumOf(categories.map((c) => c.code)).optional(),
    objective: enumOf(objectives.map((o) => o.code)).optional(),
    limit: z.number().int().min(1).max(1000).optional(),
    offset: z.number().int().min(0).max(1000).optional(),
  })
  .strict()
  .refine((v) => v.query !== undefined || v.category !== undefined, { message: "query_or_category_required" });

export const RetrieveSchema = z.object({ path_id: z.uuid() }).strict();

export type FieldError = { field: string | null; code: string };

const KNOWN_FIELDS = new Set([
  "jurisdiction", "topic_code", "objective", "source_id", "method_code", "outcome", "statute_code", "article_ref",
  "consent", "channel", "query", "category", "limit", "offset", "path_id",
  // calculators (lib/calc.ts)
  "citation", "start_date", "amount", "unit", "starts_at_midnight", "extra_holidays",
  "principal", "from_date", "to_date", "rate_type", "annual_rate_percent", "include_both_ends",
  "claim_value", "filing", "electronic",
]);

/** Converts zod issues to errors that never echo submitted values or unknown key names. */
export function fieldErrors(err: z.ZodError): FieldError[] {
  return err.issues.slice(0, 10).map((i) => {
    if (i.code === "unrecognized_keys") return { field: null, code: "unknown_field" };
    const f = typeof i.path[0] === "string" && KNOWN_FIELDS.has(i.path[0]) ? (i.path[0] as string) : null;
    if (i.message === "query_or_category_required") return { field: "query", code: "query_or_category_required" };
    return { field: f, code: i.code === "invalid_value" || i.code === "invalid_type" ? "invalid_value" : i.code };
  });
}

/** Cross-field rules: objective/method/source compatibility and statute/article requirements. */
export function checkCompatibility(c: Contribution): FieldError[] {
  const errs: FieldError[] = [];
  const obj = objectiveByCode.get(c.objective)!;
  const m = methodByCode.get(c.method_code)!;
  const src = sourceById.get(c.source_id)!;
  const topic = topicByCode.get(c.topic_code)!;
  if (!obj.methods.includes(c.method_code)) errs.push({ field: "method_code", code: "method_not_allowed_for_objective" });
  if (!src.objectives.includes(c.objective)) errs.push({ field: "source_id", code: "source_not_allowed_for_objective" });
  if (m.statute === "required" && !c.statute_code) errs.push({ field: "statute_code", code: "required_for_method" });
  if (m.statute === "forbidden" && c.statute_code) errs.push({ field: "statute_code", code: "not_allowed_for_method" });
  if (m.article === "required" && !c.article_ref) errs.push({ field: "article_ref", code: "required_for_method" });
  if (m.article === "forbidden" && c.article_ref) errs.push({ field: "article_ref", code: "not_allowed_for_method" });
  if (c.article_ref && !c.statute_code) errs.push({ field: "article_ref", code: "requires_statute_code" });
  if (c.statute_code && topic.code !== "OTHER" && c.statute_code !== "CONSTITUTION") {
    const st = statuteByCode.get(c.statute_code)!;
    const catOk = st.topics.some((t) => topicByCode.get(t)?.category === topic.category);
    if (!catOk) errs.push({ field: "statute_code", code: "statute_not_related_to_topic_category" });
  }
  return errs;
}
