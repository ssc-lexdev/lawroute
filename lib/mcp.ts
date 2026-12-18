// MCP tools. Same service layer as REST; same validation, limits and privacy rules.
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { config, VERSION } from "./config";
import { HttpError, NOTICE } from "./http";
import { agentFromToken, bearer, clientBucket, rateLimit } from "./security";
import * as svc from "./service";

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
