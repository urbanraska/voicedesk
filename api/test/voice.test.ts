import { HttpError } from "../src/errors";
import { MemoryStore } from "../src/store";
import { bearer, makeTurn, makeUser, resetDb, setup } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
let token: string;
beforeAll(async () => (t = await setup()));
beforeEach(async () => {
  await resetDb(t.prisma);
  token = (await makeUser(t.prisma, t.cfg, "AGENT")).token;
  t.voice.next = makeTurn();
  t.voice.calls = [];
});
afterAll(() => t.prisma.$disconnect());

describe("POST /voice/turn-text", () => {
  it("requires authentication", async () => {
    expect((await t.http().post("/voice/turn-text").send({ text: "hi" })).status).toBe(401);
  });

  it("persists the conversation and turn and returns ids with the result", async () => {
    const res = await t.http().post("/voice/turn-text").set(bearer(token)).send({ text: "How much is the Plus plan?" });
    expect(res.status).toBe(200);
    expect(res.body.answer).toContain("799");
    expect(res.body.ticketId).toBeNull();
    const turn = await t.prisma.turn.findUniqueOrThrow({ where: { id: res.body.turnId } });
    expect(turn).toMatchObject({ idx: 1, intent: "faq", escalated: false, totalLatencyMs: 320 });
    expect(await t.prisma.conversation.count()).toBe(1);
  });

  it("numbers follow-up turns within the same conversation", async () => {
    const first = await t.http().post("/voice/turn-text").set(bearer(token)).send({ text: "one" });
    const second = await t.http().post("/voice/turn-text").set(bearer(token)).send({ text: "two", conversationId: first.body.conversationId });
    expect(second.body.conversationId).toBe(first.body.conversationId);
    const idx = (await t.prisma.turn.findMany({ orderBy: { idx: "asc" } })).map((x) => x.idx);
    expect(idx).toEqual([1, 2]);
  });

  it("opens a ticket and queues a CRM webhook when the turn escalates", async () => {
    t.voice.next = makeTurn({ escalate: true, escalation_reason: "human_requested", transcript: "Let me talk to a manager" });
    const res = await t.http().post("/voice/turn-text").set(bearer(token)).send({ text: "Let me talk to a manager" });
    expect(res.body.ticketId).toBeTruthy();
    const ticket = await t.prisma.ticket.findUniqueOrThrow({ where: { id: res.body.ticketId } });
    expect(ticket).toMatchObject({ status: "OPEN", priority: "high", reason: "human_requested" });
    const deliveries = await t.prisma.webhookDelivery.findMany();
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({ event: "ticket.created", status: "PENDING", idempotencyKey: `ticket.created:${ticket.id}:1` });
  });

  it("returns 404 for an unknown conversation id", async () => {
    const res = await t.http().post("/voice/turn-text").set(bearer(token)).send({ text: "hi", conversationId: "11111111-1111-4111-8111-111111111111" });
    expect(res.status).toBe(404);
  });

  it("validates the body", async () => {
    expect((await t.http().post("/voice/turn-text").set(bearer(token)).send({ text: "" })).status).toBe(400);
    expect((await t.http().post("/voice/turn-text").set(bearer(token)).send({ text: "hi", language: "fr" })).status).toBe(400);
  });

  it("maps an unreachable voice service to 502 and saves nothing", async () => {
    t.voice.next = new HttpError(502, "Voice service unreachable");
    const res = await t.http().post("/voice/turn-text").set(bearer(token)).send({ text: "hi" });
    expect(res.status).toBe(502);
    expect(await t.prisma.turn.count()).toBe(0);
  });
});

describe("POST /voice/turn (audio)", () => {
  it("forwards the recording and persists the result", async () => {
    const res = await t.http().post("/voice/turn").set(bearer(token)).attach("audio", Buffer.from("fake-bytes"), { filename: "clip.webm", contentType: "audio/webm" }).field("withAudio", "false");
    expect(res.status).toBe(200);
    expect(t.voice.calls[0].kind).toBe("audio");
    expect(t.voice.calls[0].args[1]).toBe("clip.webm");
    expect(t.voice.calls[0].args[3]).toBe(false);
    expect(res.body.turnId).toBeTruthy();
  });

  it("rejects a request without the audio field", async () => {
    expect((await t.http().post("/voice/turn").set(bearer(token)).field("withAudio", "true")).status).toBe(400);
  });
});

describe("voice rate limiting", () => {
  it("returns 429 once the per-user limit is exceeded", async () => {
    const limited = await setup({ RATE_LIMIT_VOICE: "2" }, new MemoryStore());
    const u = await makeUser(limited.prisma, limited.cfg, "AGENT", "limited@test.dev");
    for (let i = 0; i < 2; i++) expect((await limited.http().post("/voice/turn-text").set(bearer(u.token)).send({ text: "hi" })).status).toBe(200);
    const res = await limited.http().post("/voice/turn-text").set(bearer(u.token)).send({ text: "hi" });
    expect(res.status).toBe(429);
    await limited.prisma.$executeRawUnsafe('TRUNCATE "Turn","Conversation","User" CASCADE');
    await limited.prisma.$disconnect();
  });
});
