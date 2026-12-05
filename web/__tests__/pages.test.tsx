import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Analytics } from "@/components/analytics";
import { ConversationList } from "@/components/conversations";
import { LoginForm } from "@/components/login-form";
import { Tickets } from "@/components/tickets";
import { VoiceDemo } from "@/components/voice-demo";
import { mockFetch, renderWithClient } from "./helpers";

const replace = jest.fn();
jest.mock("next/navigation", () => ({ useRouter: () => ({ replace, refresh: jest.fn() }), usePathname: () => "/voice" }));

beforeEach(() => replace.mockClear());

describe("LoginForm", () => {
  it("signs in and navigates to the console", async () => {
    const calls = mockFetch({ "/api/auth/login": () => ({ body: { user: { id: "1" } } }) });
    renderWithClient(<LoginForm />);
    await userEvent.type(screen.getByLabelText(/email/i), "a@b.dev");
    await userEvent.type(screen.getByLabelText(/password/i), "secret");
    await userEvent.click(screen.getByRole("button", { name: /sign in/i }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/voice"));
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ email: "a@b.dev", password: "secret" });
  });
  it("shows the server error and stays on the page", async () => {
    mockFetch({ "/api/auth/login": () => ({ status: 401, body: { error: { message: "Invalid credentials" } } }) });
    renderWithClient(<LoginForm />);
    await userEvent.type(screen.getByLabelText(/email/i), "a@b.dev");
    await userEvent.type(screen.getByLabelText(/password/i), "bad");
    await userEvent.click(screen.getByRole("button", { name: /sign in/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Invalid credentials");
    expect(replace).not.toHaveBeenCalled();
  });
});

describe("VoiceDemo", () => {
  it("sends a typed question and shows the answer with its metadata", async () => {
    const turn = { transcript: "price?", language: "en", answer: "The Plus plan is 799 rupees.", intent: "billing", confidence: 0.9, escalate: false, escalation_reason: null, refused: false, cached: true,
      sources: [{ chunk_id: "c1", source: "plans.md", score: 0.8 }], prompt_version: "v1.2", stage_latency_ms: { total: 120 }, cost_usd: { stt: 0, llm: 0.0001, tts: 0, total: 0.0001 }, conversationId: "c-1" };
    const calls = mockFetch({ "/api/proxy/voice/turn-text": () => ({ body: turn }) });
    renderWithClient(<VoiceDemo />);
    await userEvent.type(screen.getByLabelText("Message"), "price?");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("The Plus plan is 799 rupees.")).toBeInTheDocument();
    expect(screen.getByText("cached")).toBeInTheDocument();
    expect(screen.getByText("billing")).toBeInTheDocument();
    expect(JSON.parse(String(calls[0].init?.body))).toMatchObject({ text: "price?", withAudio: true });
  });
  it("flags escalations", async () => {
    mockFetch({ "/api/proxy/voice/turn-text": () => ({ body: { transcript: "x", language: "en", answer: "Connecting you.", intent: "other", confidence: 0.2, escalate: true, escalation_reason: "human_requested", refused: false, cached: false, sources: [], prompt_version: "v1", stage_latency_ms: { total: 5 }, cost_usd: { stt: 0, llm: 0, tts: 0, total: 0 } } }) });
    renderWithClient(<VoiceDemo />);
    await userEvent.type(screen.getByLabelText("Message"), "agent please");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText(/escalated: human_requested/)).toBeInTheDocument();
  });
  it("reports API failures", async () => {
    mockFetch({ "/api/proxy/voice/turn-text": () => ({ status: 502, body: { error: { message: "Voice service unavailable" } } }) });
    renderWithClient(<VoiceDemo />);
    await userEvent.type(screen.getByLabelText("Message"), "hi");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Voice service unavailable");
  });
});

describe("lists", () => {
  it("renders conversations and shows an empty state", async () => {
    mockFetch({ "/api/proxy/conversations": () => ({ body: { page: 1, pageSize: 20, total: 1, items: [{ id: "c1", channel: "PHONE", language: "en", startedAt: "2026-01-01T10:00:00Z", turns: 2, tickets: 1, last: { transcript: "my line is dead", escalated: true, intent: "outage" } }] } }) });
    renderWithClient(<ConversationList />);
    expect(await screen.findByText("my line is dead")).toBeInTheDocument();
    expect(screen.getAllByText("Escalated").length).toBeGreaterThan(0);
    expect(screen.getByText("PHONE")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Jan 1, 2026|2026/ })).toHaveAttribute("href", "/conversations/c1");
  });
  it("changes ticket status via PATCH", async () => {
    const ticket = { id: "t1", summary: "Dead line", status: "OPEN", priority: "normal", externalId: null, createdAt: "2026-01-01T10:00:00Z", assignee: null, conversationId: "c1" };
    const calls = mockFetch({ "/api/proxy/tickets/t1": () => ({ body: { ...ticket, status: "RESOLVED" } }), "/api/proxy/tickets": () => ({ body: { page: 1, pageSize: 20, total: 1, items: [ticket] } }) });
    renderWithClient(<Tickets />);
    const select = await screen.findByLabelText("Status for Dead line");
    fireEvent.change(select, { target: { value: "RESOLVED" } });
    await waitFor(() => expect(calls.some((c) => c.init?.method === "PATCH")).toBe(true));
    expect(JSON.parse(String(calls.find((c) => c.init?.method === "PATCH")!.init!.body))).toEqual({ status: "RESOLVED" });
  });
});

describe("Analytics", () => {
  it("shows headline numbers and eval runs", async () => {
    const summary = { days: 7, totals: { turns: 10, escalated: 2, refused: 0, cached: 1, cost_usd: 0.002, tokens: 3000, p50_ms: 300, p95_ms: 900, escalation_rate: 0.2, cache_hit_rate: 0.1, avg_cost_usd: 0.0002 }, daily: [], stage_avg_ms: { stt: 10, answer: 200 }, escalation_reasons: [{ reason: "low_confidence", n: 2 }], tickets: { OPEN: 2 }, eval_runs: [{ id: "e1", createdAt: "2026-01-01T00:00:00Z", mode: "mock", metrics: { overall_accuracy: 0.775, answer_accuracy: 0.74, escalation_precision: 0.89, escalation_recall: 0.73, refusal_accuracy: 1, latency_p95_ms: 8 } }] };
    mockFetch({ "/api/proxy/analytics/summary": () => ({ body: summary }) });
    renderWithClient(<Analytics />);
    expect(await screen.findByText("20.0%")).toBeInTheDocument();
    expect(screen.getByText("300 ms / 900 ms")).toBeInTheDocument();
    expect(screen.getByText("low_confidence")).toBeInTheDocument();
    expect(screen.getByText("77.5%")).toBeInTheDocument();
  });
});
