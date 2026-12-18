import { ADMIN_HEADERS, checkAdmin, periodParam } from "@/lib/admin";
import { handle } from "@/lib/http";
import { computeStats } from "@/lib/stats";

export const dynamic = "force-dynamic";
export const GET = handle(async (req) => {
  const denied = checkAdmin(req);
  if (denied) return denied;
  const s = await computeStats(periodParam(req));
  return new Response(JSON.stringify(s, null, 2), { headers: { ...ADMIN_HEADERS, "content-type": "application/json; charset=utf-8" } });
});
