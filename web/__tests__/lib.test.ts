import { api, ApiError, qs } from "@/lib/api";
import { ms, pct, usd } from "@/lib/format";
import { mockFetch } from "./helpers";

describe("format", () => {
  it("formats latency, money and ratios", () => {
    expect(ms(250.4)).toBe("250 ms");
    expect(ms(1500)).toBe("1.50 s");
    expect(ms(null)).toBe("–");
    expect(usd(0.00021)).toBe("$0.00021");
    expect(usd(1.2345)).toBe("$1.234");
    expect(pct(0.1234)).toBe("12.3%");
  });
});

describe("qs", () => {
  it("drops empty values and encodes the rest", () => {
    expect(qs({ a: 1, b: "", c: undefined, d: "x y" })).toBe("?a=1&d=x+y");
    expect(qs({})).toBe("");
  });
});

describe("api()", () => {
  it("reads the API's plain-string error shape", async () => {
    mockFetch({ "/api/proxy/y": () => ({ status: 401, body: { error: "Invalid email or password" } }) });
    await expect(api("/y")).rejects.toMatchObject({ status: 401, message: "Invalid email or password" });
  });
  it("calls the same-origin proxy and parses JSON", async () => {
    const calls = mockFetch({ "/api/proxy/tickets": () => ({ body: { total: 1 } }) });
    expect(await api("/tickets")).toEqual({ total: 1 });
    expect(calls[0].url).toBe("/api/proxy/tickets");
  });
  it("surfaces the server's error message as ApiError", async () => {
    mockFetch({ "/api/proxy/x": () => ({ status: 400, body: { error: { message: "Bad input" } } }) });
    await expect(api("/x")).rejects.toMatchObject({ status: 400, message: "Bad input" });
    await expect(api("/x")).rejects.toBeInstanceOf(ApiError);
  });
});
