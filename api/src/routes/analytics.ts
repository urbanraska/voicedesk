import { Router } from "express";
import { z } from "zod";
import { Prisma } from "../generated/prisma/client";
import { AppDeps } from "../deps";
import { requireAuth, requireRole } from "../middleware/auth";
import { parse } from "../middleware/validate";

const querySchema = z.object({ days: z.coerce.number().int().min(1).max(90).default(7) });
const evalSchema = z.object({
  mode: z.string().max(20),
  prompt_version: z.string().max(40),
  cases: z.number().int(),
  answer_accuracy: z.number(),
  escalation_precision: z.number(),
  escalation_recall: z.number(),
  refusal_accuracy: z.number(),
  overall_accuracy: z.number(),
  latency_p50_ms: z.number(),
  latency_p95_ms: z.number(),
  avg_cost_usd: z.number(),
  avg_tokens: z.number(),
  embedding: z.string().optional(),
});
const SUMMARY_TTL_MS = 30_000;

export function analyticsRoutes({ cfg, prisma, store }: AppDeps) {
  const r = Router();
  r.use("/analytics", requireAuth(cfg));

  r.get("/analytics/summary", async (req, res) => {
    const { days } = parse(querySchema, req.query);
    const cacheKey = `analytics:summary:${days}`;
    const hit = await store.get(cacheKey).catch(() => null);
    if (hit) {
      res.setHeader("X-Cache", "HIT");
      return res.json(JSON.parse(hit));
    }
    const since = new Date(Date.now() - days * 86_400_000);

    const [totals] = await prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT count(*)::int AS turns,
             count(*) FILTER (WHERE escalated)::int AS escalated,
             count(*) FILTER (WHERE refused)::int AS refused,
             count(*) FILTER (WHERE cached)::int AS cached,
             coalesce(sum("costUsd"), 0)::float AS cost_usd,
             coalesce(sum("promptTokens" + "completionTokens"), 0)::int AS tokens,
             coalesce(percentile_cont(0.5) WITHIN GROUP (ORDER BY "totalLatencyMs"), 0)::float AS p50_ms,
             coalesce(percentile_cont(0.95) WITHIN GROUP (ORDER BY "totalLatencyMs"), 0)::float AS p95_ms
      FROM "Turn" WHERE "createdAt" >= ${since}`);

    const daily = await prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT to_char(date_trunc('day', "createdAt"), 'YYYY-MM-DD') AS day, count(*)::int AS turns,
             count(*) FILTER (WHERE escalated)::int AS escalated, coalesce(sum("costUsd"), 0)::float AS cost_usd,
             coalesce(percentile_cont(0.95) WITHIN GROUP (ORDER BY "totalLatencyMs"), 0)::float AS p95_ms
      FROM "Turn" WHERE "createdAt" >= ${since} GROUP BY 1 ORDER BY 1`);

    const [stages] = await prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT coalesce(avg(("stageLatencyMs"->>'stt')::float), 0)::float AS stt,
             coalesce(avg(("stageLatencyMs"->>'retrieve')::float), 0)::float AS retrieve,
             coalesce(avg(("stageLatencyMs"->>'answer')::float), 0)::float AS answer,
             coalesce(avg(("stageLatencyMs"->>'tts')::float), 0)::float AS tts
      FROM "Turn" WHERE "createdAt" >= ${since}`);

    const reasons = await prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT "escalationReason" AS reason, count(*)::int AS n FROM "Turn"
      WHERE "createdAt" >= ${since} AND escalated AND "escalationReason" IS NOT NULL GROUP BY 1 ORDER BY n DESC`);

    const tickets = await prisma.ticket.groupBy({ by: ["status"], _count: { _all: true } });
    const evals = await prisma.evalRun.findMany({ orderBy: { createdAt: "desc" }, take: 10 });

    const body = {
      days,
      totals: { ...totals, escalation_rate: totals.turns ? totals.escalated / totals.turns : 0, cache_hit_rate: totals.turns ? totals.cached / totals.turns : 0, avg_cost_usd: totals.turns ? totals.cost_usd / totals.turns : 0 },
      daily,
      stage_avg_ms: stages,
      escalation_reasons: reasons,
      tickets: Object.fromEntries(tickets.map((t) => [t.status, t._count._all])),
      eval_runs: evals,
    };
    await store.set(cacheKey, JSON.stringify(body), SUMMARY_TTL_MS).catch(() => {});
    res.setHeader("X-Cache", "MISS");
    res.json(body);
  });

  r.post("/analytics/eval-runs", requireRole("ADMIN"), async (req, res) => {
    const m = parse(evalSchema, req.body);
    const run = await prisma.evalRun.create({ data: { mode: m.mode, promptVersion: m.prompt_version, metrics: m as unknown as Prisma.InputJsonValue } });
    await store.del("analytics:summary:7").catch(() => {});
    res.status(201).json(run);
  });
  return r;
}
