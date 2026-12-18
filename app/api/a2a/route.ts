import { agentCard, handleA2A } from "@/lib/a2a";
import { uaClass } from "@/lib/http";
import { count } from "@/lib/service";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" };

// A2A JSON-RPC endpoint. JSON-RPC errors are returned with HTTP 200, per JSON-RPC over HTTP.
export async function POST(req: Request) {
  await count("api_call", `a2a|${uaClass(req)}`);
  return new Response(JSON.stringify(await handleA2A(req)), { headers: HEADERS });
}

// Convenience: GET on the endpoint returns the Agent Card.
export async function GET() {
  return new Response(JSON.stringify(agentCard()), { headers: { ...HEADERS, "access-control-allow-origin": "*" } });
}
