import { processDueDeliveries, SIGNATURE_HEADER, verify } from "../src/services/webhooks";
import { persistTurn } from "../src/services/turns";
import { makeTurn, resetDb, setup } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
let T0: Date; // set after the delivery row exists: its nextAttemptAt defaults to the database clock
beforeAll(async () => (t = await setup({ WEBHOOK_MAX_ATTEMPTS: "3" })));
beforeEach(async () => {
  await resetDb(t.prisma);
  await persistTurn(t.prisma, t.cfg, { turn: makeTurn({ escalate: true, escalation_reason: "needs_human" }), channel: "WEB" });
  T0 = new Date(Date.now() + 1000);
});
afterAll(() => t.prisma.$disconnect());

const reply = (status: number, body: object = {}) => async () => new Response(JSON.stringify(body), { status });
const delivery = () => t.prisma.webhookDelivery.findFirstOrThrow();

describe("webhook delivery worker", () => {
  it("delivers with a verifiable signature and stores the CRM external id", async () => {
    let seen: { headers: Record<string, string>; body: string } | undefined;
    const fetchFn = (async (_url: string, init: RequestInit) => {
      seen = { headers: init.headers as Record<string, string>, body: String(init.body) };
      return new Response(JSON.stringify({ externalId: "CRM-77" }), { status: 201 });
    }) as unknown as typeof fetch;
    const r = await processDueDeliveries({ prisma: t.prisma, cfg: t.cfg, fetchFn, now: () => T0 });
    expect(r).toEqual({ delivered: 1, retried: 0, failed: 0 });
    expect(verify(t.cfg.WEBHOOK_SECRET, seen!.body, seen!.headers[SIGNATURE_HEADER], 300).ok).toBe(true);
    expect(seen!.headers["Idempotency-Key"]).toMatch(/^ticket\.created:/);
    expect((await delivery()).status).toBe("DELIVERED");
    expect((await t.prisma.ticket.findFirstOrThrow()).externalId).toBe("CRM-77");
  });

  it("retries 5xx with backoff, then marks the delivery FAILED after the maximum attempts", async () => {
    let now = T0;
    for (const expected of ["retried", "retried", "failed"] as const) {
      const r = await processDueDeliveries({ prisma: t.prisma, cfg: t.cfg, fetchFn: reply(503) as unknown as typeof fetch, now: () => now, rand: () => 0.5 });
      expect(r[expected]).toBe(1);
      const d = await delivery();
      if (expected === "retried") {
        expect(d.status).toBe("PENDING");
        expect(d.nextAttemptAt.getTime()).toBeGreaterThan(now.getTime());
        now = new Date(d.nextAttemptAt.getTime() + 1);
      }
    }
    const d = await delivery();
    expect(d).toMatchObject({ status: "FAILED", attempts: 3, lastError: "HTTP 503" });
  });

  it("does not attempt a delivery before its next attempt time", async () => {
    await processDueDeliveries({ prisma: t.prisma, cfg: t.cfg, fetchFn: reply(500) as unknown as typeof fetch, now: () => T0, rand: () => 0.5 });
    const fetchFn = jest.fn(reply(200));
    const r = await processDueDeliveries({ prisma: t.prisma, cfg: t.cfg, fetchFn: fetchFn as unknown as typeof fetch, now: () => new Date(T0.getTime() + 1000) });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(r).toEqual({ delivered: 0, retried: 0, failed: 0 });
  });

  it("treats 4xx (except 408/429) as permanent failures but retries 429", async () => {
    await processDueDeliveries({ prisma: t.prisma, cfg: t.cfg, fetchFn: reply(400) as unknown as typeof fetch, now: () => T0 });
    expect((await delivery()).status).toBe("FAILED");
    await t.prisma.webhookDelivery.update({ where: { id: (await delivery()).id }, data: { status: "PENDING", attempts: 0, nextAttemptAt: T0 } });
    await processDueDeliveries({ prisma: t.prisma, cfg: t.cfg, fetchFn: reply(429) as unknown as typeof fetch, now: () => T0 });
    expect((await delivery()).status).toBe("PENDING");
  });

  it("retries network errors", async () => {
    const boom = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    const r = await processDueDeliveries({ prisma: t.prisma, cfg: t.cfg, fetchFn: boom, now: () => T0 });
    expect(r.retried).toBe(1);
    expect((await delivery()).lastError).toBe("ECONNREFUSED");
  });

  it("never lets two concurrent workers deliver the same row", async () => {
    const fetchFn = jest.fn(async () => new Response("{}", { status: 200 }));
    const run = () => processDueDeliveries({ prisma: t.prisma, cfg: t.cfg, fetchFn: fetchFn as unknown as typeof fetch, now: () => T0 });
    const [a, b] = await Promise.all([run(), run()]);
    expect(a.delivered + b.delivered).toBe(1);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("re-enqueueing the same event is a no-op (idempotency key)", async () => {
    const ticket = await t.prisma.ticket.findFirstOrThrow();
    const { enqueueTicketEvent } = await import("../src/services/webhooks");
    await enqueueTicketEvent(t.prisma, t.cfg, "ticket.created", ticket, "1");
    expect(await t.prisma.webhookDelivery.count()).toBe(1);
  });
});
