import "dotenv/config";
import { createApp } from "./app";
import { loadConfig } from "./config";
import { createPrisma } from "./db";
import { logger } from "./logger";
import { HttpVoiceClient } from "./services/voiceClient";
import { startWorker } from "./services/webhooks";
import { createStore } from "./store";

const cfg = loadConfig();
const prisma = createPrisma(cfg.DATABASE_URL);
const store = createStore(cfg.REDIS_URL);
const app = createApp({ cfg, prisma, store, voice: new HttpVoiceClient(cfg) });

const server = app.listen(cfg.PORT, () => logger.info({ port: cfg.PORT, env: cfg.NODE_ENV }, "api listening"));
const stopWorker = cfg.WEBHOOK_WORKER_ENABLED && cfg.CRM_WEBHOOK_URL ? startWorker({ prisma, cfg }) : () => {};

async function shutdown(signal: string) {
  logger.info({ signal }, "shutting down");
  stopWorker();
  server.close(async () => {
    await prisma.$disconnect();
    await store.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
