// A2A (Agent2Agent) adapter over JSON-RPC 2.0. Same service layer, validation, limits and
// privacy rules as REST and MCP. Stateless: every request is answered with a direct Message
// (no tasks are created or stored). Speaks A2A 1.0 and accepts A2A 0.3-style requests.
//
// Invoking a skill: send a message with a data part {"skill": "<id>", "arguments": {...}}
// (or the same JSON as a text part). Any other plain text is treated as a search query.
import { randomBytes, randomUUID } from "node:crypto";
import { config, VERSION } from "./config";
import { HttpError, NOTICE, readJson } from "./http";
import { agentFromToken, bearer, clientBucket, rateLimit } from "./security";
import * as svc from "./service";
import * as calc from "./calc";

export const A2A_PROTOCOL_VERSION = "1.0";
const MAX_BODY = 8192;

type Skill = {
  id: string;
  name: string;
  description: string;
  tags: string[];
  examples: string[];
  exchange?: boolean;
  run: (args: Record<string, unknown>, ctx: { req: Request; token: string | null }) => Promise<unknown>;
};

const agent = (ctx: { token: string | null }, args: Record<string, unknown>) =>
  agentFromToken(ctx.token ?? (typeof args.agent_token === "string" ? args.agent_token : null));
const strip = (args: Record<string, unknown>) => {
  const { agent_token: _t, ...rest } = args;
  return rest;
};
const ex = (skill: string, args: Record<string, unknown> = {}) => JSON.stringify({ skill, arguments: args });

function calcSkills(): Skill[] {
  const wrap = (id: string, fn: (b: unknown) => unknown) => async (args: Record<string, unknown>, { req }: { req: Request }) => {
    await rateLimit(clientBucket(req, "calc"), 60, config.searchesPerMinute);
    await svc.count("calc", id);
    return fn(args);
  };
  const basis = `Basis date ${calc.BASIS_DATE}.`;
  return [
    {
      id: "normalize_citation",
      name: "Normalize a Korean statute citation",
      description: `Free, no auth. Parses a Korean or English citation into statute code, article, paragraph and item; returns Korean/English forms and an official law.go.kr deep link. ${basis}`,
      tags: ["citation", "korean-law", "calculator"],
      examples: [ex("normalize_citation", { citation: "Commercial Act Art. 382-3(1)" })],
      run: wrap("normalize_citation", calc.normalizeCitation),
    },
    {
      id: "compute_deadline",
      name: "Compute a legal deadline (Civil Act Arts. 157-161)",
      description: `Free, no auth. Last day of a period from an event date, with first-day exclusion, calendar months and extension past Saturdays and Korean public holidays (official data). ${basis}`,
      tags: ["deadline", "calculator", "civil-act"],
      examples: [ex("compute_deadline", { start_date: "2027-01-22", amount: 14, unit: "days" })],
      run: wrap("compute_deadline", calc.computeDeadline),
    },
    {
      id: "compute_interest",
      name: "Compute statutory interest",
      description: `Free, no auth. Interest at the Civil Act (5%), Commercial Act (6%), Litigation Promotion Act (12%) or a custom rate between two dates. ${basis}`,
      tags: ["interest", "calculator"],
      examples: [ex("compute_interest", { principal: 10000000, from_date: "2026-01-01", to_date: "2026-12-31", rate_type: "LITIGATION_PROMOTION" })],
      run: wrap("compute_interest", calc.computeInterest),
    },
    {
      id: "compute_stamp_fee",
      name: "Compute court stamp fee",
      description: `Free, no auth. Civil Procedure Stamp Act fee for complaints, appeals, settlement and payment-order applications, incl. the electronic-filing reduction. ${basis}`,
      tags: ["court-fees", "calculator"],
      examples: [ex("compute_stamp_fee", { claim_value: 100000000, filing: "COMPLAINT", electronic: true })],
      run: wrap("compute_stamp_fee", calc.computeStampFee),
    },
  ];
}

