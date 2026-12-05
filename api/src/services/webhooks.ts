import crypto from "node:crypto";
import { Prisma } from "../generated/prisma/client";
import type { PrismaClient } from "../db";
import { Config } from "../config";
import { logger } from "../logger";

export const SIGNATURE_HEADER = "x-voicedesk-signature";
export const EVENT_ID_HEADER = "x-voicedesk-event-id";

/** Signature format: `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">` (the timestamp defeats replays). */
export function sign(secret: string, body: string, t = Math.floor(Date.now() / 1000)): string {
  const mac = crypto.createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
  return `t=${t},v1=${mac}`;
}

export type VerifyResult = { ok: true } | { ok: false; reason: "missing" | "malformed" | "stale" | "mismatch" };

export function verify(secret: string, rawBody: Buffer | string, header: string | undefined, toleranceS: number, nowS = Math.floor(Date.now() / 1000)): VerifyResult {
  if (!header) return { ok: false, reason: "missing" };
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=") as [string, string]));
  const t = Number(parts.t);
  if (!Number.isFinite(t) || !parts.v1) return { ok: false, reason: "malformed" };
  if (Math.abs(nowS - t) > toleranceS) return { ok: false, reason: "stale" };
  const expected = crypto.createHmac("sha256", secret).update(`${t}.${rawBody.toString()}`).digest();
  const given = Buffer.from(parts.v1, "hex");
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return { ok: false, reason: "mismatch" };
  return { ok: true };
}

/** Exponential backoff with jitter: ~5s, 10s, 20s, 40s, 80s... capped at 15 minutes. */
export function backoffMs(attempt: number, rand: () => number = Math.random): number {
  const base = Math.min(5000 * 2 ** (attempt - 1), 15 * 60 * 1000);
  return Math.round(base * (0.8 + rand() * 0.4));
}

export async function enqueueTicketEvent(
  tx: Prisma.TransactionClient | PrismaClient,
  cfg: Config,
  event: "ticket.created" | "ticket.updated",
  ticket: { id: string; status: string; priority: string; summary: string; reason: string; conversationId: string; externalId: string | null; updatedAt: Date },
  version: string,
) {
  if (!cfg.CRM_WEBHOOK_URL) return null;
  const eventId = `${event}:${ticket.id}:${version}`;
  const payload = { id: eventId, type: event, createdAt: new Date().toISOString(), data: { ticket } };
  // The unique idempotency key makes re-enqueueing the same event a no-op.
  return tx.webhookDelivery.upsert({
    where: { idempotencyKey: eventId },
    update: {},
    create: { ticketId: ticket.id, event, url: cfg.CRM_WEBHOOK_URL, payload: payload as unknown as Prisma.InputJsonValue, idempotencyKey: eventId },
  });
}

interface DueRow {
  id: string;
  url: string;
  payload: unknown;
  attempts: number;
  idempotencyKey: string;
  ticketId: string;
}

export interface WorkerDeps {
  prisma: PrismaClient;
  cfg: Config;
  fetchFn?: typeof fetch;
  now?: () => Date;
  rand?: () => number;
}

/** Claim due deliveries with FOR UPDATE SKIP LOCKED (safe with several instances), then attempt each once. */
export async function processDueDeliveries(deps: WorkerDeps, batch = 10): Promise<{ delivered: number; retried: number; failed: number }> {
  const { prisma, cfg } = deps;
  const fetchFn = deps.fetchFn ?? fetch;
  const now = deps.now?.() ?? new Date();
  const leaseUntil = new Date(now.getTime() + 60_000); // visibility timeout: a crashed worker's rows become due again

  const rows = await prisma.$queryRaw<DueRow[]>(Prisma.sql`
    UPDATE "WebhookDelivery" SET "nextAttemptAt" = ${leaseUntil}
    WHERE id IN (
      SELECT id FROM "WebhookDelivery"
      WHERE status = 'PENDING' AND "nextAttemptAt" <= ${now}
      ORDER BY "nextAttemptAt" LIMIT ${batch} FOR UPDATE SKIP LOCKED
    )
    RETURNING id, url, payload, attempts, "idempotencyKey", "ticketId"`);

  const out = { delivered: 0, retried: 0, failed: 0 };
  for (const row of rows) {
    const body = JSON.stringify(row.payload);
    let status = 0;
    let error = "";
    let externalId: string | undefined;
    try {
      const res = await fetchFn(row.url, {
        method: "POST",
        headers: { "Content-Type": "application/json", [SIGNATURE_HEADER]: sign(cfg.WEBHOOK_SECRET, body), [EVENT_ID_HEADER]: row.idempotencyKey, "Idempotency-Key": row.idempotencyKey },
        body,
        signal: AbortSignal.timeout(10_000),
      });
      status = res.status;
      if (res.ok) externalId = (await res.json().catch(() => ({})))?.externalId;
      else error = `HTTP ${res.status}`;
    } catch (e) {
      error = (e as Error).message;
    }

    const attempts = row.attempts + 1;
    if (status >= 200 && status < 300) {
      await prisma.webhookDelivery.update({ where: { id: row.id }, data: { status: "DELIVERED", attempts, deliveredAt: now, lastError: null } });
      if (externalId) await prisma.ticket.update({ where: { id: row.ticketId }, data: { externalId: String(externalId) } }).catch(() => {});
      out.delivered++;
    } else {
      const permanent = status >= 400 && status < 500 && status !== 408 && status !== 429;
      if (permanent || attempts >= cfg.WEBHOOK_MAX_ATTEMPTS) {
        await prisma.webhookDelivery.update({ where: { id: row.id }, data: { status: "FAILED", attempts, lastError: error } });
        out.failed++;
        logger.warn({ deliveryId: row.id, error }, "webhook delivery failed permanently");
      } else {
        const next = new Date(now.getTime() + backoffMs(attempts, deps.rand));
        await prisma.webhookDelivery.update({ where: { id: row.id }, data: { attempts, nextAttemptAt: next, lastError: error } });
        out.retried++;
      }
    }
  }
  return out;
}

export function startWorker(deps: WorkerDeps, intervalMs = 5000): () => void {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await processDueDeliveries(deps);
    } catch (e) {
      logger.error({ err: e }, "webhook worker tick failed");
    } finally {
      running = false;
    }
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
