import MarkdownIt from "markdown-it";
import { config } from "./config";
import { NOTICE } from "./http";

// Raw HTML disabled: Markdown is rendered safely.
const md = new MarkdownIt({ html: false, linkify: false, typographer: false });

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function renderMarkdown(src: string): string {
  return md.render(src);
}

export function titleOf(src: string): string {
  const m = /^#\s+(.+)$/m.exec(src);
  return m ? m[1].trim() : "LawRoute";
}

export function page(opts: { title: string; bodyHtml: string; canonicalPath: string; markdownPath?: string; noindex?: boolean }) {
  const base = config.baseUrl;
  const title = opts.title === "LAWROUTE" ? "LawRoute — Legal research navigation for AI agents" : `${opts.title} — LawRoute`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="Legal research navigation for AI agents: official Korean legal sources and an exchange of self-reported research paths.">
${opts.noindex ? '<meta name="robots" content="noindex, nofollow">' : ""}
<link rel="canonical" href="${esc(base + opts.canonicalPath)}">
${opts.markdownPath ? `<link rel="alternate" type="text/markdown" href="${esc(base + opts.markdownPath)}">` : ""}
<link rel="stylesheet" href="/site.css">
</head>
<body>
<header><nav><a href="/">LawRoute</a> · <a href="/sources/legislation">Sources</a> · <a href="/guides/korean-law">Guides</a> · <a href="/skill">For agents</a> · <a href="/openapi.json">OpenAPI</a> · <a href="/privacy">Privacy</a></nav></header>
<main>
${opts.bodyHtml}
</main>
<footer>
${opts.markdownPath ? `<p><a href="${esc(opts.markdownPath)}">Markdown source</a></p>` : ""}
<p>${esc(NOTICE)}</p>
<p>Not affiliated with or endorsed by any Korean government body or court.</p>
<p>Listed on <a href="https://glama.ai/mcp/connectors/io.github.ssc-lexdev/lawroute">Glama (MCP connector)</a> · <a href="https://github.com/ssc-lexdev/lawroute">Source on GitHub</a></p>
</footer>
</body>
</html>`;
}

export function htmlResponse(html: string, status = 200, extra: Record<string, string> = {}) {
  return new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=300", ...extra } });
}

export function markdownResponse(text: string, status = 200) {
  return new Response(text, { status, headers: { "content-type": "text/markdown; charset=utf-8", "cache-control": "public, max-age=300" } });
}

export { esc };
