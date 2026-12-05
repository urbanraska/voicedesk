import Redis from "ioredis";

/** Small key-value surface used for rate limiting and response caching. Redis in production, memory otherwise. */
export interface Store {
  /** Increment a counter, setting its TTL on first use. Returns the new count and ms until expiry. */
  incr(key: string, ttlMs: number): Promise<{ count: number; ttlMs: number }>;
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlMs: number): Promise<void>;
  del(key: string): Promise<void>;
  ping(): Promise<boolean>;
  close(): Promise<void>;
}

export class MemoryStore implements Store {
  private m = new Map<string, { v: string; exp: number }>();

  private live(key: string) {
    const e = this.m.get(key);
    if (e && e.exp <= Date.now()) {
      this.m.delete(key);
      return undefined;
    }
    return e;
  }
  async incr(key: string, ttlMs: number) {
    const e = this.live(key);
    if (!e) {
      this.m.set(key, { v: "1", exp: Date.now() + ttlMs });
      return { count: 1, ttlMs };
    }
    e.v = String(Number(e.v) + 1);
    return { count: Number(e.v), ttlMs: e.exp - Date.now() };
  }
  async get(key: string) {
    return this.live(key)?.v ?? null;
  }
  async set(key: string, value: string, ttlMs: number) {
    this.m.set(key, { v: value, exp: Date.now() + ttlMs });
  }
  async del(key: string) {
    this.m.delete(key);
  }
  async ping() {
    return true;
  }
  async close() {}
}

export class RedisStore implements Store {
  private r: Redis;
  constructor(url: string) {
    this.r = new Redis(url, { maxRetriesPerRequest: 1, connectTimeout: 2000, commandTimeout: 1000, retryStrategy: (n) => Math.min(n * 200, 2000) });
    this.r.on("error", () => {}); // outages are handled per call; never crash the process on a socket error
  }
  async incr(key: string, ttlMs: number) {
    const count = await this.r.incr(key);
    if (count === 1) await this.r.pexpire(key, ttlMs);
    const pttl = await this.r.pttl(key);
    return { count, ttlMs: pttl > 0 ? pttl : ttlMs };
  }
  async get(key: string) {
    return this.r.get(key);
  }
  async set(key: string, value: string, ttlMs: number) {
    await this.r.set(key, value, "PX", ttlMs);
  }
  async del(key: string) {
    await this.r.del(key);
  }
  async ping() {
    try {
      return (await this.r.ping()) === "PONG";
    } catch {
      return false;
    }
  }
  async close() {
    this.r.disconnect();
  }
}

export function createStore(redisUrl: string): Store {
  return redisUrl ? new RedisStore(redisUrl) : new MemoryStore();
}
