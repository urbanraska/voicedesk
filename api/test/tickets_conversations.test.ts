import { persistTurn } from "../src/services/turns";
import { bearer, makeTurn, makeUser, resetDb, setup } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
let token: string;
let adminToken: string;
let agentId: string;
beforeAll(async () => (t = await setup()));
beforeEach(async () => {
  await resetDb(t.prisma);
  const agent = await makeUser(t.prisma, t.cfg, "AGENT");
  token = agent.token;
  agentId = agent.user.id;
  adminToken = (await makeUser(t.prisma, t.cfg, "ADMIN")).token;
});
afterAll(() => t.prisma.$disconnect());

const escalated = (text = "talk to a manager") => persistTurn(t.prisma, t.cfg, { turn: makeTurn({ escalate: true, escalation_reason: "human_requested", transcript: text }), channel: "WEB" });

describe("tickets", () => {
  it("requires auth", async () => expect((await t.http().get("/tickets")).status).toBe(401));

  it("lists newest first and filters by status", async () => {
    const a = await escalated("first");
    await escalated("second");
    await t.prisma.ticket.update({ where: { id: a.ticketId! }, data: { status: "RESOLVED" } });
    const all = await t.http().get("/tickets").set(bearer(token));
    expect(all.body.total).toBe(2);
    expect(all.body.items[0].summary).toBe("second");
    const open = await t.http().get("/tickets?status=OPEN").set(bearer(token));
    expect(open.body.items.map((x: any) => x.summary)).toEqual(["second"]);
    expect((await t.http().get("/tickets?status=NOPE").set(bearer(token))).status).toBe(400);
  });

  it("paginates", async () => {
    for (let i = 0; i < 3; i++) await escalated(`t${i}`);
    const res = await t.http().get("/tickets?pageSize=2&page=2").set(bearer(token));
    expect(res.body.items).toHaveLength(1);
    expect(res.body.total).toBe(3);
  });

  it("updates status/assignee and queues a ticket.updated webhook", async () => {
    const { ticketId } = await escalated();
    const res = await t.http().patch(`/tickets/${ticketId}`).set(bearer(token)).send({ status: "IN_PROGRESS", assigneeId: agentId });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "IN_PROGRESS", assigneeId: agentId });
    const events = (await t.prisma.webhookDelivery.findMany()).map((d) => d.event).sort();
    expect(events).toEqual(["ticket.created", "ticket.updated"]);
  });

  it("rejects empty patches, unknown assignees and unknown tickets", async () => {
    const { ticketId } = await escalated();
    expect((await t.http().patch(`/tickets/${ticketId}`).set(bearer(token)).send({})).status).toBe(400);
    expect((await t.http().patch(`/tickets/${ticketId}`).set(bearer(token)).send({ assigneeId: "33333333-3333-4333-8333-333333333333" })).status).toBe(400);
    expect((await t.http().patch("/tickets/33333333-3333-4333-8333-333333333333").set(bearer(token)).send({ status: "RESOLVED" })).status).toBe(404);
    expect((await t.http().patch("/tickets/not-a-uuid").set(bearer(token)).send({ status: "RESOLVED" })).status).toBe(404);
  });
});

describe("conversations", () => {
  it("lists with turn and ticket counts and the latest utterance", async () => {
    const first = await persistTurn(t.prisma, t.cfg, { turn: makeTurn({ transcript: "hello" }), channel: "WEB" });
    await persistTurn(t.prisma, t.cfg, { turn: makeTurn({ transcript: "agent please", escalate: true, escalation_reason: "human_requested" }), channel: "WEB", conversationId: first.conversationId });
    const res = await t.http().get("/conversations").set(bearer(token));
    expect(res.body.total).toBe(1);
    expect(res.body.items[0]).toMatchObject({ turns: 2, tickets: 1, last: { transcript: "agent please", escalated: true } });
  });

  it("filters by escalation", async () => {
    await persistTurn(t.prisma, t.cfg, { turn: makeTurn(), channel: "WEB" });
    await escalated();
    expect((await t.http().get("/conversations?escalated=true").set(bearer(token))).body.total).toBe(1);
    expect((await t.http().get("/conversations?escalated=false").set(bearer(token))).body.total).toBe(1);
  });

  it("returns the full detail in turn order and 404s on unknown ids", async () => {
    const a = await persistTurn(t.prisma, t.cfg, { turn: makeTurn({ transcript: "one" }), channel: "WEB" });
    await persistTurn(t.prisma, t.cfg, { turn: makeTurn({ transcript: "two" }), channel: "WEB", conversationId: a.conversationId });
    const res = await t.http().get(`/conversations/${a.conversationId}`).set(bearer(token));
    expect(res.body.turns.map((x: any) => x.transcript)).toEqual(["one", "two"]);
    expect((await t.http().get("/conversations/44444444-4444-4444-8444-444444444444").set(bearer(token))).status).toBe(404);
    expect((await t.http().get("/conversations/nope").set(bearer(token))).status).toBe(404);
  });
});

describe("analytics", () => {
  it("aggregates turns, escalation rate, percentiles and cost, then serves from cache", async () => {
    for (const ms of [100, 200, 300, 400]) await persistTurn(t.prisma, t.cfg, { turn: makeTurn({ stage_latency_ms: { retrieve: 5, answer: ms - 5, total: ms } }), channel: "WEB" });
    await persistTurn(t.prisma, t.cfg, { turn: makeTurn({ escalate: true, escalation_reason: "low_confidence", stage_latency_ms: { total: 500 } }), channel: "WEB" });
    const res = await t.http().get("/analytics/summary?days=7").set(bearer(token));
    expect(res.status).toBe(200);
    expect(res.headers["x-cache"]).toBe("MISS");
    expect(res.body.totals).toMatchObject({ turns: 5, escalated: 1, escalation_rate: 0.2 });
    expect(res.body.totals.p50_ms).toBe(300);
    expect(res.body.totals.cost_usd).toBeCloseTo(0.0015, 6);
    expect(res.body.escalation_reasons).toEqual([{ reason: "low_confidence", n: 1 }]);
    expect(res.body.tickets).toEqual({ OPEN: 1 });
    expect(res.body.daily).toHaveLength(1);
    const again = await t.http().get("/analytics/summary?days=7").set(bearer(token));
    expect(again.headers["x-cache"]).toBe("HIT");
  });

  it("stores eval runs for admins only and shows them in the summary", async () => {
    const run = { mode: "mock", prompt_version: "v1.2", cases: 40, answer_accuracy: 0.74, escalation_precision: 0.89, escalation_recall: 0.73, refusal_accuracy: 1, overall_accuracy: 0.775, latency_p50_ms: 6, latency_p95_ms: 8, avg_cost_usd: 0.0002, avg_tokens: 290 };
    expect((await t.http().post("/analytics/eval-runs").set(bearer(token)).send(run)).status).toBe(403);
    expect((await t.http().post("/analytics/eval-runs").set(bearer(adminToken)).send({ ...run, cases: "x" })).status).toBe(400);
    expect((await t.http().post("/analytics/eval-runs").set(bearer(adminToken)).send(run)).status).toBe(201);
    const s = await t.http().get("/analytics/summary?days=30").set(bearer(token));
    expect(s.body.eval_runs[0].metrics.overall_accuracy).toBe(0.775);
  });

  it("validates the days parameter", async () => expect((await t.http().get("/analytics/summary?days=999").set(bearer(token))).status).toBe(400));
});
