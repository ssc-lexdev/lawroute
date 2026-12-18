import { json, handle } from "@/lib/http";
import { body, limitClient, track } from "@/lib/api";
import { config } from "@/lib/config";
import { register, requireExchange } from "@/lib/service";

export const dynamic = "force-dynamic";
export const POST = handle(async (req) => {
  await track(req, "register");
  requireExchange();
  await limitClient(req, "register", config.registrationsPerMinute);
  const b = await body(req);
  const res = await register(b, req.headers.get("idempotency-key"), "DIRECT_API");
  return json(res, 201);
});
