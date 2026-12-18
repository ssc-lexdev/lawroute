import { config } from "./config";
import { HttpError, readJson, uaClass } from "./http";
import { agentFromToken, bearer, clientBucket, rateLimit } from "./security";
import { count } from "./service";

export async function track(req: Request, endpoint: string) {
  await count("api_call", `${endpoint}|${uaClass(req)}`);
}

export async function body(req: Request) {
  return readJson(req, config.maxBodyBytes);
}

export async function requireAgent(req: Request) {
  return agentFromToken(bearer(req));
}

export async function limitClient(req: Request, scope: string, perMinute: number) {
  await rateLimit(clientBucket(req, scope), 60, perMinute);
}

export { HttpError };
