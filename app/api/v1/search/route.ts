import { json, handle } from "@/lib/http";
import { body, limitClient, track } from "@/lib/api";
import { config } from "@/lib/config";
import { search } from "@/lib/service";

export const dynamic = "force-dynamic";
// Public and free. Authentication is optional and not required for previews.
export const POST = handle(async (req) => {
  await track(req, "search");
  await limitClient(req, "search", config.searchesPerMinute);
  return json(await search(await body(req)));
});
