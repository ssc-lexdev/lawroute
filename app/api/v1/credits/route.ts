import { json, handle } from "@/lib/http";
import { requireAgent, track } from "@/lib/api";
import { balance, requireExchange } from "@/lib/service";

export const dynamic = "force-dynamic";
export const GET = handle(async (req) => {
  await track(req, "credits");
  requireExchange();
  const agent = await requireAgent(req);
  return json(await balance(agent));
});
