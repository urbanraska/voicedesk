import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../src/app";
import { Config, loadConfig } from "../src/config";
import { createPrisma } from "../src/db";
import { signToken } from "../src/middleware/auth";
import { MemoryStore, Store } from "../src/store";
import { VoiceClient, VoiceTurn } from "../src/services/voiceClient";

export function makeTurn(over: Partial<VoiceTurn> = {}): VoiceTurn {
  return {
    transcript: "How much is the Plus plan?",
    language: "en",
    answer: "The Plus plan costs 799 rupees per month.",
    intent: "faq",
    confidence: 0.9,
    escalate: false,
    escalation_reason: null,
    refused: false,
    cached: false,
    sources: [{ chunk_id: "kb.md::1", source: "kb.md", score: 0.7 }],
    prompt_version: "v1.3",
    stage_latency_ms: { retrieve: 5, answer: 300, total: 320 },
    usage: { prompt_tokens: 500, completion_tokens: 40, stt_seconds: 0, tts_chars: 0 },
    cost_usd: { stt: 0, llm: 0.0003, tts: 0, total: 0.0003 },
    audio_b64: null,
    audio_mime: null,
    ...over,
  };
}

export class FakeVoice implements VoiceClient {
  next: VoiceTurn | Error = makeTurn();
  calls: { kind: string; args: unknown[] }[] = [];
  private take() {
    if (this.next instanceof Error) throw this.next;
    return this.next;
  }
  async turnAudio(...args: [Buffer, string, string, boolean]) {
    this.calls.push({ kind: "audio", args });
    return this.take();
  }
  async turnText(...args: [string, string, boolean]) {
    this.calls.push({ kind: "text", args });
    return this.take();
  }
  async ingest(file: Buffer, filename: string) {
    this.calls.push({ kind: "ingest", args: [filename] });
    return { source: filename, chunks: 3 };
  }
  async deleteSource(name: string) {
    this.calls.push({ kind: "delete", args: [name] });
  }
}

export async function setup(envOver: Record<string, string> = {}, store: Store = new MemoryStore()) {
  const cfg: Config = loadConfig({ ...process.env, CRM_WEBHOOK_URL: "http://crm.test/mock-crm/tickets", RATE_LIMIT_AUTH: "1000", ...envOver } as NodeJS.ProcessEnv);
  const prisma = createPrisma(cfg.DATABASE_URL);
  const voice = new FakeVoice();
  const deps = { cfg, prisma, store, voice };
  const app = createApp(deps);
  return { app, cfg, prisma, store, voice, deps, http: () => request(app) };
}

export async function resetDb(prisma: ReturnType<typeof createPrisma>) {
  await prisma.$executeRawUnsafe(
    'TRUNCATE "WebhookDelivery","Ticket","Turn","Conversation","InboundWebhookEvent","KnowledgeDocument","EvalRun","User" RESTART IDENTITY CASCADE',
  );
}

export async function makeUser(prisma: ReturnType<typeof createPrisma>, cfg: Config, role: "ADMIN" | "AGENT" = "AGENT", email = `${role.toLowerCase()}@test.dev`, password = "correct-horse-battery") {
  const user = await prisma.user.create({ data: { email, name: role, role, passwordHash: await bcrypt.hash(password, 4) } });
  return { user, password, token: signToken({ id: user.id, email: user.email, role: user.role }, cfg) };
}

export const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