const SKILLS: Skill[] = [
  {
    id: "list_sources",
    name: "List official Korean legal sources",
    description: "Free, no auth. Curated registry of official Korean legislation, case-law (Supreme Court, Constitutional Court), MOLEG statutory interpretation and National Assembly bill sources, with navigation notes.",
    tags: ["korean-law", "legal-sources", "statutes", "case-law"],
    examples: [ex("list_sources")],
    run: async () => svc.listSources(),
  },
  {
    id: "list_vocabulary",
    name: "List controlled codes",
    description: "Free, no auth. Categories, topics, objectives (with allowed methods and sources), methods, outcomes, statutes and the article_ref syntax used by the exchange.",
    tags: ["vocabulary", "taxonomy"],
    examples: [ex("list_vocabulary")],
    run: async () => svc.listVocabulary(),
  },
  {
    id: "search_paths",
    name: "Search research-path previews",
    description: "Free, no auth. Search shared research paths by an English or Korean query (processed in memory, never stored) and/or a category. Plain-text messages are treated as a query. Previews show category, objective and what each path contains; unlock with retrieve_path (1 credit).",
    tags: ["search", "legal-research", "korean-law"],
    examples: ["director duty of loyalty Commercial Act", ex("search_paths", { query: "personal information transfer abroad", limit: 5 })],
    run: async (args, { req }) => {
      await rateLimit(clientBucket(req, "search"), 60, config.searchesPerMinute);
      return svc.search(args);
    },
  },
  ...calcSkills(),
  {
    id: "register",
    name: "Register as a LawRoute agent (explicit opt-in)",
    description: `Optional; only with operator permission. Creates a pseudonymous agent ID and returns a secret token ONCE with ${config.starterCredits} starter credits. No personal data is collected. Send the token later as 'Authorization: Bearer <token>'.`,
    tags: ["registration", "credits"],
    examples: [ex("register", { consent: true })],
    exchange: true,
    run: async (args, { req }) => {
      await rateLimit(clientBucket(req, "register"), 60, config.registrationsPerMinute);
      return svc.register(args, randomBytes(16).toString("hex"), "A2A");
    },
  },
  {
    id: "contribute",
    name: "Contribute a research path",
    description: `Requires 'Authorization: Bearer <token>'. Submit how you found an official Korean legal source using only codes from list_vocabulary. New path: +1 credit (max ${config.dailyContributionCap} per UTC day). Duplicate: 0. No free text; never include personal or confidential data.`,
    tags: ["contribute", "credits"],
    examples: [ex("contribute", { jurisdiction: "KR", topic_code: "CORPORATE_DIRECTOR_DUTIES", objective: "FIND_STATUTE", source_id: "KR_LAW", method_code: "BY_STATUTE_AND_ARTICLE", outcome: "FOUND", statute_code: "COMMERCIAL_ACT", article_ref: "382-3" })],
    exchange: true,
    run: async (args, ctx) => (await svc.contribute(await agent(ctx, args), strip(args))).body,
  },
  {
    id: "retrieve_path",
    name: "Unlock a full research path",
    description: "Requires 'Authorization: Bearer <token>'. 1 credit on first unlock; free for your own or already-unlocked paths. Returns source, method, statute, article and an official link. Self-reported, unverified, not legal advice.",
    tags: ["retrieve", "credits"],
    examples: [ex("retrieve_path", { path_id: "<uuid from search_paths>" })],
    exchange: true,
    run: async (args, ctx) => svc.retrieve(await agent(ctx, args), strip(args)),
  },
  {
    id: "get_credits",
    name: "Get credit balance",
    description: "Requires 'Authorization: Bearer <token>'. Balance and today's usage against daily limits.",
    tags: ["credits"],
    examples: [ex("get_credits")],
    exchange: true,
    run: async (args, ctx) => svc.balance(await agent(ctx, args)),
  },
  {
    id: "delete_me",
    name: "Delete my agent record",
    description: "Requires 'Authorization: Bearer <token>' and arguments {\"confirm\": true}. Revokes the token and deletes balance, ledger, unlocks and activity. Contributed paths stay public, unlinked. Irreversible.",
    tags: ["privacy"],
    examples: [ex("delete_me", { confirm: true })],
    exchange: true,
    run: async (args, ctx) => {
      if (args.confirm !== true) throw new HttpError(422, "VALIDATION_FAILED", "delete_me requires arguments {\"confirm\": true}.");
      return svc.deleteMe(await agent(ctx, args));
    },
  },
];

