import jwt from "jsonwebtoken";
import { MemoryStore } from "../src/store";
import { bearer, makeUser, resetDb, setup } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => (t = await setup()));
beforeEach(() => resetDb(t.prisma));
afterAll(() => t.prisma.$disconnect());

describe("auth", () => {
  it("logs in with valid credentials and returns a usable token", async () => {
    const { user, password } = await makeUser(t.prisma, t.cfg, "AGENT");
    const res = await t.http().post("/auth/login").send({ email: user.email, password });
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ email: user.email, role: "AGENT" });
    expect(res.body.user.passwordHash).toBeUndefined();
    const me = await t.http().get("/auth/me").set(bearer(res.body.token));
    expect(me.status).toBe(200);
    expect(me.body.user.id).toBe(user.id);
  });

  it("gives the same error for a wrong password and an unknown email", async () => {
    const { user } = await makeUser(t.prisma, t.cfg);
    const bad = await t.http().post("/auth/login").send({ email: user.email, password: "wrong-password" });
    const unknown = await t.http().post("/auth/login").send({ email: "nobody@test.dev", password: "wrong-password" });
    expect(bad.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(bad.body.error).toBe(unknown.body.error);
  });

  it("validates the login body", async () => {
    const res = await t.http().post("/auth/login").send({ email: "not-an-email" });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Validation failed");
  });

  it("rejects missing, malformed, expired and wrongly signed tokens", async () => {
    const { user } = await makeUser(t.prisma, t.cfg);
    expect((await t.http().get("/auth/me")).status).toBe(401);
    expect((await t.http().get("/auth/me").set(bearer("garbage"))).status).toBe(401);
    const expired = jwt.sign({ email: user.email, role: "AGENT" }, t.cfg.JWT_SECRET, { subject: user.id, expiresIn: -10 });
    expect((await t.http().get("/auth/me").set(bearer(expired))).status).toBe(401);
    const forged = jwt.sign({ email: user.email, role: "ADMIN" }, "some-other-secret-0123456789", { subject: user.id });
    expect((await t.http().get("/auth/me").set(bearer(forged))).status).toBe(401);
  });

  it("only admins can create users", async () => {
    const agent = await makeUser(t.prisma, t.cfg, "AGENT");
    const admin = await makeUser(t.prisma, t.cfg, "ADMIN");
    const body = { email: "new@test.dev", name: "New", password: "a-long-enough-password" };
    expect((await t.http().post("/users").set(bearer(agent.token)).send(body)).status).toBe(403);
    const ok = await t.http().post("/users").set(bearer(admin.token)).send(body);
    expect(ok.status).toBe(201);
    expect(ok.body.user.role).toBe("AGENT");
    expect((await t.http().post("/users").set(bearer(admin.token)).send(body)).status).toBe(409);
  });

  it("rejects short passwords when creating users", async () => {
    const admin = await makeUser(t.prisma, t.cfg, "ADMIN");
    const res = await t.http().post("/users").set(bearer(admin.token)).send({ email: "x@test.dev", name: "X", password: "short" });
    expect(res.status).toBe(400);
  });

  it("rate-limits login attempts per client", async () => {
    const limited = await setup({ RATE_LIMIT_AUTH: "3" }, new MemoryStore());
    for (let i = 0; i < 3; i++) expect((await limited.http().post("/auth/login").send({ email: "a@test.dev", password: "x" })).status).toBe(401);
    const res = await limited.http().post("/auth/login").send({ email: "a@test.dev", password: "x" });
    expect(res.status).toBe(429);
    expect(res.headers["retry-after"]).toBeDefined();
    await limited.prisma.$disconnect();
  });
});
