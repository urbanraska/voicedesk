import multer from "multer";
import { Router } from "express";
import { z } from "zod";
import { AppDeps } from "../deps";
import { badRequest, notFound } from "../errors";
import { requireAuth, requireRole } from "../middleware/auth";

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024, files: 1 } });
const ALLOWED = /\.(pdf|txt|md)$/i;

export function kbRoutes({ cfg, prisma, voice }: AppDeps) {
  const r = Router();
  r.use("/kb", requireAuth(cfg));

  r.get("/kb/documents", async (_req, res) => {
    res.json({ items: await prisma.knowledgeDocument.findMany({ orderBy: { createdAt: "desc" } }) });
  });

  r.post("/kb/documents", requireRole("ADMIN"), upload.single("file"), async (req, res) => {
    if (!req.file) throw badRequest("Attach the document as multipart field 'file'");
    if (!ALLOWED.test(req.file.originalname)) throw badRequest("Only .pdf, .txt and .md files are supported");
    const out = await voice.ingest(req.file.buffer, req.file.originalname, req.file.mimetype);
    const doc = await prisma.knowledgeDocument.upsert({ where: { name: out.source }, update: { chunks: out.chunks }, create: { name: out.source, chunks: out.chunks } });
    res.status(201).json(doc);
  });

  r.delete("/kb/documents/:id", requireRole("ADMIN"), async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    const doc = id.success ? await prisma.knowledgeDocument.findUnique({ where: { id: id.data } }) : null;
    if (!doc) throw notFound("Document not found");
    await voice.deleteSource(doc.name);
    await prisma.knowledgeDocument.delete({ where: { id: doc.id } });
    res.status(204).end();
  });
  return r;
}
