import { loadPage, resolvePath } from "@/lib/content";
import { uaClass } from "@/lib/http";
import { htmlResponse, markdownResponse, page, renderMarkdown, titleOf } from "@/lib/render";
import { count } from "@/lib/service";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const { pathname } = new URL(req.url);
  const r = resolvePath(pathname);
  if (!r) {
    await count("public_view", `not_found|html|${uaClass(req)}`);
    return htmlResponse(page({ title: "Not found", bodyHtml: "<h1>Not found</h1><p><a href=\"/\">Home</a></p>", canonicalPath: "/", noindex: true }), 404);
  }
  const src = loadPage(r.file)!;
  await count("public_view", `${r.key}|${r.format}|${uaClass(req)}`);
  if (r.format === "md") return markdownResponse(src);
  const mdPath = r.key === "/" ? "/index.md" : `${r.key}.md`;
  return htmlResponse(page({ title: titleOf(src), bodyHtml: renderMarkdown(src), canonicalPath: r.key, markdownPath: mdPath }));
}
