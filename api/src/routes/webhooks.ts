import { Router } from "express";
import { z } from "zod";
import { AppDeps } from "../deps";
import { HttpError, unauthorized } from "../errors";
import { parse } from "../middleware/validate";
import { logger } from "../logger";
import { EVENT_ID_HEADER, SIGNATURE_HEADER, verify } from "../services/webhooks";

const eventSchema = z.object({
  id: z.string().min(1).max(200),
  type: z.literal("ticket.updated"),
  data: z.object({
    ticketId: z.string().uuid().optional(),
    externalId: z.string().min(1).optional(),
    status: z.enum(["OPEN", "IN_PROGRESS", "RESOLVED"]),
  }).refine((d) => d.ticketId || d.externalId, "ticketId or externalId is required"),
});

/** Inbound CRM -> VoiceDesk events. Verifies an HMAC over the raw body, rejects stale timestamps (replay) and dedupes by event id. */
export function webhookRoutes({ cfg, prisma }: AppDeps) {
  const r = Router();

  r.post("/webhooks/crm", async (req, res) => {
    const v = verify(cfg.WEBHOOK_SECRET, req.rawBody ?? Buffer.from(""), req.header(SIGNATURE_HEADER), cfg.WEBHOOK_TOLERANCE_S);
    if (!v.ok) {
      logger.warn({ reason: v.reason }, "inbound webhook rejected");
      throw unauthorized(`Invalid webhook signature (${v.reason})`);
    }
    const event = parse(eventSchema, req.body);
    const headerId = req.header(EVENT_ID_HEADER);
    if (headerId && headerId !== event.id) throw new HttpError(400, "Event id header does not match body");

    try {
      await prisma.inboundWebhookEvent.create({ data: { id: event.id, source: "crm" } });
    } catch (e) {
      if ((e as { code?: string }).code === "P2002") return res.status(200).json({ ok: true, duplicate: true });
      throw e;
    }
    const where = event.data.ticketId ? { id: event.data.ticketId } : { externalId: event.data.externalId };
    const { count } = await prisma.ticket.updateMany({ where, data: { status: event.data.status } });
    if (count === 0) {
      // Unknown ticket: acknowledge so the sender stops retrying, but release the dedupe row so a corrected event can follow.
      await prisma.inboundWebhookEvent.delete({ where: { id: event.id } }).catch(() => {});
      return res.status(202).json({ ok: false, reason: "ticket_not_found" });
    }
    res.json({ ok: true, updated: count });
  });
  return r;
}
