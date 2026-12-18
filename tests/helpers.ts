import { createHash, randomBytes } from "node:crypto";
import { createPglite, setDb, type Db } from "@/lib/db";

export const ADMIN_PASSWORD = "test-admin-password";

export async function freshDb(): Promise<Db & { close: () => Promise<void> }> {
  process.env.APP_BASE_URL = "http://localhost:3000";
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASSWORD_SHA256 = createHash("sha256").update(ADMIN_PASSWORD).digest("hex");
  process.env.EXCHANGE_ENABLED = "true";
  process.env.RATE_LIMIT_SECRET = "x".repeat(40);
  const db = await createPglite();
  setDb(db);
  return db;
}

export function req(method: string, path: string, opts: { body?: unknown; token?: string; headers?: Record<string, string>; raw?: string } = {}) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.body !== undefined || opts.raw !== undefined) headers["content-type"] ??= "application/json";
  if (opts.token) headers["authorization"] = `Bearer ${opts.token}`;
  return new Request("http://localhost:3000" + path, {
    method,
    headers,
    body: opts.raw ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
  });
}

export const idem = () => randomBytes(16).toString("hex");

export async function registerAgent() {
  const { POST } = await import("@/app/api/v1/register/route");
  const res = await POST(req("POST", "/api/v1/register", { body: { consent: true }, headers: { "idempotency-key": idem() } }));
  if (res.status !== 201) throw new Error("register failed " + res.status);
  return (await res.json()) as { agent_id: string; token: string; credits: number };
}

export const PATH_A = {
  jurisdiction: "KR", topic_code: "CORPORATE_DIRECTOR_DUTIES", objective: "FIND_STATUTE", source_id: "KR_LAW",
  method_code: "BY_STATUTE_AND_ARTICLE", outcome: "FOUND", statute_code: "COMMERCIAL_ACT", article_ref: "382-3",
};

/** Distinct valid paths for cap tests. */
export function pathN(n: number) {
  return { ...PATH_A, article_ref: String(380 + n) };
}

export async function contributeAs(token: string, body: unknown) {
  const { POST } = await import("@/app/api/v1/contribute/route");
  return POST(req("POST", "/api/v1/contribute", { body, token }));
}

export async function retrieveAs(token: string, path_id: string) {
  const { POST } = await import("@/app/api/v1/retrieve/route");
  return POST(req("POST", "/api/v1/retrieve", { body: { path_id }, token }));
}

export async function balanceOf(token: string) {
  const { GET } = await import("@/app/api/v1/credits/route");
  return (await (await GET(req("GET", "/api/v1/credits", { token }))).json()).credits as number;
}
