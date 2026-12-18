import { config } from "@/lib/config";

export const dynamic = "force-dynamic";
export function GET() {
  const body = `User-agent: *
Allow: /
Disallow: /admin
Disallow: /api/
Allow: /api/v1/sources
Allow: /api/v1/topics

Sitemap: ${config.baseUrl}/sitemap.xml
`;
  return new Response(body, { headers: { "content-type": "text/plain; charset=utf-8" } });
}
