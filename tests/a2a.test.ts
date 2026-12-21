import { beforeEach, describe, expect, it } from "vitest";
import { contributeAs, freshDb, PATH_A, registerAgent } from "./helpers";
import { POST as a2a } from "@/app/api/a2a/route";
import { GET as card } from "@/app/.well-known/agent-card.json/route";
import { GET as legacyCard } from "@/app/.well-known/agent.json/route";

beforeEach(async () => { await freshDb(); });

async function rpc(method: string, params: unknown, token?: string, raw?: string) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await a2a(new Request("http://localhost:3000/api/a2a", {
    method: "POST", headers, body: raw ?? JSON.stringify({ jsonrpc: "2.0", id: 7, method, params }),
  }));
  expect(res.status).toBe(200);
  return res.json();
}

const send = (parts: unknown[], token?: string, extra: Record<string, unknown> = {}) =>
  rpc("SendMessage", { message: { messageId: "m1", role: "ROLE_USER", parts, ...extra } }, token);
const skill = (id: string, args: Record<string, unknown> = {}, token?: string) => send([{ data: { skill: id, arguments: args } }], token);
const dataOf = (r: any) => r.result.message.parts.find((p: any) => p.data).data;

describe("A2A agent card", () => {
  it("serves a valid 1.0 card at both well-known paths", async () => {
    const c = await (await card(new Request("http://localhost:3000/.well-known/agent-card.json"))).json();
    for (const k of ["name", "description", "supportedInterfaces", "version", "capabilities", "defaultInputModes", "defaultOutputModes", "skills"])
      expect(c).toHaveProperty(k);
    expect(c.supportedInterfaces[0]).toEqual({ url: "http://localhost:3000/api/a2a", protocolBinding: "JSONRPC", protocolVersion: "1.0" });
    expect(c.skills.map((s: { id: string }) => s.id)).toEqual(
      ["list_sources", "list_vocabulary", "search_paths", "normalize_citation", "compute_deadline", "compute_interest", "compute_stamp_fee", "register", "contribute", "retrieve_path", "get_credits", "delete_me"]);
    for (const s of c.skills) for (const k of ["id", "name", "description", "tags"]) expect(s).toHaveProperty(k);
    expect(JSON.stringify(c)).not.toMatch(/[가-힣]/);
    const l = await (await legacyCard(new Request("http://localhost:3000/.well-known/agent.json"))).json();
    expect(l.name).toBe("LawRoute");
  });

  it("hides exchange skills while the exchange is closed", async () => {
    process.env.EXCHANGE_ENABLED = "false";
    const c = await (await card(new Request("http://localhost:3000/.well-known/agent-card.json"))).json();
    expect(c.skills.map((s: { id: string }) => s.id)).toEqual(["list_sources", "list_vocabulary", "search_paths", "normalize_citation", "compute_deadline", "compute_interest", "compute_stamp_fee"]);
    const r = await skill("register", { consent: true });
    expect(dataOf(r).error.code).toBe("EXCHANGE_NOT_OPEN");
  });
});

