import { SIGNATURE_HEADER, backoffMs, sign, verify } from "../src/services/webhooks";
import { makeTurn, resetDb, setup } from "./helpers";
import { persistTurn } from "../src/services/turns";

const SECRET = "test-webhook-secret-0123456789";

describe("signature primitives", () => {
  const body = JSON.stringify({ id: "e1" });
  const now = 1_800_000_000;

  it("accepts a correct signature", () => {
    expect(verify(SECRET, body, sign(SECRET, body, now), 300, now)).toEqual({ ok: true });
  });
  it("rejects a tampered body, a wrong secret and a missing header", () => {
    expect(verify(SECRET, body + " ", sign(SECRET, body, now), 300, now)).toEqual({ ok: false, reason: "mismatch" });
    expect(verify(SECRET, body, sign("another-secret-0123456789", body, now), 300, now)).toEqual({ ok: false, reason: "mismatch" });
    expect(verify(SECRET, body, undefined, 300, now)).toEqual({ ok: false, reason: "missing" });
  });
  it("rejects replays outside the tolerance window, in both directions", () => {
    expect(verify(SECRET, body, sign(SECRET, body, now - 301), 300, now)).toEqual({ ok: false, reason: "stale" });
    expect(verify(SECRET, body, sign(SECRET, body, now + 301), 300, now)).toEqual({ ok: false, reason: "stale" });
    expect(verify(SECRET, body, sign(SECRET, body, now - 299), 300, now).ok).toBe(true);
  });
  it("rejects malformed headers without throwing", () => {
    expect(verify(SECRET, body, "nonsense", 300, now).ok).toBe(false);
    expect(verify(SECRET, body, "t=abc,v1=zz", 300, now).ok).toBe(false);
    expect(verify(SECRET, body, `t=${now},v1=abcd`, 300, now)).toEqual({ ok: false, reason: "mismatch" });
  });
  it("backs off exponentially with bounded jitter and a cap", () => {
    const mid = () => 0.5;
    expect([1, 2, 3, 4].map((n) => backoffMs(n, mid))).toEqual([5000, 10000, 20000, 40000]);
    expect(backoffMs(1, () => 0)).toBe(4000);
    expect(backoffMs(1, () => 1)).toBe(6000);
    expect(backoffMs(30, mid)).toBe(15 * 60 * 1000);
  });
});

describe("POST /webhooks/crm", () => {
  let t: Awaited<ReturnType<typeof setup>>;
  let ticketId: string;
  beforeAll(async () => (t = await setup()));
  beforeEach(async () => {
    await resetDb(t.prisma);
    const out = await persistTurn(t.prisma, t.cfg, { turn: makeTurn({ escalate: true, escalation_reason: "needs_human" }), channel: "WEB" });
    ticketId = out.ticketId!;
  });
  afterAll(() => t.prisma.$disconnect());

  const post = (body: object, opts: { secret?: string; t?: number; raw?: string } = {}) => {
    const raw = opts.raw ?? JSON.stringify(body);
    return t.http().post("/webhooks/crm").set("Content-Type", "application/json").set(SIGNATURE_HEADER, sign(opts.secret ?? SECRET, raw, opts.t)).send(raw);
  };
  const event = (over: object = {}) => ({ id: "evt-1", type: "ticket.updated", data: { ticketId, status: "RESOLVED" }, ...over });

  it("updates the ticket for a correctly signed event", async () => {
    const res = await post(event());
    expect(res.status).toBe(200);
    expect((await t.prisma.ticket.findUniqueOrThrow({ where: { id: ticketId } })).status).toBe("RESOLVED");
  });

  it("rejects a bad signature, a stale timestamp and an unsigned request", async () => {
    expect((await post(event(), { secret: "wrong-secret-0123456789" })).status).toBe(401);
    expect((await post(event(), { t: Math.floor(Date.now() / 1000) - 3600 })).status).toBe(401);
    expect((await t.http().post("/webhooks/crm").send(event())).status).toBe(401);
    expect((await t.prisma.ticket.findUniqueOrThrow({ where: { id: ticketId } })).status).toBe("OPEN");
  });

  it("is idempotent: a redelivered event id is acknowledged and not applied twice", async () => {
    expect((await post(event())).status).toBe(200);
    await t.prisma.ticket.update({ where: { id: ticketId }, data: { status: "IN_PROGRESS" } });
    const again = await post(event());
    expect(again.status).toBe(200);
    expect(again.body.duplicate).toBe(true);
    expect((await t.prisma.ticket.findUniqueOrThrow({ where: { id: ticketId } })).status).toBe("IN_PROGRESS");
  });

  it("finds tickets by externalId", async () => {
    await t.prisma.ticket.update({ where: { id: ticketId }, data: { externalId: "CRM-1" } });
    const res = await post(event({ id: "evt-2", data: { externalId: "CRM-1", status: "IN_PROGRESS" } }));
    expect(res.status).toBe(200);
    expect((await t.prisma.ticket.findUniqueOrThrow({ where: { id: ticketId } })).status).toBe("IN_PROGRESS");
  });

  it("acknowledges unknown tickets with 202 and lets a corrected event reuse the id", async () => {
    const res = await post(event({ data: { ticketId: "22222222-2222-4222-8222-222222222222", status: "RESOLVED" } }));
    expect(res.status).toBe(202);
    expect(await t.prisma.inboundWebhookEvent.count()).toBe(0);
    expect((await post(event())).status).toBe(200);
  });

  it("rejects invalid payloads after verifying the signature", async () => {
    expect((await post(event({ data: { status: "WRONG", ticketId } }))).status).toBe(400);
    expect((await post(event({ data: { status: "RESOLVED" } }))).status).toBe(400);
  });
});
