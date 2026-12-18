import { openapi } from "@/lib/openapi";
import { uaClass } from "@/lib/http";
import { count } from "@/lib/service";

export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  await count("public_view", `/openapi.json|json|${uaClass(req)}`);
  return new Response(JSON.stringify(openapi(), null, 2), { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=300" } });
}
