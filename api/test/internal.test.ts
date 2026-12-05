import request from "supertest";
import { createApp } from "../src/app";
import { persistTurn } from "../src/services/turns";
import { makeTurn, resetDb, setup } from "./helpers";

const TOKEN = "tick-token-for-tests-1234";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("POST /internal/worker-tick", () => {
  let t: Awaited<ReturnType<typeof setup>>;
  beforeAll(async () => (t = await setup({ WORKER_TICK_TOKEN: TOKEN })));
  beforeEach(() => resetDb(t.prisma));
  afterAll(() => t.prisma.$disconnect());

  const escalate = () => persistTurn(t.prisma, t.cfg, { turn: makeTurn({ escalate: true, escalation_reason: "human_requested" }), channel: "WEB" });

  it("is unavailable until a token is configured", async () => {
    const bare = await setup();
    expect((await bare.http().post("/internal/worker-tick").set("x-worker-token", "x")).status).toBe(503);
    await bare.prisma.$disconnect();
  });

  it("rejects missing and wrong tokens", async () => {
    expect((await t.http().post("/internal/worker-tick")).status).toBe(401);
    expect((await t.http().post("/internal/worker-tick").set("x-worker-token", "nope")).status).toBe(401);
  });

  it("delivers due webhooks, records the CRM id, and is a no-op the second time", async () => {
    const { ticketId } = await escalate();
    const fetchFn = (async () => new Response(JSON.stringify({ externalId: "CRM-00042" }), { status: 200 })) as unknown as typeof fetch;
    const app = createApp({ ...t.deps, fetchFn });
    await sleep(60);
    const first = await request(app).post("/internal/worker-tick").set("x-worker-token", TOKEN);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ delivered: 1, failed: 0 });
    expect((await t.prisma.ticket.findUniqueOrThrow({ where: { id: ticketId! } })).externalId).toBe("CRM-00042");
    const second = await request(app).post("/internal/worker-tick").set("x-worker-token", TOKEN);
    expect(second.body).toMatchObject({ delivered: 0, retried: 0, failed: 0 });
  });

  it("reschedules a delivery when the CRM is down, without failing the tick", async () => {
    await escalate();
    const fetchFn = (async () => new Response("bad gateway", { status: 502 })) as unknown as typeof fetch;
    await sleep(60);
    const res = await request(createApp({ ...t.deps, fetchFn })).post("/internal/worker-tick").set("x-worker-token", TOKEN);
    expect(res.status).toBe(200);
    expect(res.body.retried).toBe(1);
    expect(await t.prisma.webhookDelivery.count({ where: { status: "PENDING" } })).toBe(1);
  });
});
