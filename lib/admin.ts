import { isProduction } from "./config";
import { sha256, safeEqual } from "./security";

const ADMIN_HEADERS = { "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" };

/** HTTP Basic auth against ADMIN_USER / ADMIN_PASSWORD_SHA256. Fails closed when unconfigured. */
export function checkAdmin(req: Request): Response | null {
  const user = process.env.ADMIN_USER || "admin";
  const hash = (process.env.ADMIN_PASSWORD_SHA256 || "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hash)) {
    return new Response(isProduction() ? "Admin is not configured." : "Admin is not configured. Set ADMIN_PASSWORD_SHA256.", { status: 503, headers: ADMIN_HEADERS });
  }
  const h = req.headers.get("authorization") || "";
  const m = /^Basic\s+([A-Za-z0-9+/=]+)$/.exec(h);
  if (m) {
    const decoded = Buffer.from(m[1], "base64").toString("utf8");
    const i = decoded.indexOf(":");
    if (i > 0 && safeEqual(decoded.slice(0, i), user) && safeEqual(sha256(decoded.slice(i + 1)), hash)) return null;
  }
  return new Response("Authentication required.", { status: 401, headers: { ...ADMIN_HEADERS, "www-authenticate": 'Basic realm="LawRoute admin", charset="UTF-8"' } });
}

export function periodParam(req: Request) {
  const p = new URL(req.url).searchParams.get("period");
  return p === "today" || p === "7d" || p === "30d" || p === "all" ? p : "7d";
}

export { ADMIN_HEADERS };
