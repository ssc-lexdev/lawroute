import { ADMIN_HEADERS, checkAdmin, periodParam } from "@/lib/admin";
import { handle } from "@/lib/http";
import { htmlResponse, page } from "@/lib/render";
import { computeStats, statsToHtml } from "@/lib/stats";

export const dynamic = "force-dynamic";
export const GET = handle(async (req) => {
  const denied = checkAdmin(req);
  if (denied) return denied;
  const s = await computeStats(periodParam(req));
  return htmlResponse(page({ title: "Research dashboard", bodyHtml: statsToHtml(s), canonicalPath: "/admin", noindex: true }), 200, ADMIN_HEADERS);
});