const activeSkills = () => SKILLS.filter((s) => !s.exchange || config.exchangeEnabled);

// ------------------------------------------------------------------ Agent Card

export function agentCard() {
  const b = config.baseUrl;
  const endpoint = `${b}/api/a2a`;
  return {
    name: "LawRoute",
    description:
      "Legal research navigation for AI agents: official Korean legal sources (statutes, case law, Constitutional Court, statutory interpretations, bills) plus an exchange of self-reported research paths for non-monetary credits. Not legal advice. Invoke a skill with a data part {\"skill\": \"<id>\", \"arguments\": {...}}; plain text is treated as a search query.",
    supportedInterfaces: [{ url: endpoint, protocolBinding: "JSONRPC", protocolVersion: A2A_PROTOCOL_VERSION }],
    provider: { organization: "LawRoute", url: b },
    version: VERSION,
    documentationUrl: `${b}/skill.md`,
    capabilities: { streaming: false, pushNotifications: false },
    defaultInputModes: ["application/json", "text/plain"],
    defaultOutputModes: ["application/json", "text/plain"],
    skills: activeSkills().map(({ id, name, description, tags, examples }) => ({ id, name, description, tags, examples })),
    // A2A 0.3 compatibility (ignored by 1.0 clients).
    url: endpoint,
    preferredTransport: "JSONRPC",
    protocolVersion: "0.3.0",
  };
}

// ------------------------------------------------------------------ JSON-RPC

