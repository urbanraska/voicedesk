import { Prisma } from "../generated/prisma/client";
import type { PrismaClient } from "../db";
import { Config } from "../config";
import { notFound } from "../errors";
import { VoiceTurn } from "./voiceClient";
import { enqueueTicketEvent } from "./webhooks";

export interface PersistInput {
  turn: VoiceTurn;
  userId?: string;
  conversationId?: string;
  channel: "WEB" | "PHONE";
  callSid?: string;
}

const HIGH_PRIORITY_REASONS = new Set(["human_requested", "complaint", "needs_human"]);

/** Persists one voice turn (creating the conversation if needed) and opens a ticket + CRM webhook when it escalated. */
export async function persistTurn(prisma: PrismaClient, cfg: Config, input: PersistInput) {
  const { turn } = input;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await prisma.$transaction(async (tx) => {
        let conv = input.conversationId
          ? await tx.conversation.findUnique({ where: { id: input.conversationId } })
          : input.callSid
            ? await tx.conversation.findUnique({ where: { callSid: input.callSid } })
            : null;
        if (input.conversationId && !conv) throw notFound("Conversation not found");
        if (!conv) {
          conv = await tx.conversation.create({ data: { channel: input.channel, language: turn.language, callSid: input.callSid, userId: input.userId } });
        }
        const last = await tx.turn.aggregate({ where: { conversationId: conv.id }, _max: { idx: true } });
        const saved = await tx.turn.create({
          data: {
            conversationId: conv.id,
            idx: (last._max.idx ?? 0) + 1,
            transcript: turn.transcript,
            answer: turn.answer,
            intent: turn.intent,
            confidence: turn.confidence,
            escalated: turn.escalate,
            escalationReason: turn.escalation_reason,
            refused: turn.refused,
            cached: turn.cached,
            language: turn.language,
            promptVersion: turn.prompt_version,
            stageLatencyMs: turn.stage_latency_ms as Prisma.InputJsonValue,
            totalLatencyMs: turn.stage_latency_ms.total ?? 0,
            promptTokens: turn.usage.prompt_tokens,
            completionTokens: turn.usage.completion_tokens,
            sttSeconds: turn.usage.stt_seconds,
            costUsd: turn.cost_usd.total,
            sources: turn.sources as unknown as Prisma.InputJsonValue,
          },
        });
        let ticket = null;
        if (turn.escalate) {
          ticket = await tx.ticket.create({
            data: {
              conversationId: conv.id,
              turnId: saved.id,
              summary: turn.transcript.slice(0, 200) || "(no transcript)",
              reason: turn.escalation_reason ?? "escalated",
              priority: HIGH_PRIORITY_REASONS.has(turn.escalation_reason ?? "") ? "high" : "normal",
            },
          });
          await enqueueTicketEvent(tx, cfg, "ticket.created", ticket, "1");
        }
        return { conversationId: conv.id, turnId: saved.id, ticketId: ticket?.id ?? null };
      });
    } catch (e) {
      // Two concurrent turns on one conversation can collide on (conversationId, idx); retry picks the next index.
      if ((e as { code?: string }).code === "P2002" && attempt < 2) continue;
      throw e;
    }
  }
  throw new Error("unreachable");
}
