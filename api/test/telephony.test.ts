import twilio from "twilio";
import { makeTurn, resetDb, setup } from "./helpers";

const PUBLIC = "https://api.example.com";
const form = (o: Record<string, string>) => new URLSearchParams(o).toString();
const post = (t: Awaited<ReturnType<typeof setup>>, path: string, body: Record<string, string> = {}) =>
  t.http().post(path).type("form").send(form(body));

describe("telephony (signature validation off)", () => {
  let t: Awaited<ReturnType<typeof setup>>;
  beforeAll(async () => (t = await setup({ TWILIO_VALIDATE_SIGNATURE: "false", PUBLIC_API_URL: PUBLIC, HUMAN_AGENT_NUMBER: "+919999999999" })));
  beforeEach(async () => {
    await resetDb(t.prisma);
    t.voice.next = makeTurn();
    t.voice.calls = [];
  });
  afterAll(() => t.prisma.$disconnect());

  it("greets with a DTMF + speech IVR menu", async () => {
    const res = await post(t, "/telephony/voice", { CallSid: "CA1" });
    expect(res.status).toBe(200);
    expect(res.type).toBe("text/xml");
    expect(res.text).toContain("<Gather");
    expect(res.text).toContain('input="dtmf speech"');
    expect(res.text).toContain("Welcome to Brightline Fiber");
    expect(res.text).toContain(`${PUBLIC}/telephony/menu?lang=en`);
  });

  it.each([
    [{ Digits: "1" }, "/telephony/agent?lang=en"],
    [{ SpeechResult: "support please" }, "/telephony/agent?lang=en"],
    [{ Digits: "3" }, "/telephony/agent?lang=hi"],
  ])("routes menu input %j to the AI agent", async (input, target) => {
    const res = await post(t, "/telephony/menu", input);
    expect(res.text).toContain("<Redirect");
    expect(res.text).toContain(target);
  });

  it("transfers to a human when the caller presses 2", async () => {
    const res = await post(t, "/telephony/menu", { Digits: "2" });
    expect(res.text).toContain("<Dial>+919999999999</Dial>");
  });

  it("repeats the menu on unrecognised input", async () => {
    const res = await post(t, "/telephony/menu", { Digits: "9" });
    expect(res.text).toContain("didn't get that");
    expect(res.text).toContain(`${PUBLIC}/telephony/voice`);
  });

  it("prompts for speech when none was captured", async () => {
    const res = await post(t, "/telephony/agent?lang=en", { CallSid: "CA2" });
    expect(res.text).toContain('input="speech"');
    expect(res.text).toContain("how can I help");
  });

  it("answers a spoken question, logs a PHONE conversation and keeps listening", async () => {
    const res = await post(t, "/telephony/agent?lang=en", { CallSid: "CA3", SpeechResult: "How much is the Plus plan?" });
    expect(res.text).toContain("799 rupees");
    expect(res.text).toContain("<Gather");
    expect(t.voice.calls[0]).toMatchObject({ kind: "text", args: ["How much is the Plus plan?", "en", false] });
    const conv = await t.prisma.conversation.findUniqueOrThrow({ where: { callSid: "CA3" } });
    expect(conv.channel).toBe("PHONE");
    await post(t, "/telephony/agent?lang=en", { CallSid: "CA3", SpeechResult: "And Basic?" });
    expect(await t.prisma.turn.count({ where: { conversationId: conv.id } })).toBe(2);
  });

  it("uses Hindi voice and recognition settings for lang=hi", async () => {
    const res = await post(t, "/telephony/agent?lang=hi", { CallSid: "CA4", SpeechResult: "बिल कब देना है" });
    expect(res.text).toContain('language="hi-IN"');
    expect(t.voice.calls[0].args[1]).toBe("hi");
  });

  it("opens a ticket and dials the human queue when the agent escalates", async () => {
    t.voice.next = makeTurn({ escalate: true, escalation_reason: "needs_human", answer: "I'm connecting you to a human agent." });
    const res = await post(t, "/telephony/agent?lang=en", { CallSid: "CA5", SpeechResult: "my line is dead" });
    expect(res.text).toContain("<Dial>+919999999999</Dial>");
    expect(await t.prisma.ticket.count()).toBe(1);
  });

  it("hands off instead of going silent when the voice service is down", async () => {
    t.voice.next = new Error("down");
    const res = await post(t, "/telephony/agent?lang=en", { CallSid: "CA6", SpeechResult: "hello" });
    expect(res.status).toBe(200);
    expect(res.text).toContain("<Dial>");
  });

  it("ends the call after the maximum number of turns", async () => {
    for (let i = 0; i < 7; i++) await post(t, "/telephony/agent?lang=en", { CallSid: "CA7", SpeechResult: `q${i}` });
    const last = await post(t, "/telephony/agent?lang=en", { CallSid: "CA7", SpeechResult: "q8" });
    expect(last.text).toContain("<Hangup");
    expect(last.text).toContain("Goodbye");
  });

  it("hangs up politely when no human number is configured", async () => {
    const bare = await setup({ TWILIO_VALIDATE_SIGNATURE: "false" });
    const res = await post(bare, "/telephony/menu", { Digits: "2" });
    expect(res.text).toContain("<Hangup");
    expect(res.text).not.toContain("<Dial>");
    await bare.prisma.$disconnect();
  });
});

describe("telephony (signature validation on)", () => {
  let t: Awaited<ReturnType<typeof setup>>;
  const TOKEN = "twilio-auth-token-for-tests";
  beforeAll(async () => (t = await setup({ TWILIO_VALIDATE_SIGNATURE: "true", TWILIO_AUTH_TOKEN: TOKEN, PUBLIC_API_URL: PUBLIC })));
  afterAll(() => t.prisma.$disconnect());

  it("rejects requests without a valid Twilio signature", async () => {
    expect((await post(t, "/telephony/voice", { CallSid: "CA1" })).status).toBe(403);
    expect((await t.http().post("/telephony/voice").set("X-Twilio-Signature", "bogus").type("form").send(form({ CallSid: "CA1" }))).status).toBe(403);
  });

  it("accepts a correctly signed request", async () => {
    const params = { CallSid: "CA1" };
    const sig = twilio.getExpectedTwilioSignature(TOKEN, `${PUBLIC}/telephony/voice`, params);
    const res = await t.http().post("/telephony/voice").set("X-Twilio-Signature", sig).type("form").send(form(params));
    expect(res.status).toBe(200);
  });
});

describe("telephony token", () => {
  it("is unavailable until Twilio credentials are configured, then returns a JWT", async () => {
    const off = await setup();
    const u = (await import("./helpers")).makeUser;
    await resetDb(off.prisma);
    const { token } = await u(off.prisma, off.cfg, "AGENT");
    expect((await off.http().get("/telephony/token").set({ Authorization: `Bearer ${token}` })).status).toBe(503);
    expect((await off.http().get("/telephony/token")).status).toBe(401);
    await off.prisma.$disconnect();

    const on = await setup({ TWILIO_ACCOUNT_SID: "AC" + "1".repeat(32), TWILIO_API_KEY: "SK" + "2".repeat(32), TWILIO_API_SECRET: "secret", TWILIO_TWIML_APP_SID: "AP" + "3".repeat(32) });
    const u2 = await u(on.prisma, on.cfg, "AGENT", "other@test.dev");
    const res = await on.http().get("/telephony/token").set({ Authorization: `Bearer ${u2.token}` });
    expect(res.status).toBe(200);
    expect(res.body.token.split(".")).toHaveLength(3);
    await on.prisma.$disconnect();
  });
});
