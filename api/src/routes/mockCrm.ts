import crypto from "node:crypto";
import { Router } from "express";
import { AppDeps } from "../deps";
import { unauthorized } from "../errors";
import { requireAuth, requireRole } from "../middleware/auth";
import { SIGNATURE_HEADER, verify } from "../services/webhooks";

/** A stand-in CRM so the outbound webhook flow can be demonstrated end to end without a third-party account. */
export function mockCrmRoutes({ cfg }: AppDeps) {
  const received: { externalId: string; eventId: string; receivedAt: string; payload: unknown }[] = [];
  const r = Router();

  r.post("/mock-crm/tickets", (req, res) => {
    const v = verify(cfg.WEBHOOK_SECRET, req.rawBody ?? Buffer.from(""), req.header(SIGNATURE_HEADER), cfg.WEBHOOK_TOLERANCE_S);
    if (!v.ok) throw unauthorized(`Invalid signature (${v.reason})`);
    const eventId = String(req.body?.id ?? "");
    const existing = received.find((e) => e.eventId === eventId);
    if (existing) return res.status(200).json({ externalId: existing.externalId, duplicate: true });
    const externalId = `CRM-${crypto.randomInt(10000, 99999)}`;
    received.unshift({ externalId, eventId, receivedAt: new Date().toISOString(), payload: req.body });
    if (received.length > 50) received.pop();
    res.status(201).json({ externalId });
  });

  r.get("/mock-crm/tickets", requireAuth(cfg), requireRole("ADMIN"), (_req, res) => res.json({ items: received }));
  return r;
}
