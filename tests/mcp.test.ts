import { beforeEach, describe, expect, it } from "vitest";
import { contributeAs, freshDb, PATH_A, registerAgent } from "./helpers";
import { POST as mcp } from "@/app/api/mcp/route";

beforeEach(async () => { await freshDb(); });

async function rpc(method: string, params: unknown, token?: string, id = 1) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": "2025-06-18",
  };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await mcp(new Request("http://localhost:3000/api/mcp", { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) }));
  const text = await res.text();
  const dataLine = text.split("\n").find((l) => l.startsWith("data:"));
  return JSON.parse(dataLine ? dataLine.slice(5) : text);
}

const call = async (name: string, args: unknown, token?: string) => {
  const r = await rpc("tools/call", { name, arguments: args }, token);
  return { isError: r.result?.isError, data: JSON.parse(r.result.content[0].text) };
};

describe("MCP server", () => {
  it("lists tools without claiming anything else", async () => {
    const r = await rpc("tools/list", {});
    const names = r.result.tools.map((t: { name: string }) => t.name);
    expect(names).toEqual(expect.arrayContaining(["lawroute_list_sources", "lawroute_search_paths", "lawroute_register", "lawroute_contribute", "lawroute_retrieve_path", "lawroute_get_credits", "lawroute_delete_me"]));
  });

  it("full flow over MCP: register -> contribute -> search -> retrieve", async () => {
    const reg = await call("lawroute_register", { consent: true });
    expect(reg.isError).toBeFalsy();
    const tokenA = reg.data.token;
    expect(reg.data.credits).toBe(3);
    const c = await call("lawroute_contribute", PATH_A, tokenA);
    expect(c.data.result).toBe("ACCEPTED");
    const b = await registerAgent();
    const s = await call("lawroute_search_paths", { query: "상법 이사" });
    expect(s.data.results).toHaveLength(1);
    const r = await call("lawroute_retrieve_path", { path_id: s.data.results[0].path_id, agent_token: b.token });
    expect(r.data.charged).toBe(1);
    expect(r.data.path.article.ref).toBe("382-3");
    const bad = await call("lawroute_contribute", { ...PATH_A, topic_code: "NOPE" }, tokenA);
    expect(bad.isError).toBe(true);
    const noauth = await call("lawroute_get_credits", {});
    expect(noauth.data.error.code).toBe("AUTH_REQUIRED");
  });

  it("register requires explicit consent", async () => {
    const r = await rpc("tools/call", { name: "lawroute_register", arguments: {} });
    expect(r.error ?? r.result?.isError).toBeTruthy();
  });

  it("hides exchange tools when the exchange is closed", async () => {
    process.env.EXCHANGE_ENABLED = "false";
    try {
      const r = await rpc("tools/list", {});
      const names = r.result.tools.map((t: { name: string }) => t.name);
      expect(names).not.toContain("lawroute_register");
      expect(names).toContain("lawroute_search_paths");
    } finally {
      process.env.EXCHANGE_ENABLED = "true";
    }
  });
});
