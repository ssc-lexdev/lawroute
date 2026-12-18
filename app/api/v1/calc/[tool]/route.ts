import { error, json, handle } from "@/lib/http";
import { body, limitClient, track } from "@/lib/api";
import { config } from "@/lib/config";
import { computeDeadline, computeInterest, computeStampFee, normalizeCitation } from "@/lib/calc";
import { count } from "@/lib/service";

export const dynamic = "force-dynamic";

const TOOLS: Record<string, (b: unknown) => Record<string, unknown>> = {
  citation: normalizeCitation,
  deadline: computeDeadline,
  interest: computeInterest,
  "stamp-fee": computeStampFee,
};

// Free deterministic calculators. Inputs are processed in memory and never stored.
export const POST = handle(async (req) => {
  const tool = new URL(req.url).pathname.split("/").pop() ?? "";
  const fn = TOOLS[tool];
  if (!fn) return error(404, "NOT_FOUND", "Unknown calculator. Use citation, deadline, interest or stamp-fee.");
  await track(req, `calc_${tool}`);
  await limitClient(req, "calc", config.searchesPerMinute);
  const out = fn(await body(req));
  await count("calc", tool);
  return json(out);
});
