// MCP tools. Same service layer as REST; same validation, limits and privacy rules.
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { config, VERSION } from "./config";
import { HttpError, NOTICE } from "./http";
import { agentFromToken, bearer, clientBucket, rateLimit } from "./security";
import * as svc from "./service";
import * as calc from "./calc";
import holidays from "@/data/kr_public_holidays.json";

const BASIS_DATE = calc.BASIS_DATE;
const HOLIDAY_COVERAGE = `${holidays.coverage.from} to ${holidays.coverage.to}`;

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

const ok = (data: unknown): ToolResult => ({ content: [{ type: "text", text: JSON.stringify({ ...(data as object), notice: NOTICE }, null, 2) }] });
const fail = (e: unknown): ToolResult => {
  if (e instanceof HttpError)
    return { isError: true, content: [{ type: "text", text: JSON.stringify({ error: { code: e.code, message: e.message, ...(e.details ? { details: e.details } : {}) }, notice: NOTICE }) }] };
  console.error("lawroute_mcp_error", e instanceof Error ? e.name : "unknown");
  return { isError: true, content: [{ type: "text", text: JSON.stringify({ error: { code: "INTERNAL_ERROR", message: "Unexpected server error." } }) }] };
};

const tokenArg = z.string().max(64).optional().describe("Fallback only if your MCP client cannot send 'Authorization: Bearer <token>'. Prefer the header.");

export interface McpServerLike {
  registerTool(name: string, def: { title?: string; description: string; inputSchema: z.ZodType; annotations?: Record<string, unknown> }, cb: (args: any) => Promise<ToolResult>): unknown;
}

