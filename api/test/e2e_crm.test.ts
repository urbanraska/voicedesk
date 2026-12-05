import request from "supertest";
import { processDueDeliveries, sign, SIGNATURE_HEADER } from "../src/services/webhooks";
import { bearer, makeTurn, makeUser, resetDb, setup } from "./helpers";

/** End to end: escalated turn -> outbound signed webhook -> mock CRM (same app) -> external id -> inbound CRM update. */
describe("escalation to CRM round trip", () => {
  let t: Awaited<ReturnType<typeof setup>>;
  beforeAll(async () => (t = await setup()));
  beforeEach(() => resetDb(t.prisma));
  afterAll(() => t.prisma.$disconnect());

  it("creates a CRM record, stores its id, and applies a CRM status update back", async () => {
    const { token } = await makeUser(t.prisma, t.cfg, "AGENT");
    const admin = await makeUser(t.prisma, t.cfg, "ADMIN");
    t.voice.next = makeTurn({ escalate: true, escalation_reason: "human_requested", transcript: "I need a supervisor" });
    const turn = await t.http().post("/voice/turn-text").set(bearer(token)).send({ text: "I need a supervisor" });
    expect(turn.body.ticketId).toBeTruthy();

    // The worker's fetch is routed straight into the in-process app, so the mock CRM verifies the real signature.
    const viaApp = (async (url: string, init: RequestInit) => {
      const r = await request(t.app).post(new URL(url).pathname).set(init.headers as Record<string, string>).set("Content-Type", "application/json").send(String(init.body));
      return new Response(JSON.stringify(r.body), { status: r.status });
    }) as unknown as typeof fetch;
    const out = await processDueDeliveries({ prisma: t.prisma, cfg: t.cfg, fetchFn: viaApp, now: () => new Date(Date.now() + 1000) });
    expect(out.delivered).toBe(1);

    const ticket = await t.prisma.ticket.findUniqueOrThrow({ where: { id: turn.body.ticketId } });
    expect(ticket.externalId).toMatch(/^CRM-\d{5}$/);
    const crm = await t.http().get("/mock-crm/tickets").set(bearer(admin.token));
    expect(crm.body.items[0].externalId).toBe(ticket.externalId);

    const raw = JSON.stringify({ id: "crm-evt-1", type: "ticket.updated", data: { externalId: ticket.externalId, status: "RESOLVED" } });
    const back = await t.http().post("/webhooks/crm").set("Content-Type", "application/json").set(SIGNATURE_HEADER, sign(t.cfg.WEBHOOK_SECRET, raw)).send(raw);
    expect(back.status).toBe(200);
    expect((await t.prisma.ticket.findUniqueOrThrow({ where: { id: ticket.id } })).status).toBe("RESOLVED");
  });

  it("the mock CRM refuses unsigned requests", async () => {
    expect((await t.http().post("/mock-crm/tickets").send({ id: "x" })).status).toBe(401);
  });
});
