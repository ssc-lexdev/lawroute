// Two-agent demo client: public discovery -> explicit registration -> contribution -> search -> redemption.
// Usage: node examples/agent_client.mjs [baseUrl]   (default http://localhost:3000)
// Uses only local/dummy data. Do not point it at production without operator permission.
import { randomBytes } from "node:crypto";

const BASE = (process.argv[2] || process.env.LAWROUTE_URL || "http://localhost:3000").replace(/\/+$/, "");

async function call(method, path, { body, token, headers = {} } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      ...(body ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      "user-agent": "lawroute-example-client/0.1",
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, json };
}

const log = (step, r) => console.log(`\n## ${step} -> HTTP ${r.status}\n` + JSON.stringify(r.json, (k, v) => (k === "token" ? "<redacted>" : k === "notice" ? undefined : v), 2).slice(0, 1200));

// 1. Public discovery (no registration)
const status = await call("GET", "/api/v1/status");
log("status", status);
if (!status.json.exchange_enabled) {
  console.log("Exchange is not open (phase 1). Public sources and search remain available.");
  log("sources", await call("GET", "/api/v1/sources"));
  process.exit(0);
}
const vocab = await call("GET", "/api/v1/topics");
console.log(`\nvocabulary: ${vocab.json.topics.length} topics, ${vocab.json.statutes.length} statutes`);

// 2. Agent A registers explicitly and contributes a path
const regA = await call("POST", "/api/v1/register", { body: { consent: true, channel: "DIRECT_API" }, headers: { "idempotency-key": randomBytes(16).toString("hex") } });
log("agent A register", regA);
const A = regA.json.token;
const contribution = {
  jurisdiction: "KR", topic_code: "CORPORATE_DIRECTOR_DUTIES", objective: "FIND_STATUTE", source_id: "KR_LAW",
  method_code: "BY_STATUTE_AND_ARTICLE", outcome: "FOUND", statute_code: "COMMERCIAL_ACT", article_ref: "382-3",
};
log("agent A contribute", await call("POST", "/api/v1/contribute", { body: contribution, token: A }));

// 3. Agent B registers, searches, unlocks
const regB = await call("POST", "/api/v1/register", { body: { consent: true, channel: "DIRECT_API" }, headers: { "idempotency-key": randomBytes(16).toString("hex") } });
log("agent B register", regB);
const B = regB.json.token;
const found = await call("POST", "/api/v1/search", { body: { query: "이사의 충실의무", limit: 5 } });
log("agent B search (Korean query)", found);
const pathId = found.json.results?.[0]?.path_id;
if (pathId) {
  log("agent B retrieve", await call("POST", "/api/v1/retrieve", { body: { path_id: pathId }, token: B }));
  log("agent B retrieve again (free)", await call("POST", "/api/v1/retrieve", { body: { path_id: pathId }, token: B }));
}
log("agent A credits", await call("GET", "/api/v1/credits", { token: A }));
log("agent B credits", await call("GET", "/api/v1/credits", { token: B }));
