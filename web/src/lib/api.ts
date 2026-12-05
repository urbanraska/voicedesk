/** Browser-side client. Every call goes to our own origin; the proxy route attaches the httpOnly-cookie token. */
export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

async function parse(res: Response) {
  const text = await res.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = { message: text }; }
  if (!res.ok) throw new ApiError(res.status, (typeof body?.error === "string" ? body.error : body?.error?.message) ?? body?.message ?? `Request failed (${res.status})`);
  return body;
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const isForm = init.body instanceof FormData;
  const res = await fetch(`/api/proxy${path}`, {
    ...init,
    headers: { ...(init.body && !isForm ? { "Content-Type": "application/json" } : {}), ...init.headers },
    credentials: "same-origin",
  });
  if (res.status === 401 && typeof window !== "undefined" && !window.location.pathname.startsWith("/login")) window.location.assign("/login");
  return parse(res);
}

export const json = (data: unknown): RequestInit => ({ body: JSON.stringify(data) });
export const qs = (o: Record<string, string | number | boolean | undefined>) => {
  const p = new URLSearchParams();
  Object.entries(o).forEach(([k, v]) => v !== undefined && v !== "" && p.set(k, String(v)));
  const s = p.toString();
  return s ? `?${s}` : "";
};

export async function login(email: string, password: string) {
  const res = await fetch("/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password }) });
  return parse(res) as Promise<{ user: import("./types").User }>;
}
export const logout = () => fetch("/api/auth/logout", { method: "POST" });
