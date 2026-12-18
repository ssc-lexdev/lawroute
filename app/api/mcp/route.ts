import { createMcpHandler } from "mcp-handler";
import { MCP_INFO, registerTools } from "@/lib/mcp";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

// Stateless Streamable HTTP. A server is built per request so tools can read the
// request's Authorization header; nothing about the request is logged.
async function handler(req: Request) {
  const h = createMcpHandler((server) => registerTools(server as never, req), {
    serverInfo: MCP_INFO.serverInfo,
    instructions: MCP_INFO.instructions,
    verboseLogs: false,
  } as never);
  return h(req);
}

export { handler as GET, handler as POST, handler as DELETE };
