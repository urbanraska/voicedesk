import { Router } from "express";
import { z } from "zod";
import { AppDeps } from "../deps";
import { notFound } from "../errors";
import { requireAuth } from "../middleware/auth";
import { parse } from "../middleware/validate";

const listQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  escalated: z.enum(["true", "false"]).optional(),
});

export function conversationRoutes({ cfg, prisma }: AppDeps) {
  const r = Router();
  r.use("/conversations", requireAuth(cfg));

  r.get("/conversations", async (req, res) => {
    const q = parse(listQuery, req.query);
    const where = q.escalated === undefined ? {} : { turns: q.escalated === "true" ? { some: { escalated: true } } : { none: { escalated: true } } };
    const [total, rows] = await Promise.all([
      prisma.conversation.count({ where }),
      prisma.conversation.findMany({
        where,
        orderBy: { startedAt: "desc" },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
        include: { _count: { select: { turns: true, tickets: true } }, turns: { orderBy: { idx: "desc" }, take: 1, select: { transcript: true, escalated: true, intent: true } } },
      }),
    ]);
    res.json({
      page: q.page,
      pageSize: q.pageSize,
      total,
      items: rows.map((c) => ({ id: c.id, channel: c.channel, language: c.language, startedAt: c.startedAt, turns: c._count.turns, tickets: c._count.tickets, last: c.turns[0] ?? null })),
    });
  });

  r.get("/conversations/:id", async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) throw notFound("Conversation not found");
    const c = await prisma.conversation.findUnique({ where: { id: id.data }, include: { turns: { orderBy: { idx: "asc" } }, tickets: true } });
    if (!c) throw notFound("Conversation not found");
    res.json(c);
  });
  return r;
}
