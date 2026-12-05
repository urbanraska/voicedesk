import { Router } from "express";
import { z } from "zod";
import { AppDeps } from "../deps";
import { badRequest, notFound } from "../errors";
import { requireAuth } from "../middleware/auth";
import { parse } from "../middleware/validate";
import { enqueueTicketEvent } from "../services/webhooks";

const listQuery = z.object({
  status: z.enum(["OPEN", "IN_PROGRESS", "RESOLVED"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
const patchSchema = z
  .object({ status: z.enum(["OPEN", "IN_PROGRESS", "RESOLVED"]), priority: z.enum(["low", "normal", "high"]), assigneeId: z.string().uuid().nullable() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Provide at least one field to update");

export function ticketRoutes({ cfg, prisma }: AppDeps) {
  const r = Router();
  r.use("/tickets", requireAuth(cfg));

  r.get("/tickets", async (req, res) => {
    const q = parse(listQuery, req.query);
    const where = q.status ? { status: q.status } : {};
    const [total, items] = await Promise.all([
      prisma.ticket.count({ where }),
      prisma.ticket.findMany({ where, orderBy: { createdAt: "desc" }, skip: (q.page - 1) * q.pageSize, take: q.pageSize, include: { assignee: { select: { id: true, name: true } } } }),
    ]);
    res.json({ page: q.page, pageSize: q.pageSize, total, items });
  });

  r.patch("/tickets/:id", async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) throw notFound("Ticket not found");
    const body = parse(patchSchema, req.body);
    if (body.assigneeId && !(await prisma.user.findUnique({ where: { id: body.assigneeId } }))) throw badRequest("Assignee does not exist");
    const existing = await prisma.ticket.findUnique({ where: { id: id.data } });
    if (!existing) throw notFound("Ticket not found");
    const updated = await prisma.$transaction(async (tx) => {
      const t = await tx.ticket.update({ where: { id: id.data }, data: body });
      await enqueueTicketEvent(tx, cfg, "ticket.updated", t, String(t.updatedAt.getTime()));
      return t;
    });
    res.json(updated);
  });
  return r;
}
