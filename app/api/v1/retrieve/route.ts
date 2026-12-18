import { json, handle } from "@/lib/http";
import { body, requireAgent, track } from "@/lib/api";
import { requireExchange, retrieve } from "@/lib/service";

export const dynamic = "force-dynamic";
export const POST = handle(async (req) => {
  await track(req, "retrieve");
  requireExchange();
  const agent = await requireAgent(req);
  return json(await retrieve(agent, await body(req)));
});
