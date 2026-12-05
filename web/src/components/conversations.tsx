"use client";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { api, qs } from "@/lib/api";
import { ms, usd, when } from "@/lib/format";
import type { ConversationDetail, ConversationRow, Paged } from "@/lib/types";
import { Badge, Card, Empty, ErrorNote, Pager, Select, Table, Td, Th } from "./ui";

export function ConversationList() {
  const [page, setPage] = useState(1);
  const [escalated, setEscalated] = useState("");
  const q = useQuery({ queryKey: ["conversations", page, escalated], queryFn: () => api<Paged<ConversationRow>>(`/conversations${qs({ page, escalated })}`) });
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Conversations</h1>
        <Select aria-label="Escalation filter" value={escalated} onChange={(e) => { setEscalated(e.target.value); setPage(1); }}>
          <option value="">All</option><option value="true">Escalated</option><option value="false">Resolved by AI</option>
        </Select>
      </div>
      <ErrorNote error={q.error} />
      <Card>
        {q.isLoading ? <Empty>Loading…</Empty> : !q.data?.items.length ? <Empty>No conversations yet. Try the voice demo.</Empty> : (
          <>
            <Table>
              <thead><tr><Th>Started</Th><Th>Channel</Th><Th>Last caller message</Th><Th>Turns</Th><Th>Status</Th></tr></thead>
              <tbody>
                {q.data.items.map((c) => (
                  <tr key={c.id} className="hover:bg-slate-50">
                    <Td className="whitespace-nowrap"><Link className="text-brand-600 hover:underline" href={`/conversations/${c.id}`}>{when(c.startedAt)}</Link></Td>
                    <Td><Badge tone={c.channel === "PHONE" ? "blue" : "slate"}>{c.channel}</Badge></Td>
                    <Td className="max-w-md truncate">{c.last?.transcript ?? "–"}</Td>
                    <Td>{c.turns}</Td>
                    <Td>{c.tickets > 0 || c.last?.escalated ? <Badge tone="red">Escalated</Badge> : <Badge tone="green">AI resolved</Badge>}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
            <Pager page={page} pageSize={q.data.pageSize} total={q.data.total} onPage={setPage} />
          </>
        )}
      </Card>
    </div>
  );
}

export function ConversationView({ id }: { id: string }) {
  const q = useQuery({ queryKey: ["conversation", id], queryFn: () => api<ConversationDetail>(`/conversations/${id}`) });
  if (q.isLoading) return <Empty>Loading…</Empty>;
  if (q.error || !q.data) return <ErrorNote error={q.error ?? new Error("Not found")} />;
  const c = q.data;
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <Link href="/conversations" className="text-sm text-brand-600 hover:underline">← All conversations</Link>
      <div className="flex items-center gap-2"><h1 className="text-xl font-semibold">Conversation</h1><Badge>{c.channel}</Badge><span className="text-sm text-slate-500">{when(c.startedAt)}</span></div>
      {c.tickets.map((t) => <Card key={t.id} className="border-red-200 bg-red-50 text-sm">Ticket <b>{t.externalId ?? t.id.slice(0, 8)}</b> · {t.status} · {t.summary}</Card>)}
      {c.turns.map((t) => (
        <Card key={t.id} className="space-y-2">
          <p className="text-sm"><span className="font-medium">Caller:</span> {t.transcript}</p>
          <p className="text-sm"><span className="font-medium">Agent:</span> {t.answer}</p>
          <div className="flex flex-wrap gap-1 text-xs">
            {t.intent && <Badge tone="blue">{t.intent}</Badge>}
            {t.confidence != null && <Badge>conf {(t.confidence * 100).toFixed(0)}%</Badge>}
            <Badge>{ms(t.totalLatencyMs)}</Badge><Badge>{usd(t.costUsd)}</Badge>
            {t.cached && <Badge tone="green">cached</Badge>}{t.refused && <Badge tone="amber">refused</Badge>}
            {t.escalated && <Badge tone="red">escalated: {t.escalationReason}</Badge>}
          </div>
        </Card>
      ))}
    </div>
  );
}
