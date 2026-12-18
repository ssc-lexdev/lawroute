import { GET as cardGet } from "../agent-card.json/route";

export const dynamic = "force-dynamic";

// Legacy A2A (< 0.3) Agent Card path.
export async function GET(req: Request) {
  return cardGet(req);
}
