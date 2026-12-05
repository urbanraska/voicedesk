import { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { Config } from "../config";
import { forbidden, unauthorized } from "../errors";

export type Role = "ADMIN" | "AGENT";
export interface AuthUser {
  id: string;
  email: string;
  role: Role;
}

declare module "express-serve-static-core" {
  interface Request {
    user?: AuthUser;
    rawBody?: Buffer;
  }
}

export function signToken(user: AuthUser, cfg: Config): string {
  return jwt.sign({ email: user.email, role: user.role }, cfg.JWT_SECRET, {
    subject: user.id,
    expiresIn: cfg.JWT_EXPIRES_IN as jwt.SignOptions["expiresIn"],
    algorithm: "HS256",
  });
}

export function requireAuth(cfg: Config) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const header = req.header("authorization") ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (!token) return next(unauthorized("Missing bearer token"));
    try {
      const p = jwt.verify(token, cfg.JWT_SECRET, { algorithms: ["HS256"] }) as jwt.JwtPayload;
      req.user = { id: String(p.sub), email: String(p.email), role: p.role as Role };
      next();
    } catch {
      next(unauthorized("Invalid or expired token"));
    }
  };
}

/** Role guard: ADMIN passes every check; AGENT passes only routes that list AGENT. */
export function requireRole(...roles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(unauthorized());
    if (!roles.includes(req.user.role)) return next(forbidden("Insufficient role"));
    next();
  };
}
