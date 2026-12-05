/** @jest-environment node */
import { NextRequest } from "next/server";

const cookieJar: Record<string, string> = {};
jest.mock("next/headers", () => ({ cookies: async () => ({ get: (k: string) => (cookieJar[k] ? { value: cookieJar[k] } : undefined) }) }));

import { GET, POST } from "@/app/api/proxy/[...path]/route";
import { POST as login } from "@/app/api/auth/login/route";

const ctx = (path: string[]) => ({ params: Promise.resolve({ path }) });
beforeEach(() => { delete cookieJar.vd_token; process.env.API_URL = "http://api.test"; });

describe("proxy route", () => {
  it("rejects calls with no session cookie", async () => {
    const res = await GET(new NextRequest("http://x/api/proxy/tickets"), ctx(["tickets"]));
    expect(res.status).toBe(401);
  });
  it("only forwards allow-listed API prefixes", async () => {
    cookieJar.vd_token = "jwt";
    for (const p of [["webhooks", "crm"], ["mock-crm", "tickets"], ["telephony", "voice"], ["tickets", "..", "webhooks"]]) {
      expect((await GET(new NextRequest("http://x/api/proxy/" + p.join("/")), ctx(p))).status).toBe(404);
    }
  });
  it("attaches the bearer token from the cookie and relays status and body", async () => {
    cookieJar.vd_token = "jwt-123";
    const f = jest.fn(async () => new Response(JSON.stringify({ ok: 1 }), { status: 201, headers: { "content-type": "application/json" } }));
    global.fetch = f as any;
    const res = await POST(new NextRequest("http://x/api/proxy/kb/documents?x=1", { method: "POST", body: "hello", headers: { "content-type": "text/plain" } }), ctx(["kb", "documents"]));
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ ok: 1 });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://api.test/kb/documents?x=1");
    expect((init.headers as any).Authorization).toBe("Bearer jwt-123");
  });
  it("answers 502 when the API is down", async () => {
    cookieJar.vd_token = "jwt";
    global.fetch = jest.fn(async () => { throw new Error("ECONNREFUSED"); }) as any;
    expect((await GET(new NextRequest("http://x/api/proxy/tickets"), ctx(["tickets"]))).status).toBe(502);
  });
});

describe("login route", () => {
  it("stores the JWT in an httpOnly cookie and never returns it in the body", async () => {
    global.fetch = jest.fn(async () => new Response(JSON.stringify({ token: "secret-jwt", user: { id: "1", name: "A" } }), { status: 200 })) as any;
    const res = await login(new Request("http://x/api/auth/login", { method: "POST", body: JSON.stringify({ email: "a", password: "b" }) }));
    expect(res.status).toBe(200);
    expect(JSON.stringify(await res.json())).not.toContain("secret-jwt");
    const set = res.headers.get("set-cookie")!;
    expect(set).toContain("vd_token=secret-jwt");
    expect(set.toLowerCase()).toContain("httponly");
  });
  it("passes through bad-credential errors without a cookie", async () => {
    global.fetch = jest.fn(async () => new Response(JSON.stringify({ error: { message: "Invalid credentials" } }), { status: 401 })) as any;
    const res = await login(new Request("http://x/api/auth/login", { method: "POST", body: "{}" }));
    expect(res.status).toBe(401);
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});
