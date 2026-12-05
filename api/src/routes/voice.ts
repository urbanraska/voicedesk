import multer from "multer";
import { Router } from "express";
import { z } from "zod";
import { AppDeps } from "../deps";
import { badRequest } from "../errors";
import { requireAuth } from "../middleware/auth";
import { rateLimit } from "../middleware/rateLimit";
import { parse } from "../middleware/validate";
import { persistTurn } from "../services/turns";

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } });
const textSchema = z.object({
  text: z.string().min(1).max(2000),
  language: z.enum(["en", "hi"]).default("en"),
  conversationId: z.string().uuid().optional(),
  withAudio: z.boolean().default(false),
});
const audioFields = z.object({ conversationId: z.string().uuid().optional(), withAudio: z.enum(["true", "false"]).default("true") });

export function voiceRoutes(deps: AppDeps) {
  const { cfg, prisma, store, voice } = deps;
  const r = Router();
  r.use("/voice", requireAuth(cfg), rateLimit({ store, name: "voice", limit: cfg.RATE_LIMIT_VOICE, windowS: cfg.RATE_LIMIT_WINDOW_S }));

  r.post("/voice/turn", upload.single("audio"), async (req, res) => {
    if (!req.file) throw badRequest("Attach the recording as multipart field 'audio'");
    const f = parse(audioFields, req.body);
    const withAudio = f.withAudio === "true";
    const turn = await voice.turnAudio(req.file.buffer, req.file.originalname || "audio.webm", req.file.mimetype || "audio/webm", withAudio);
    const ids = await persistTurn(prisma, cfg, { turn, userId: req.user!.id, conversationId: f.conversationId, channel: "WEB" });
    res.json({ ...turn, ...ids });
  });

  r.post("/voice/turn-text", async (req, res) => {
    const b = parse(textSchema, req.body);
    const turn = await voice.turnText(b.text, b.language, b.withAudio);
    const ids = await persistTurn(prisma, cfg, { turn, userId: req.user!.id, conversationId: b.conversationId, channel: "WEB" });
    res.json({ ...turn, ...ids });
  });
  return r;
}