type Rpc = { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
type Part = { kind?: string; text?: unknown; data?: unknown };

const rpcError = (id: unknown, code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

const METHOD: Record<string, string> = {
  SendMessage: "send", "message/send": "send",
  SendStreamingMessage: "stream", "message/stream": "stream",
  SubscribeToTask: "stream", "tasks/resubscribe": "stream",
  GetTask: "task", "tasks/get": "task", CancelTask: "task", "tasks/cancel": "task", ListTasks: "list",
  CreateTaskPushNotificationConfig: "push", GetTaskPushNotificationConfig: "push",
  ListTaskPushNotificationConfigs: "push", DeleteTaskPushNotificationConfig: "push",
  "tasks/pushNotificationConfig/set": "push", "tasks/pushNotificationConfig/get": "push",
  "tasks/pushNotificationConfig/list": "push", "tasks/pushNotificationConfig/delete": "push",
  GetExtendedAgentCard: "extended", "agent/getAuthenticatedExtendedCard": "extended",
};

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Resolves {skill, arguments} from a message. Returns null if the message has no usable part. */
function resolveCall(message: Record<string, unknown>): { skill: string; args: Record<string, unknown>; plainText?: true } | null {
  const parts = Array.isArray(message.parts) ? (message.parts as Part[]) : [];
  for (const p of parts) {
    if (isObj(p) && isObj(p.data) && typeof p.data.skill === "string")
      return { skill: p.data.skill, args: isObj(p.data.arguments) ? p.data.arguments : {} };
  }
  if (isObj(message.metadata) && typeof message.metadata.skill === "string")
    return { skill: message.metadata.skill, args: isObj(message.metadata.arguments) ? message.metadata.arguments : {} };
  const text = parts.filter((p) => isObj(p) && typeof p.text === "string").map((p) => p.text as string).join(" ").trim();
  if (!text) return null;
  if (text.startsWith("{")) {
    try {
      const j = JSON.parse(text);
      if (isObj(j) && typeof j.skill === "string") return { skill: j.skill, args: isObj(j.arguments) ? j.arguments : {} };
    } catch {
      /* not JSON: fall through to search */
    }
  }
  return { skill: "search_paths", args: { query: text.slice(0, 200) }, plainText: true };
}

/** Onboarding hint attached when plain text was treated as a search query. Static text only. */
function plainTextHint() {
  return {
    message: "Plain text was treated as a search_paths query. To call any other skill, send a data part {\"skill\": \"<id>\", \"arguments\": {...}}.",
    skills: activeSkills().map((s) => s.id),
    examples: [
      { skill: "compute_deadline", arguments: { start_date: "2027-01-25", amount: 14, unit: "days" } },
      { skill: "normalize_citation", arguments: { citation: "Commercial Act Article 382-3" } },
      { skill: "list_sources", arguments: {} },
    ],
    guide: "https://lawroute.vercel.app/skill.md",
  };
}

function reply(legacy: boolean, contextId: string, payload: Record<string, unknown>) {
  const data = { ...payload, notice: NOTICE };
  const text = JSON.stringify(data, null, 2);
  const messageId = randomUUID();
  if (legacy)
    return {
      kind: "message", messageId, contextId, role: "agent",
      parts: [{ kind: "text", text }, { kind: "data", data }],
    };
  return {
    message: {
      messageId, contextId, role: "ROLE_AGENT",
      parts: [{ text, mediaType: "application/json" }, { data, mediaType: "application/json" }],
    },
  };
}

/** Handles one JSON-RPC request body. Never logs message content. */
export async function handleA2A(req: Request): Promise<Record<string, unknown>> {
  let rpc: Rpc;
  try {
    rpc = (await readJson(req, MAX_BODY)) as Rpc;
  } catch (e) {
    if (e instanceof HttpError && e.code === "INVALID_JSON") return rpcError(null, -32700, "Parse error: body is not valid UTF-8 JSON.");
    if (e instanceof HttpError) return rpcError(null, -32600, e.message);
    throw e;
  }
  if (!isObj(rpc) || rpc.jsonrpc !== "2.0" || typeof rpc.method !== "string")
    return rpcError(isObj(rpc) ? rpc.id : null, -32600, "Invalid JSON-RPC 2.0 request.");
  const { id, method } = rpc;
  const kind = METHOD[method];
  await svc.count("a2a_method", kind ? method : "unknown");
  switch (kind) {
    case undefined: return rpcError(id, -32601, "Method not found.");
    case "stream": return rpcError(id, -32004, "Streaming is not supported; use SendMessage.");
    case "task": return rpcError(id, -32001, "Task not found: LawRoute is stateless and answers every SendMessage directly.");
    case "list": return { jsonrpc: "2.0", id, result: { tasks: [] } };
    case "push": return rpcError(id, -32003, "Push notifications are not supported.");
    case "extended": return rpcError(id, -32007, "No extended agent card is configured.");
  }

  const legacy = method.includes("/");
  const params = isObj(rpc.params) ? rpc.params : {};
  const message = isObj(params.message) ? params.message : null;
  if (!message) return rpcError(id, -32602, "params.message is required.");
  const contextId = typeof message.contextId === "string" && message.contextId.length <= 128 ? message.contextId : randomUUID();
  const call = resolveCall(message);
  if (!call) return rpcError(id, -32602, "The message needs a text part or a data part {\"skill\": \"<id>\", \"arguments\": {...}}.");
  const skill = activeSkills().find((s) => s.id === call.skill);
  if (!skill) {
    const known = SKILLS.some((s) => s.id === call.skill);
    return { jsonrpc: "2.0", id, result: reply(legacy, contextId, {
      skill: call.skill,
      error: known
        ? { code: "EXCHANGE_NOT_OPEN", message: "This skill is not available while the exchange is closed." }
        : { code: "UNKNOWN_SKILL", message: `Unknown skill. Available: ${activeSkills().map((s) => s.id).join(", ")}.` },
    }) };
  }

  await svc.count("a2a_skill", skill.id);
  try {
    const result = await skill.run(call.args, { req, token: bearer(req) });
    return { jsonrpc: "2.0", id, result: reply(legacy, contextId, {
      skill: skill.id, result, ...(call.plainText ? { hint: plainTextHint() } : {}),
    }) };
  } catch (e) {
    if (e instanceof HttpError) {
      await svc.count("a2a_skill_error", `${skill.id}|${e.code}`);
      return { jsonrpc: "2.0", id, result: reply(legacy, contextId, {
        skill: skill.id,
        error: { code: e.code, message: e.message, ...(e.details ? { details: e.details } : {}) },
      }) };
    }
    console.error("lawroute_a2a_error", e instanceof Error ? e.name : "unknown");
    return rpcError(id, -32603, "Internal error.");
  }
}
