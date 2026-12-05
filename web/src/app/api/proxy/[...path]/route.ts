import { NextRequest, NextResponse } from "next/server";
import { API_URL, token } from "@/lib/server";

export const dynamic = "force-dynamic";

// Only these API prefixes are reachable through the proxy; webhooks and telephony callbacks are not.
const ALLOWED = ["auth", "voice", "conversations", "tickets", "kb", "analytics", "users", "telephony/token"];

async function handle(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  const joined = path.join("/");
  if (joined.includes("..") || !ALLOWED.some((p) => joined === p || joined.startsWith(`${p}/`))) {
    return NextResponse.json({ error: { message: "Not found" } }, { status: 404 });
  }
  const jwt = await token();
  if (!jwt) return NextResponse.json({ error: { message: "Not signed in" } }, { status: 401 });

  const headers: Record<string, string> = { Authorization: `Bearer ${jwt}` };
  const ct = req.headers.get("content-type");
  if (ct) headers["Content-Type"] = ct;
  const hasBody = !["GET", "HEAD"].includes(req.method);
  let upstream: Response;
  try {
    upstream = await fetch(`${API_URL()}/${joined}${req.nextUrl.search}`, {
      method: req.method, headers, cache: "no-store",
      body: hasBody ? await req.arrayBuffer() : undefined,
    });
  } catch {
    return NextResponse.json({ error: { message: "API is unreachable" } }, { status: 502 });
  }
  const out = new NextResponse(upstream.status === 204 ? null : await upstream.arrayBuffer(), { status: upstream.status });
  const uct = upstream.headers.get("content-type");
  if (uct) out.headers.set("Content-Type", uct);
  return out;
}
export { handle as GET, handle as POST, handle as PATCH, handle as DELETE };
