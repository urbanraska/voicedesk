import { NextFunction, Request, Response } from "express";
import { ZodError, ZodTypeAny, z } from "zod";
import { HttpError, badRequest } from "../errors";
import { logger } from "../logger";

export function parse<T extends ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) throw badRequest("Validation failed", r.error.flatten());
  return r.data;
}

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction) {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, details: err.details });
  if (err instanceof ZodError) return res.status(400).json({ error: "Validation failed", details: err.flatten() });
  const e = err as { type?: string; code?: string; status?: number };
  if (e?.type === "entity.parse.failed") return res.status(400).json({ error: "Invalid JSON body" });
  if (e?.code === "LIMIT_FILE_SIZE") return res.status(413).json({ error: "File too large" });
  logger.error({ err, path: req.path }, "unhandled error");
  res.status(500).json({ error: "Internal server error" });
}
