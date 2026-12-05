"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { api, json, qs } from "@/lib/api";
import { when } from "@/lib/format";
import type { Paged, TicketRow } from "@/lib/types";
import { Badge, Card, Empty, ErrorNote, Pager, Select, Table, Td, Th } from "./ui";

const TONE = { OPEN: "red", IN_PROGRESS: "amber", RESOLVED: "green" } as const;

export function Tickets() {
  const qc = useQueryClient();
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("");
  const q = useQuery({ queryKey: ["tickets", page, status], queryFn: () => api<Paged<TicketRow>>(`/tickets${qs({ page, status })}`) });
  const update = useMutation({
    mutationFn: ({ id, status }: { id: string; status: TicketRow["status"] }) => api<TicketRow>(`/tickets/${id}`, { method: "PATCH", ...json({ status }) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["tickets"] }),
  });
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Escalation tickets</h1>
        <Select aria-label="Status filter" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="">All statuses</option><option value="OPEN">Open</option><option value="IN_PROGRESS">In progress</option><option value="RESOLVED">Resolved</option>
        </Select>
      </div>
      <ErrorNote error={q.error ?? update.error} />
      <Card>
        {q.isLoading ? <Empty>Loading…</Empty> : !q.data?.items.length ? <Empty>No tickets.</Empty> : (
          <>
            <Table>
              <thead><tr><Th>Created</Th><Th>Summary</Th><Th>CRM id</Th><Th>Assignee</Th><Th>Status</Th></tr></thead>
              <tbody>
                {q.data.items.map((t) => (
                  <tr key={t.id}>
                    <Td className="whitespace-nowrap">{when(t.createdAt)}</Td>
                    <Td className="max-w-md"><Link href={`/conversations/${t.conversationId}`} className="text-brand-600 hover:underline">{t.summary}</Link></Td>
                    <Td>{t.externalId ?? <Badge>pending sync</Badge>}</Td>
                    <Td>{t.assignee?.name ?? "–"}</Td>
                    <Td>
                      <Select aria-label={`Status for ${t.summary}`} value={t.status} disabled={update.isPending} onChange={(e) => update.mutate({ id: t.id, status: e.target.value as TicketRow["status"] })}>
                        <option value="OPEN">Open</option><option value="IN_PROGRESS">In progress</option><option value="RESOLVED">Resolved</option>
                      </Select>
                      <span className="ml-2"><Badge tone={TONE[t.status]}>{t.status.replace("_", " ")}</Badge></span>
                    </Td>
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
