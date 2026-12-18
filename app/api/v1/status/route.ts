import { json, handle } from "@/lib/http";
import { track } from "@/lib/api";
import { status } from "@/lib/service";

export const dynamic = "force-dynamic";
export const GET = handle(async (req) => {
  await track(req, "status");
  return json(status());
});
