import { json, handle } from "@/lib/http";
import { body, requireAgent, track } from "@/lib/api";
import { contribute, requireExchange } from "@/lib/service";

export const dynamic = "force-dynamic";
export const POST = handle(async (req) => {
  await track(req, "contribute");
  requireExchange();
  const agent = await requireAgent(req);
  const res = await contribute(agent, await body(req));
  return json(res.body, res.status);
});
