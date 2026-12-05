import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import React from "react";

export const renderWithClient = (ui: React.ReactElement) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

export function mockFetch(routes: Record<string, (init?: RequestInit) => { status?: number; body?: unknown }>) {
  const calls: { url: string; init?: RequestInit }[] = [];
  global.fetch = jest.fn(async (url: any, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    const key = Object.keys(routes).sort((a, b) => b.length - a.length).find((k) => String(url).startsWith(k));
    // jsdom has no Response, so return the small subset of it that our client uses.
    const fake = (status: number, body: unknown) => ({ status, ok: status >= 200 && status < 300, text: async () => (status === 204 ? "" : JSON.stringify(body ?? {})) });
    if (!key) return fake(500, { error: { message: `unmocked ${url}` } });
    const r = routes[key](init);
    return fake(r.status ?? 200, r.body);
  }) as any;
  return calls;
}
