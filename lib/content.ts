import { CONTENT } from "./content.generated";
import { config } from "./config";

/** Explicit allowlist: URL path (without .md) -> content file. Nothing else is served. */
export const PAGES: Record<string, string> = {
  "/": "index.md",
  "/skill": "skill.md",
  "/protocol": "protocol.md",
  "/credits": "credits.md",
  "/privacy": "privacy.md",
  "/sources/legislation": "sources/legislation.md",
  "/sources/case-law": "sources/case-law.md",
  "/sources/interpretation": "sources/interpretation.md",
  "/sources/legislative-history": "sources/legislative-history.md",
  "/guides/korean-law": "guides/korean-law.md",
  "/guides/korean-case-law": "guides/korean-case-law.md",
  "/guides/corporate-law": "guides/corporate-law.md",
  "/guides/ai-data-protection": "guides/ai-data-protection.md",
};

export function loadPage(file: string): string | null {
  const raw = CONTENT[file];
  if (raw === undefined) return null;
  return raw
    .replaceAll("{{BASE_URL}}", config.baseUrl)
    .replaceAll("{{STARTER_CREDITS}}", String(config.starterCredits))
    .replaceAll("{{DAILY_CONTRIBUTION_CAP}}", String(config.dailyContributionCap))
    .replaceAll("{{DAILY_RETRIEVAL_CAP}}", String(config.dailyRetrievalCap))
    .replaceAll("{{RETENTION_DAYS}}", String(config.retentionDays));
}

/** Resolves a request path to {file, format}. Returns null for anything not allowlisted. */
export function resolvePath(pathname: string): { key: string; file: string; format: "html" | "md" } | null {
  let p = pathname.replace(/\/+$/, "") || "/";
  let format: "html" | "md" = "html";
  if (p.endsWith(".md")) {
    format = "md";
    p = p.slice(0, -3);
    if (p === "/index") p = "/";
  }
  const file = PAGES[p];
  return file ? { key: p, file, format } : null;
}
