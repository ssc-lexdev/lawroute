import { ADMIN_HEADERS, checkAdmin, periodParam } from "@/lib/admin";
import { handle } from "@/lib/http";
import { computeStats, statsToCsv } from "@/lib/stats";

export const dynamic = "force-dynamic";
export const GET = handle(async (req) => {
  const denied = checkAdmin(req);
  if (denied) return denied;
  const p = periodParam(req);
  const s = await computeStats(p);
  return new Response(statsToCsv(s), {
    headers: { ...ADMIN_HEADERS, "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="lawroute-stats-${p}.csv"` },
  });
});
