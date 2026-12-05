export type Role = "ADMIN" | "AGENT";
export interface User { id: string; email: string; name: string; role: Role }
export interface Source { chunk_id: string; source: string; score: number }
export interface TurnResult {
  transcript: string; language: string; answer: string; intent: string; confidence: number;
  escalate: boolean; escalation_reason: string | null; refused: boolean; cached: boolean;
  sources: Source[]; prompt_version: string; stage_latency_ms: Record<string, number>;
  cost_usd: { stt: number; llm: number; tts: number; total: number };
  audio_b64?: string | null; audio_mime?: string | null;
  conversationId?: string; ticketId?: string | null;
}
export interface Paged<T> { page: number; pageSize: number; total: number; items: T[] }
export interface ConversationRow { id: string; channel: "WEB" | "PHONE"; language: string | null; startedAt: string; turns: number; tickets: number; last: { transcript: string; escalated: boolean; intent: string | null } | null }
export interface TurnRow { id: string; idx: number; transcript: string; answer: string; intent: string | null; confidence: number | null; escalated: boolean; escalationReason: string | null; refused: boolean; cached: boolean; totalLatencyMs: number | null; costUsd: number | null; createdAt: string }
export interface TicketRow { id: string; summary: string; status: "OPEN" | "IN_PROGRESS" | "RESOLVED"; priority: string; externalId: string | null; createdAt: string; assignee: { id: string; name: string } | null; conversationId: string }
export interface ConversationDetail extends Omit<ConversationRow, "turns" | "tickets" | "last"> { turns: TurnRow[]; tickets: TicketRow[] }
export interface KbDoc { id: string; name: string; chunks: number; createdAt: string }
export interface Summary {
  days: number;
  totals: { turns: number; escalated: number; refused: number; cached: number; cost_usd: number; tokens: number; p50_ms: number; p95_ms: number; escalation_rate: number; cache_hit_rate: number; avg_cost_usd: number };
  daily: { day: string; turns: number; escalated: number; cost_usd: number; p95_ms: number }[];
  stage_avg_ms: Record<string, number>;
  escalation_reasons: { reason: string; n: number }[];
  tickets: Record<string, number>;
  eval_runs: { id: string; createdAt: string; mode: string; promptVersion?: string; metrics: Record<string, number> }[];
}