describe("A2A JSON-RPC", () => {
  it("lists sources via a data part (1.0 shape)", async () => {
    const r = await skill("list_sources");
    expect(r.jsonrpc).toBe("2.0");
    expect(r.id).toBe(7);
    expect(r.result.message.role).toBe("ROLE_AGENT");
    expect(r.result.message.parts[0].kind).toBeUndefined();
    expect(dataOf(r).result.sources.length).toBeGreaterThanOrEqual(8);
    expect(dataOf(r).notice).toMatch(/not legal advice/);
  });

  it("treats plain text as a search query and accepts A2A 0.3 requests", async () => {
    const r = await rpc("message/send", { message: { kind: "message", messageId: "m2", role: "user", contextId: "ctx-1", parts: [{ kind: "text", text: "이사의 충실의무" }] } });
    expect(r.result.kind).toBe("message");
    expect(r.result.role).toBe("agent");
    expect(r.result.contextId).toBe("ctx-1");
    const d = r.result.parts.find((p: any) => p.kind === "data").data;
    expect(d.skill).toBe("search_paths");
    expect(d.result.matched_topics[0].code).toBe("CORPORATE_DIRECTOR_DUTIES");
    expect(d.hint.skills).toContain("compute_deadline");
    expect(d.hint.examples.length).toBeGreaterThan(0);
  });

  it("adds no hint to explicit skill calls and names the invalid calculator field", async () => {
    const ok = dataOf(await skill("search_paths", { query: "director duty of loyalty" }));
    expect(ok.hint).toBeUndefined();
    const bad = dataOf(await skill("compute_deadline", { start_date: "2027-01-25", amount: 14, unit: "fortnights" }));
    expect(bad.error.code).toBe("VALIDATION_FAILED");
    expect(bad.error.details).toContainEqual({ field: "unit", code: "invalid_value" });
  });

  it("accepts a skill call encoded as JSON text", async () => {
    const r = await send([{ text: JSON.stringify({ skill: "list_vocabulary" }) }]);
    expect(dataOf(r).skill).toBe("list_vocabulary");
    expect(dataOf(r).result.channels).toContain("A2A");
  });

  it("full flow: register -> contribute -> search -> retrieve -> credits", async () => {
    const reg = dataOf(await skill("register", { consent: true }));
    expect(reg.result.credits).toBe(3);
    const tokenA = reg.result.token;
    const c = dataOf(await skill("contribute", PATH_A, tokenA));
    expect(c.result.result).toBe("ACCEPTED");
    const b = await registerAgent();
    const s = dataOf(await skill("search_paths", { query: "Commercial Act director" }));
    const pathId = s.result.results[0].path_id;
    const unlocked = dataOf(await skill("retrieve_path", { path_id: pathId }, b.token));
    expect(unlocked.result.path.article.ref).toBe("382-3");
    expect(unlocked.result.charged).toBe(1);
    expect(dataOf(await skill("get_credits", {}, b.token)).result.credits).toBe(2);
  });

  it("reports skill errors in the message, never echoing input", async () => {
    const noAuth = dataOf(await skill("contribute", PATH_A));
    expect(noAuth.error.code).toBe("AUTH_REQUIRED");
    const b = await registerAgent();
    await contributeAs(b.token, PATH_A);
    const bad = dataOf(await skill("contribute", { ...PATH_A, topic_code: "SECRET_CLIENT_NAME" }, b.token));
    expect(bad.error.code).toBe("VALIDATION_FAILED");
    expect(JSON.stringify(bad)).not.toContain("SECRET_CLIENT_NAME");
    expect(dataOf(await skill("delete_me", {}, b.token)).error.code).toBe("VALIDATION_FAILED");
    expect(dataOf(await skill("nope")).error.code).toBe("UNKNOWN_SKILL");
  });

  it("returns standard JSON-RPC / A2A errors", async () => {
    expect((await rpc("Nope", {})).error.code).toBe(-32601);
    expect((await rpc("GetTask", { id: "x" })).error.code).toBe(-32001);
    expect((await rpc("tasks/get", { id: "x" })).error.code).toBe(-32001);
    expect((await rpc("SendStreamingMessage", {})).error.code).toBe(-32004);
    expect((await rpc("CreateTaskPushNotificationConfig", {})).error.code).toBe(-32003);
    expect((await rpc("SendMessage", {})).error.code).toBe(-32602);
    expect((await send([])).error.code).toBe(-32602);
    expect((await rpc("", {}, undefined, "{not json")).error.code).toBe(-32700);
    expect((await rpc("", {}, undefined, JSON.stringify({ id: 1, method: "SendMessage" }))).error.code).toBe(-32600);
    expect((await rpc("ListTasks", {})).result).toEqual({ tasks: [] });
  });
});
