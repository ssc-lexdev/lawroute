import { config } from "@/lib/config";
import { PAGES } from "@/lib/content";

export const dynamic = "force-dynamic";
export function GET() {
  const urls = Object.keys(PAGES).map((p) => `  <url><loc>${config.baseUrl}${p === "/" ? "/" : p}</loc></url>`).join("\n");
  return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`, {
    headers: { "content-type": "application/xml; charset=utf-8" },
  });
}
