import { agentCard } from "@/lib/a2a";
import { uaClass } from "@/lib/http";
import { count } from "@/lib/service";

export const dynamic = "force-dynamic";

// A2A Agent Card (A2A >= 0.3 well-known path).
export async function GET(req: Request) {
  await count("public_view", `/.well-known/agent-card.json|json|${uaClass(req)}`);
  return new Response(JSON.stringify(agentCard(), null, 2), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "public, max-age=300",
      "access-control-allow-origin": "*",
    },
  });
}
