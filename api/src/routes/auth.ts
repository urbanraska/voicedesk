import bcrypt from "bcryptjs";
import { Router } from "express";
import { z } from "zod";
import { AppDeps } from "../deps";
import { conflict, unauthorized } from "../errors";
import { requireAuth, requireRole, signToken } from "../middleware/auth";
import { rateLimit } from "../middleware/rateLimit";
import { parse } from "../middleware/validate";

const loginSchema = z.object({ email: z.string().email().toLowerCase(), password: z.string().min(1).max(200) });
const createUserSchema = z.object({
  email: z.string().email().toLowerCase(),
  name: z.string().min(1).max(100),
  password: z.string().min(10, "Use at least 10 characters").max(200),
  role: z.enum(["ADMIN", "AGENT"]).default("AGENT"),
});

export function authRoutes({ cfg, prisma, store }: AppDeps) {
  const r = Router();
  const auth = requireAuth(cfg);
  const loginLimit = rateLimit({ store, name: "login", limit: cfg.RATE_LIMIT_AUTH, windowS: cfg.RATE_LIMIT_WINDOW_S, key: (req) => req.ip ?? "anon" });
  // Constant-time-ish: always run a bcrypt compare, even for unknown emails, so timing does not reveal valid accounts.
  const dummyHash = bcrypt.hashSync("not-a-real-password", cfg.BCRYPT_COST);

  r.post("/auth/login", loginLimit, async (req, res) => {
    const { email, password } = parse(loginSchema, req.body);
    const user = await prisma.user.findUnique({ where: { email } });
    const ok = await bcrypt.compare(password, user?.passwordHash ?? dummyHash);
    if (!user || !ok) throw unauthorized("Invalid email or password");
    const token = signToken({ id: user.id, email: user.email, role: user.role }, cfg);
    res.json({ token, user: { id: user.id, email: user.email, name: user.name, role: user.role } });
  });

  r.get("/auth/me", auth, async (req, res) => {
    const user = await prisma.user.findUnique({ where: { id: req.user!.id }, select: { id: true, email: true, name: true, role: true } });
    if (!user) throw unauthorized("Account no longer exists");
    res.json({ user });
  });

  r.post("/users", auth, requireRole("ADMIN"), async (req, res) => {
    const body = parse(createUserSchema, req.body);
    if (await prisma.user.findUnique({ where: { email: body.email } })) throw conflict("A user with this email already exists");
    const user = await prisma.user.create({
      data: { email: body.email, name: body.name, role: body.role, passwordHash: await bcrypt.hash(body.password, cfg.BCRYPT_COST) },
      select: { id: true, email: true, name: true, role: true },
    });
    res.status(201).json({ user });
  });

  r.get("/users", auth, async (_req, res) => {
    res.json({ users: await prisma.user.findMany({ select: { id: true, name: true, role: true }, orderBy: { name: "asc" } }) });
  });
  return r;
}
