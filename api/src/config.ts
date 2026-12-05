import { z } from "zod";

const bool = (def: boolean) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === "" ? def : ["1", "true", "yes"].includes(v.toLowerCase())));

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().default(4000),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().optional().default(""),
  JWT_SECRET: z.string().min(16, "JWT_SECRET must be at least 16 characters"),
  JWT_EXPIRES_IN: z.string().default("8h"),
  BCRYPT_COST: z.coerce.number().min(4).max(14).default(10),
  CORS_ORIGIN: z.string().default("http://localhost:3000"),
  PUBLIC_API_URL: z.string().default("http://localhost:4000"),

  VOICE_SERVICE_URL: z.string().default("http://localhost:8000"),
  VOICE_SERVICE_TOKEN: z.string().default(""),
  VOICE_TIMEOUT_MS: z.coerce.number().default(45000),

  WEBHOOK_SECRET: z.string().min(16, "WEBHOOK_SECRET must be at least 16 characters"),
  CRM_WEBHOOK_URL: z.string().optional().default(""),
  WEBHOOK_MAX_ATTEMPTS: z.coerce.number().default(6),
  WEBHOOK_TOLERANCE_S: z.coerce.number().default(300),
  WEBHOOK_WORKER_ENABLED: bool(true),
  // Shared secret for POST /internal/worker-tick, which Cloud Scheduler calls when the in-process worker cannot run (scale-to-zero).
  WORKER_TICK_TOKEN: z.string().default(""),

  RATE_LIMIT_WINDOW_S: z.coerce.number().default(60),
  RATE_LIMIT_AUTH: z.coerce.number().default(10),
  RATE_LIMIT_VOICE: z.coerce.number().default(30),
  RATE_LIMIT_API: z.coerce.number().default(240),

  TWILIO_ACCOUNT_SID: z.string().default(""),
  TWILIO_AUTH_TOKEN: z.string().default(""),
  TWILIO_API_KEY: z.string().default(""),
  TWILIO_API_SECRET: z.string().default(""),
  TWILIO_TWIML_APP_SID: z.string().default(""),
  TWILIO_VALIDATE_SIGNATURE: bool(true),
  HUMAN_AGENT_NUMBER: z.string().default(""),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid environment: ${msg}`);
  }
  return parsed.data;
}
