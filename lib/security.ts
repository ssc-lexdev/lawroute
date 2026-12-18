import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { getDb } from "./db";
import { config, rateLimitSecret } from "./config";
import { clientIp, HttpError } from "./http";

export const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

export function newToken(): string {
  return "lr_" + randomBytes(32).toString("base64url");
}

export function bearer(req: Request): string | null {
  const h = req.headers.get("authorization");
  if (!h) return null;
  const m = /^Bearer\s+(lr_[A-Za-z0-9_-]{43})$/.exec(h.trim());
  return m ? m[1] : "";
}

/** Resolves a token to an active agent id. Tokens are stored only as SHA-256 hashes. */
export async function agentFromToken(token: string | null | undefined): Promise<string> {
  if (token === null || token === undefined) throw new HttpError(401, "AUTH_REQUIRED", "Bearer token required.");
  if (!/^lr_[A-Za-z0-9_-]{43}$/.test(token)) throw new HttpError(401, "INVALID_TOKEN", "Token is invalid or revoked.");
  const db = await getDb();
  const r = await db.query<{ id: string }>("select id from lawroute.agents where token_hash = $1 and active", [sha256(token)]);
  if (!r.rows[0]) throw new HttpError(401, "INVALID_TOKEN", "Token is invalid or revoked.");
  const id = r.rows[0].id;
  await rateLimit(`agent:${id}`, 60, config.agentCallsPerMinute);
  return id;
}

/** Transient client bucket: HMAC of IP + scope + UTC day. The raw IP is never stored. */
export function clientBucket(req: Request, scope: string): string {
  const day = new Date().toISOString().slice(0, 10);
  return "c:" + scope + ":" + createHmac("sha256", rateLimitSecret()).update(`${clientIp(req)}|${scope}|${day}`).digest("hex").slice(0, 24);
}

export async function rateLimit(key: string, windowSeconds: number, limit: number) {
  const db = await getDb();
  const r = await db.query<{ ok: boolean }>("select lawroute.rate_hit($1, $2, $3) as ok", [key, windowSeconds, limit]);
  if (!r.rows[0]?.ok) throw new HttpError(429, "RATE_LIMITED", "Too many requests. Retry later.");
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a), bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}
