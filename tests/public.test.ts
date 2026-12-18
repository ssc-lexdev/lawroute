import { beforeAll, describe, expect, it } from "vitest";
import { freshDb, req } from "./helpers";
import { GET as page } from "@/app/[[...path]]/route";
import { GET as robots } from "@/app/robots.txt/route";
import { GET as sitemap } from "@/app/sitemap.xml/route";
import { GET as llms } from "@/app/llms.txt/route";
import { GET as openapiRoute } from "@/app/openapi.json/route";
import { GET as sourcesRoute } from "@/app/api/v1/sources/route";
import { GET as topicsRoute } from "@/app/api/v1/topics/route";
import { PAGES } from "@/lib/content";
import { renderMarkdown } from "@/lib/render";
import { officialUrl } from "@/lib/registry";

beforeAll(async () => { await freshDb(); });

describe("public face", () => {
  it("serves every allowlisted page as HTML and raw Markdown without cookies", async () => {
    for (const p of Object.keys(PAGES)) {
      const h = await page(req("GET", p));
      expect(h.status, p).toBe(200);
      expect(h.headers.get("content-type")).toContain("text/html");
      expect(h.headers.get("set-cookie")).toBeNull();
      const html = await h.text();
      expect(html).toContain('<html lang="en">');
      expect(html).toContain('rel="canonical"');
      expect(html).not.toContain("<script");
      const mdPath = p === "/" ? "/index.md" : `${p}.md`;
      expect(html).toContain(`href="${mdPath}"`);
      const m = await page(req("GET", mdPath));
      expect(m.status, mdPath).toBe(200);
      expect(m.headers.get("content-type")).toContain("text/markdown");
      expect(await m.text()).not.toContain("{{");
    }
  });

  it("homepage carries the required copy", async () => {
    const md = await (await page(req("GET", "/index.md"))).text();
    for (const s of ["# LAWROUTE", "Find the source. Share the path.", "Registration is optional", "not legal advice"]) expect(md).toContain(s);
  });

  it("never serves arbitrary files (path traversal)", async () => {
    for (const p of ["/../package.json", "/content/index.md", "/guides/../../.env", "/guides/%2e%2e%2fpackage.json", "/sources/legislation.md.bak", "/.well-known/agent-card.json"]) {
      expect((await page(req("GET", p))).status, p).toBe(404);
    }
  });

  it("only claims A2A where it points to the implemented Agent Card", async () => {
    const { GET: card } = await import("@/app/.well-known/agent-card.json/route");
    expect((await card(req("GET", "/.well-known/agent-card.json"))).status).toBe(200);
    for (const p of Object.keys(PAGES)) {
      const md = await (await page(req("GET", p === "/" ? "/index.md" : `${p}.md`))).text();
      if (/\bA2A\b/.test(md)) expect(md).toContain("/.well-known/agent-card.json");
      expect(md).not.toContain("/.well-known/agent.json");
    }
  });

  it("robots, sitemap, llms.txt, openapi", async () => {
    const r = await (await robots()).text();
    expect(r).toContain("Disallow: /admin");
    const s = await (await sitemap()).text();
    expect(s).toContain("<loc>http://localhost:3000/guides/korean-law</loc>");
    expect(s).not.toContain("/admin");
    expect(await (await llms(req("GET", "/llms.txt"))).text()).toContain("/skill.md");
    const o = await (await openapiRoute(req("GET", "/openapi.json"))).json();
    expect(o.openapi).toBe("3.1.0");
    expect(Object.keys(o.paths)).toContain("/api/v1/retrieve");
  });

  it("markdown renderer disables raw HTML (stored XSS)", () => {
    const out = renderMarkdown("<script>alert(1)</script> [x](javascript:alert(1))");
    expect(out).not.toContain("<script>");
    expect(out).not.toContain('href="javascript:');
  });

  it("public registry projections never expose Korean internal names", async () => {
    const s = JSON.stringify(await (await sourcesRoute(req("GET", "/api/v1/sources"))).json());
    const t = JSON.stringify(await (await topicsRoute(req("GET", "/api/v1/topics"))).json());
    expect(s).not.toMatch(/[\uac00-\ud7a3]/);
    expect(t).not.toMatch(/[\uac00-\ud7a3]/);
    expect(s).not.toContain("glaw.scourt.go.kr");
  });

  it("generates official deep links from the trusted registry", () => {
    expect(decodeURI(officialUrl("KR_LAW", "COMMERCIAL_ACT", "382-3"))).toBe("https://www.law.go.kr/법령/상법/제382조의3");
    expect(decodeURI(officialUrl("KR_LAW", "CIVIL_ACT", "750"))).toBe("https://www.law.go.kr/법령/민법/제750조");
    expect(officialUrl("KR_CCOURT")).toBe("https://isearch.ccourt.go.kr/search.do?category=99");
  });
});