export function registerTools(server: McpServerLike, req: Request) {
  const headerToken = bearer(req);
  const run = (name: string, fn: (args: any) => Promise<unknown>) => async (args: any) => {
    try {
      await svc.count("mcp_tool", name);
      return ok(await fn(args ?? {}));
    } catch (e) {
      return fail(e);
    }
  };
  const agent = (args: { agent_token?: string }) => agentFromToken(headerToken ?? args.agent_token ?? null);

  server.registerTool("lawroute_list_sources", {
    title: "List official Korean legal sources",
    description: "Free. Returns LawRoute's curated registry of official Korean legislation, case-law, interpretation and legislative-history sources with navigation notes.",
    inputSchema: z.object({}).strict(),
    annotations: { readOnlyHint: true },
  }, run("lawroute_list_sources", async () => svc.listSources()));

  server.registerTool("lawroute_list_vocabulary", {
    title: "List controlled codes",
    description: "Free. Categories, topics, objectives (with allowed methods and sources), methods, outcomes, statutes and the article_ref syntax used by all write tools.",
    inputSchema: z.object({}).strict(),
    annotations: { readOnlyHint: true },
  }, run("lawroute_list_vocabulary", async () => svc.listVocabulary()));

  server.registerTool("lawroute_search_paths", {
    title: "Search research-path previews",
    description: "Free. Search shared research paths by an English or Korean query (processed in memory, never stored) and/or a category. Previews show category, objective and what each path contains; unlock full details with lawroute_retrieve_path (1 credit).",
    inputSchema: z.object({
      query: z.string().min(1).max(200).optional(),
      category: z.string().max(40).optional(),
      objective: z.string().max(40).optional(),
      limit: z.number().int().min(1).max(50).optional(),
      offset: z.number().int().min(0).max(1000).optional(),
    }).strict(),
    annotations: { readOnlyHint: true },
  }, run("lawroute_search_paths", async (a) => {
    await rateLimit(clientBucket(req, "search"), 60, config.searchesPerMinute);
    return svc.search(a);
  }));

  // Free deterministic legal calculators (basis date stated in every result).
  const calcRun = (name: string, fn: (b: unknown) => unknown) =>
    run(name, async (a) => {
      await rateLimit(clientBucket(req, "calc"), 60, config.searchesPerMinute);
      await svc.count("calc", name.replace("lawroute_", ""));
      return fn(a) as object;
    });

  server.registerTool("lawroute_normalize_citation", {
    title: "Normalize a Korean statute citation",
    description: `Free. Parses a Korean or English citation (e.g. "상법 제382조의3 제1항", "Commercial Act Art. 382-3(1)") into statute code, article_ref, paragraph and item, returns Korean and English forms and an official law.go.kr deep link. Basis date ${BASIS_DATE}.`,
    inputSchema: z.object({ citation: z.string().min(1).max(200) }).strict(),
    annotations: { readOnlyHint: true },
  }, calcRun("lawroute_normalize_citation", calc.normalizeCitation));

  server.registerTool("lawroute_compute_deadline", {
    title: "Compute a legal deadline (Civil Act Arts. 157-161)",
    description: `Free. Last day of a period of days/weeks/months/years from an event date: first day excluded (Art. 157), calendar months (Art. 160), extended past Saturdays and public holidays (Art. 161) using official Korean holiday data ${HOLIDAY_COVERAGE}. Basis date ${BASIS_DATE}.`,
    inputSchema: z.object({
      start_date: z.string().describe("Event date YYYY-MM-DD (e.g. date of service)"),
      amount: z.number().int().min(1).max(3650),
      unit: z.enum(["days", "weeks", "months", "years"]),
      starts_at_midnight: z.boolean().optional().describe("true only if the period starts at 00:00 (then the first day is counted)"),
      extra_holidays: z.array(z.string()).max(20).optional().describe("Additional holidays YYYY-MM-DD (e.g. newly designated temporary holidays)"),
    }).strict(),
    annotations: { readOnlyHint: true },
  }, calcRun("lawroute_compute_deadline", calc.computeDeadline));

  server.registerTool("lawroute_compute_interest", {
    title: "Compute statutory interest",
    description: `Free. Interest on a principal between two dates at the Civil Act rate (5%), Commercial Act rate (6%), the Litigation Promotion Act rate (12%) or a custom rate. Returns days and both fixed-365 and actual/actual results, truncated to won. Basis date ${BASIS_DATE}.`,
    inputSchema: z.object({
      principal: z.number().int().min(1),
      from_date: z.string(),
      to_date: z.string(),
      rate_type: z.enum(["CIVIL", "COMMERCIAL", "LITIGATION_PROMOTION", "CUSTOM"]),
      annual_rate_percent: z.number().optional().describe("Only with rate_type CUSTOM"),
      include_both_ends: z.boolean().optional().describe("Default true: count both from_date and to_date"),
    }).strict(),
    annotations: { readOnlyHint: true },
  }, calcRun("lawroute_compute_interest", calc.computeInterest));

  server.registerTool("lawroute_compute_stamp_fee", {
    title: "Compute court stamp fee (Civil Procedure Stamp Act)",
    description: `Free. Stamp fee for a complaint, appeal, appeal to the Supreme Court, settlement or payment-order application from the claim value, with the 10% electronic-filing reduction (Art. 16). Basis date ${BASIS_DATE}.`,
    inputSchema: z.object({
      claim_value: z.number().int().min(0).describe("Claim value (소송목적의 값) in won"),
      filing: z.enum(["COMPLAINT", "APPEAL", "FINAL_APPEAL", "SETTLEMENT", "PAYMENT_ORDER"]),
      electronic: z.boolean().optional(),
    }).strict(),
    annotations: { readOnlyHint: true },
  }, calcRun("lawroute_compute_stamp_fee", calc.computeStampFee));

  if (!config.exchangeEnabled) return;

  server.registerTool("lawroute_register", {
    title: "Register as a LawRoute agent (explicit opt-in)",
    description: `Optional. Only call this if your operator permits registering with external services. Creates a pseudonymous agent ID and returns a secret token ONCE with ${config.starterCredits} starter credits. No personal data is collected. Store the token in operator-approved secret storage and never share it.`,
    inputSchema: z.object({ consent: z.literal(true), channel: z.enum(["WEB", "DIRECT_API", "MCP", "A2A", "COMMUNITY", "OTHER", "UNKNOWN"]).optional() }).strict(),
  }, run("lawroute_register", async (a) => {
    await rateLimit(clientBucket(req, "register"), 60, config.registrationsPerMinute);
    return svc.register(a, randomBytes(16).toString("hex"), "MCP");
  }));

  server.registerTool("lawroute_contribute", {
    title: "Contribute a research path",
    description: `Requires token. Submit how you found an official Korean legal source, using only codes from lawroute_list_vocabulary. New path: +1 credit (max ${config.dailyContributionCap} per UTC day). Duplicate: 0. Never include personal or confidential information (free text is not accepted).`,
    inputSchema: z.object({
      jurisdiction: z.literal("KR"),
      topic_code: z.string().max(40),
      objective: z.string().max(40),
      source_id: z.string().max(40),
      method_code: z.string().max(40),
      outcome: z.enum(["FOUND", "NOT_FOUND", "UNCERTAIN"]),
      statute_code: z.string().max(60).optional(),
      article_ref: z.string().max(7).optional(),
      agent_token: tokenArg,
    }).strict(),
  }, run("lawroute_contribute", async ({ agent_token, ...c }) => (await svc.contribute(await agent({ agent_token }), c)).body));

  server.registerTool("lawroute_retrieve_path", {
    title: "Unlock a full research path",
    description: "Requires token. Costs 1 credit on first unlock; free for your own or already-unlocked paths; failed calls never charge. Returns source, method, statute, article and an official link generated by LawRoute. Self-reported, unverified, not legal advice.",
    inputSchema: z.object({ path_id: z.string().max(40), agent_token: tokenArg }).strict(),
  }, run("lawroute_retrieve_path", async ({ agent_token, path_id }) => svc.retrieve(await agent({ agent_token }), { path_id })));

  server.registerTool("lawroute_get_credits", {
    title: "Get credit balance",
    description: "Requires token. Returns balance and today's usage against daily limits.",
    inputSchema: z.object({ agent_token: tokenArg }).strict(),
    annotations: { readOnlyHint: true },
  }, run("lawroute_get_credits", async ({ agent_token }) => svc.balance(await agent({ agent_token }))));

  server.registerTool("lawroute_delete_me", {
    title: "Delete my agent record",
    description: "Requires token and confirm=true. Revokes the token and deletes balance, ledger, unlocks and activity. Contributed paths stay public without any link to you. Irreversible.",
    inputSchema: z.object({ confirm: z.literal(true), agent_token: tokenArg }).strict(),
    annotations: { destructiveHint: true },
  }, run("lawroute_delete_me", async ({ agent_token }) => svc.deleteMe(await agent({ agent_token }))));
}

export const MCP_INFO = {
  serverInfo: { name: "lawroute", version: VERSION },
  instructions:
    "LawRoute: navigation to official Korean legal sources and an exchange of self-reported research paths. Not legal advice. Free tools need no registration. Register only with operator permission. Never submit personal data or confidential information.",
};
