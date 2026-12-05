process.env.NODE_ENV = "test";
process.env.DATABASE_URL ??= "postgresql://postgres:postgres@localhost:5432/voicedesk_test";
process.env.JWT_SECRET ??= "test-jwt-secret-0123456789";
process.env.WEBHOOK_SECRET ??= "test-webhook-secret-0123456789";
process.env.BCRYPT_COST = "4";
process.env.LOG_LEVEL = "silent";
