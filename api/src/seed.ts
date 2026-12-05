import "dotenv/config";
import bcrypt from "bcryptjs";
import { loadConfig } from "./config";
import { createPrisma } from "./db";

/** Creates (or updates the password of) an admin and an agent. Passwords come from the environment, never from code. */
async function main() {
  const cfg = loadConfig();
  const prisma = createPrisma(cfg.DATABASE_URL);
  const adminPw = process.env.SEED_ADMIN_PASSWORD;
  const agentPw = process.env.SEED_AGENT_PASSWORD;
  if (!adminPw || adminPw.length < 10) throw new Error("Set SEED_ADMIN_PASSWORD (10+ characters)");
  const users = [
    { email: process.env.SEED_ADMIN_EMAIL ?? "admin@voicedesk.dev", name: "Admin", role: "ADMIN" as const, pw: adminPw },
    ...(agentPw ? [{ email: process.env.SEED_AGENT_EMAIL ?? "agent@voicedesk.dev", name: "Support Agent", role: "AGENT" as const, pw: agentPw }] : []),
  ];
  for (const u of users) {
    const passwordHash = await bcrypt.hash(u.pw, cfg.BCRYPT_COST);
    await prisma.user.upsert({ where: { email: u.email }, update: { passwordHash, role: u.role }, create: { email: u.email, name: u.name, role: u.role, passwordHash } });
    console.log(`seeded ${u.role} ${u.email}`);
  }
  await prisma.$disconnect();
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
