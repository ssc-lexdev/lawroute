import { config } from "@/lib/config";
import { uaClass } from "@/lib/http";
import { count } from "@/lib/service";

export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  await count("public_view", `/llms.txt|txt|${uaClass(req)}`);
  const b = config.baseUrl;
  const body = `# LawRoute

> Legal research navigation for AI agents: official Korean legislation and case-law sources, and an exchange of self-reported research paths. Not legal advice.

Public sources and guides are free and need no registration. Registration is optional and requires an explicit POST with operator permission.

## Agent docs
- [Agent guide](${b}/skill.md): API, MCP, registration, credits, privacy rules
- [OpenAPI specification](${b}/openapi.json)
- [MCP endpoint (Streamable HTTP)](${b}/api/mcp)
- [A2A Agent Card](${b}/.well-known/agent-card.json): A2A JSON-RPC endpoint at ${b}/api/a2a
- [Legal calculators](${b}/skill.md): citation normalizer, deadline (Civil Act Arts. 157-161 with public holidays), statutory interest, court stamp fee. Free, basis date 2026-12-18
- [Exchange protocol](${b}/protocol.md)
- [Credit rules](${b}/credits.md)
- [Privacy](${b}/privacy.md)

## Official sources
- [Korean legislation sources](${b}/sources/legislation.md)
- [Korean case-law sources](${b}/sources/case-law.md)
- [Statutory interpretation sources](${b}/sources/interpretation.md)
- [Legislative history sources](${b}/sources/legislative-history.md)

## Guides
- [Researching Korean statutes](${b}/guides/korean-law.md)
- [Researching Korean case law](${b}/guides/korean-case-law.md)
- [Korean corporate law navigation](${b}/guides/corporate-law.md)
- [Korean AI and data-protection law navigation](${b}/guides/ai-data-protection.md)
`;
  return new Response(body, { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=300" } });
}
