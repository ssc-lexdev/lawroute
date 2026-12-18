import { json, handle } from "@/lib/http";
import { requireAgent, track } from "@/lib/api";
import { deleteMe } from "@/lib/service";

export const dynamic = "force-dynamic";
// Deletion stays available even when the exchange is closed.
export const DELETE = handle(async (req) => {
  await track(req, "delete_me");
  const agent = await requireAgent(req);
  return json(await deleteMe(agent));
});
