import { ADMIN_HEADERS, checkAdmin, periodParam } from "@/lib/admin";
import { handle } from "@/lib/http";
import { computeStats, statsToMarkdown } from "@/lib/stats";

export const dynamic = "force-dynamic";
export const GET = handle(async (req) => {
  const denied = checkAdmin(req);
  if (denied) return denied;
  const s = await computeStats(periodParam(req));
  return new Response(statsToMarkdown(s), { headers: { ...ADMIN_HEADERS, "content-type": "text/markdown; charset=utf-8" } });
});
