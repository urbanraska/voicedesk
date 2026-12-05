import cors from "cors";
import express from "express";
import helmet from "helmet";
import pinoHttp from "pino-http";
import { AppDeps } from "./deps";
import { logger } from "./logger";
import { rateLimit } from "./middleware/rateLimit";
import { errorHandler } from "./middleware/validate";
import { analyticsRoutes } from "./routes/analytics";
import { authRoutes } from "./routes/auth";
import { conversationRoutes } from "./routes/conversations";
import { internalRoutes } from "./routes/internal";
import { kbRoutes } from "./routes/kb";
import { mockCrmRoutes } from "./routes/mockCrm";
import { telephonyRoutes } from "./routes/telephony";
import { ticketRoutes } from "./routes/tickets";
import { voiceRoutes } from "./routes/voice";
import { webhookRoutes } from "./routes/webhooks";

export function createApp(deps: AppDeps) {
  const { cfg, store, prisma } = deps;
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1); // Render/Cloud Run terminate TLS in front of us; needed for correct client IPs
  app.use(pinoHttp({ logger, autoLogging: { ignore: (req) => req.url === "/healthz" } }));
  app.use(helmet());
  app.use(cors({ origin: cfg.CORS_ORIGIN.split(","), credentials: true }));
  // Keep the raw bytes: webhook signatures are computed over them, not over re-serialised JSON.
  app.use(express.json({ limit: "1mb", verify: (req, _res, buf) => ((req as express.Request).rawBody = buf) }));
  app.use(express.urlencoded({ extended: false })); // Twilio posts form-encoded bodies

  app.get("/healthz", (_req, res) => res.json({ status: "ok" }));
  app.get("/readyz", async (_req, res) => {
    const checks = { database: false, store: await store.ping() };
    try {
      await prisma.$queryRaw`SELECT 1`;
      checks.database = true;
    } catch {
      /* reported below */
    }
    const ok = checks.database && checks.store;
    res.status(ok ? 200 : 503).json({ status: ok ? "ready" : "degraded", checks });
  });

  app.use(telephonyRoutes(deps)); // Twilio-authenticated, outside the general API limiter
  app.use(webhookRoutes(deps));
  app.use(internalRoutes(deps));
  app.use(mockCrmRoutes(deps));
  app.use(rateLimit({ store, name: "api", limit: cfg.RATE_LIMIT_API, windowS: cfg.RATE_LIMIT_WINDOW_S, key: (req) => req.ip ?? "anon" }));
  app.use(authRoutes(deps));
  app.use(voiceRoutes(deps));
  app.use(conversationRoutes(deps));
  app.use(ticketRoutes(deps));
  app.use(kbRoutes(deps));
  app.use(analyticsRoutes(deps));

  app.use((_req, res) => res.status(404).json({ error: "Not found" }));
  app.use(errorHandler);
  return app;
}
