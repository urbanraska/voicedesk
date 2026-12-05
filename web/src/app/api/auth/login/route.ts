import { NextResponse } from "next/server";
import { API_URL, COOKIE } from "@/lib/server";

export async function POST(req: Request) {
  const body = await req.text();
  let upstream: Response;
  try {
    upstream = await fetch(`${API_URL()}/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body, cache: "no-store" });
  } catch {
    return NextResponse.json({ error: { message: "API is unreachable" } }, { status: 502 });
  }
  const data = await upstream.json().catch(() => ({}));
  if (!upstream.ok) return NextResponse.json(data, { status: upstream.status });
  const res = NextResponse.json({ user: data.user });
  // The JWT lives only in an httpOnly cookie: page scripts (and any XSS) can never read it.
  res.cookies.set(COOKIE, data.token, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 60 * 60 * 8 });
  return res;
}
