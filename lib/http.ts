import { isProduction } from "./config";

// HTTP helpers. Error responses use stable English codes and never echo input.
export const NOTICE = "LawRoute provides research navigation, not legal advice. Research paths are self-reported by agents and unverified.";

const API_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-robots-tag": "noindex",
};

export function json(body: Record<string, unknown>, status = 200, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify({ ...body, notice: NOTICE }), { status, headers: { ...API_HEADERS, ...extra } });
}

export function error(status: number, code: string, message: string, details?: unknown) {
  return json({ error: { code, message, ...(details ? { details } : {}) } }, status);
}

export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

/** Reads a bounded JSON body. Never logs or echoes the content. */
export async function readJson(req: Request, maxBytes: number): Promise<unknown> {
  const ct = req.headers.get("content-type") || "";
  if (!ct.toLowerCase().startsWith("application/json")) throw new HttpError(415, "UNSUPPORTED_MEDIA_TYPE", "Content-Type must be application/json.");
  const len = Number(req.headers.get("content-length") || "0");
  if (len > maxBytes) throw new HttpError(413, "PAYLOAD_TOO_LARGE", `Request body exceeds ${maxBytes} bytes.`);
  const buf = await req.arrayBuffer();
  if (buf.byteLength > maxBytes) throw new HttpError(413, "PAYLOAD_TOO_LARGE", `Request body exceeds ${maxBytes} bytes.`);
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buf));
  } catch {
    throw new HttpError(400, "INVALID_JSON", "Request body is not valid UTF-8 JSON.");
  }
}

export function clientIp(req: Request): string {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0].trim();
  return req.headers.get("x-real-ip") || "unknown";
}

/** Coarse, self-declared user-agent class for aggregate counters. Not proof of identity. */
export function uaClass(req: Request): string {
  const ua = (req.headers.get("user-agent") || "").toLowerCase();
  if (!ua) return "NONE";
  const ai = ["gptbot", "oai-searchbot", "chatgpt-user", "claudebot", "claude-user", "claude-searchbot", "anthropic-ai",
    "perplexitybot", "perplexity-user", "google-extended", "ccbot", "bytespider", "amazonbot", "applebot-extended",
    "meta-externalagent", "mistralai-user", "cohere-ai", "youbot", "duckassistbot"];
  if (ai.some((s) => ua.includes(s))) return "AI_AGENT_OR_CRAWLER";
  const search = ["googlebot", "bingbot", "yeti", "daumoa", "duckduckbot", "yandex", "baiduspider", "applebot", "naverbot"];
  if (search.some((s) => ua.includes(s))) return "SEARCH_CRAWLER";
  const prog = ["curl", "python", "httpx", "node", "axios", "go-http-client", "undici", "java", "okhttp", "wget", "mcp", "postman"];
  if (prog.some((s) => ua.includes(s))) return "PROGRAMMATIC";
  if (ua.includes("bot") || ua.includes("crawl") || ua.includes("spider")) return "OTHER_BOT";
  if (ua.includes("mozilla")) return "BROWSER";
  return "OTHER";
}

/** Wraps a route handler: maps HttpError to JSON, hides unexpected errors. */
export function handle(fn: (req: Request) => Promise<Response>) {
  return async (req: Request) => {
    try {
      return await fn(req);
    } catch (e) {
      if (e instanceof HttpError) return error(e.status, e.code, e.message, e.details);
      // Log only the error class; never request data.
      console.error("lawroute_unhandled_error", e instanceof Error ? e.name : "unknown");
      // Local debugging only; never enabled in production.
      if (process.env.LAWROUTE_DEBUG === "1" && !isProduction()) console.error(e);
      return error(500, "INTERNAL_ERROR", "Unexpected server error.");
    }
  };
}
