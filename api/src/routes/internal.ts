import { timingSafeEqual } from "node:crypto";
import { Router } from "express";
import { AppDeps } from "../deps";
import { HttpError } from "../errors";
import { processDueDeliveries } from "../services/webhooks";

const MAX_ROUNDS = 5; // at most 5 batches per tick, so one request cannot run for minutes

function sameToken(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Cloud Run scales to zero and throttles CPU between requests, so the in-process retry worker cannot be trusted there.
 * Cloud Scheduler calls this endpoint every minute instead; each call drains the due webhook deliveries.
 */
export function internalRoutes({ cfg, prisma, fetchFn }: AppDeps) {
  const r = Router();
  r.post("/internal/worker-tick", async (req, res) => {
    if (!cfg.WORKER_TICK_TOKEN) throw new HttpError(503, "WORKER_TICK_TOKEN is not configured");
    if (!sameToken(String(req.header("x-worker-token") ?? ""), cfg.WORKER_TICK_TOKEN)) throw new HttpError(401, "Invalid worker token");
    if (!cfg.CRM_WEBHOOK_URL) return res.json({ rounds: 0, delivered: 0, retried: 0, failed: 0, note: "CRM_WEBHOOK_URL not set" });
    const total = { rounds: 0, delivered: 0, retried: 0, failed: 0 };
    for (let i = 0; i < MAX_ROUNDS; i++) {
      const out = await processDueDeliveries({ prisma, cfg, fetchFn });
      total.rounds++;
      total.delivered += out.delivered;
      total.retried += out.retried;
      total.failed += out.failed;
      if (out.delivered + out.retried + out.failed === 0) break;
    }
    res.json(total);
  });
  return r;
}
