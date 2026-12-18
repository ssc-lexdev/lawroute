import { config } from "@/lib/config";
import { getDb } from "@/lib/db";
import { error, handle, json } from "@/lib/http";
import { safeEqual } from "@/lib/security";

export const dynamic = "force-dynamic";
// Daily retention job (Vercel Cron sends "Authorization: Bearer $CRON_SECRET").
export const GET = handle(async (req) => {
  const secret = process.env.CRON_SECRET || "";
  const got = req.headers.get("authorization") || "";
  if (secret.length < 16 || !safeEqual(got, `Bearer ${secret}`)) return error(401, "UNAUTHORIZED", "Cron secret required.");
  const db = await getDb();
  const r = await db.query<{ r: unknown }>("select lawroute.maintenance($1) as r", [config.retentionDays]);
  return json({ maintenance: r.rows[0].r });
});
