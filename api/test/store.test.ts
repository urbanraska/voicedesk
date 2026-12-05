import { MemoryStore, RedisStore } from "../src/store";

describe("MemoryStore", () => {
  it("counts within a window and expires afterwards", async () => {
    const s = new MemoryStore();
    expect((await s.incr("k", 50)).count).toBe(1);
    expect((await s.incr("k", 50)).count).toBe(2);
    await new Promise((r) => setTimeout(r, 70));
    expect((await s.incr("k", 50)).count).toBe(1);
  });
  it("gets, sets with ttl and deletes", async () => {
    const s = new MemoryStore();
    await s.set("a", "1", 30);
    expect(await s.get("a")).toBe("1");
    await s.del("a");
    expect(await s.get("a")).toBeNull();
    await s.set("b", "2", 10);
    await new Promise((r) => setTimeout(r, 25));
    expect(await s.get("b")).toBeNull();
  });
});

const REDIS = process.env.REDIS_TEST_URL;
(REDIS ? describe : describe.skip)("RedisStore (set REDIS_TEST_URL)", () => {
  it("counts atomically with a TTL and round-trips values", async () => {
    const s = new RedisStore(REDIS!);
    const key = `t:${Date.now()}`;
    expect((await s.incr(key, 1000)).count).toBe(1);
    expect((await s.incr(key, 1000)).count).toBe(2);
    await s.set(`${key}:v`, "x", 1000);
    expect(await s.get(`${key}:v`)).toBe("x");
    expect(await s.ping()).toBe(true);
    await s.close();
  });
  it("reports unhealthy instead of throwing when Redis is down", async () => {
    const s = new RedisStore("redis://127.0.0.1:1");
    expect(await s.ping()).toBe(false);
    await s.close();
  });
});
