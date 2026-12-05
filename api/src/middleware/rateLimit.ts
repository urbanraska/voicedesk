import { NextFunction, Request, Response } from "express";
import { Store } from "../store";

interface Opts {
  store: Store;
  name: string;
  limit: number;
  windowS: number;
  /** Which identity the limit applies to; defaults to the signed-in user, else the client IP. */
  key?: (req: Request) => string;
}

/** Fixed-window limiter. If the store is down it fails open: a cache outage must not take the API down. */
export function rateLimit({ store, name, limit, windowS, key }: Opts) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const id = key ? key(req) : (req.user?.id ?? req.ip ?? "anon");
    const bucket = Math.floor(Date.now() / (windowS * 1000));
    try {
      const { count, ttlMs } = await store.incr(`rl:${name}:${id}:${bucket}`, windowS * 1000);
      res.setHeader("X-RateLimit-Limit", String(limit));
      res.setHeader("X-RateLimit-Remaining", String(Math.max(0, limit - count)));
      if (count > limit) {
        res.setHeader("Retry-After", String(Math.ceil(ttlMs / 1000)));
        return res.status(429).json({ error: "Too many requests", retryAfterS: Math.ceil(ttlMs / 1000) });
      }
    } catch {
      /* fail open */
    }
    next();
  };
}
