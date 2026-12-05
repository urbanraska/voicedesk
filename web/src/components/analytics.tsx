"use client";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api } from "@/lib/api";
import { ms, pct, usd, when } from "@/lib/format";
import type { Summary } from "@/lib/types";
import { Card, Empty, ErrorNote, Select, Stat, Table, Td, Th } from "./ui";

export function Analytics() {
  const [days, setDays] = useState(7);
  const q = useQuery({ queryKey: ["analytics", days], queryFn: () => api<Summary>(`/analytics/summary?days=${days}`) });
  const s = q.data;
  const stages = s ? Object.entries(s.stage_avg_ms).map(([stage, v]) => ({ stage, ms: Math.round(v) })) : [];
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Analytics</h1>
        <Select aria-label="Range" value={days} onChange={(e) => setDays(Number(e.target.value))}>
          <option value={1}>Last 24 hours</option><option value={7}>Last 7 days</option><option value={30}>Last 30 days</option>
        </Select>
      </div>
      <ErrorNote error={q.error} />
      {q.isLoading && <Empty>Loading…</Empty>}
      {s && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Turns" value={String(s.totals.turns)} hint={`${s.totals.tokens.toLocaleString()} tokens`} />
            <Stat label="Escalation rate" value={pct(s.totals.escalation_rate)} hint={`${s.totals.escalated} escalated`} />
            <Stat label="Latency p50 / p95" value={`${ms(s.totals.p50_ms)} / ${ms(s.totals.p95_ms)}`} />
            <Stat label="Cost" value={usd(s.totals.cost_usd)} hint={`${usd(s.totals.avg_cost_usd)} per turn · ${pct(s.totals.cache_hit_rate)} cached`} />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <h2 className="mb-2 text-sm font-medium">Turns per day</h2>
              {s.daily.length ? (
                <div className="h-64"><ResponsiveContainer width="100%" height="100%"><BarChart data={s.daily}><CartesianGrid strokeDasharray="3 3" /><XAxis dataKey="day" fontSize={11} /><YAxis allowDecimals={false} fontSize={11} /><Tooltip /><Legend />
                  <Bar dataKey="turns" fill="#4f46e5" name="Turns" /><Bar dataKey="escalated" fill="#dc2626" name="Escalated" /></BarChart></ResponsiveContainer></div>
              ) : <Empty>No data in this range.</Empty>}
            </Card>
            <Card>
              <h2 className="mb-2 text-sm font-medium">p95 latency per day (ms)</h2>
              {s.daily.length ? (
                <div className="h-64"><ResponsiveContainer width="100%" height="100%"><LineChart data={s.daily}><CartesianGrid strokeDasharray="3 3" /><XAxis dataKey="day" fontSize={11} /><YAxis fontSize={11} /><Tooltip />
                  <Line type="monotone" dataKey="p95_ms" stroke="#4f46e5" name="p95" dot /></LineChart></ResponsiveContainer></div>
              ) : <Empty>No data in this range.</Empty>}
            </Card>
            <Card>
              <h2 className="mb-2 text-sm font-medium">Average time per pipeline stage (ms)</h2>
              <div className="h-56"><ResponsiveContainer width="100%" height="100%"><BarChart data={stages} layout="vertical"><CartesianGrid strokeDasharray="3 3" /><XAxis type="number" fontSize={11} /><YAxis type="category" dataKey="stage" fontSize={11} width={70} /><Tooltip /><Bar dataKey="ms" fill="#0891b2" /></BarChart></ResponsiveContainer></div>
            </Card>
            <Card>
              <h2 className="mb-2 text-sm font-medium">Why calls were escalated</h2>
              {s.escalation_reasons.length ? <Table><thead><tr><Th>Reason</Th><Th>Count</Th></tr></thead><tbody>{s.escalation_reasons.map((r) => <tr key={r.reason}><Td>{r.reason}</Td><Td>{r.n}</Td></tr>)}</tbody></Table> : <Empty>No escalations.</Empty>}
              <h2 className="mb-2 mt-4 text-sm font-medium">Tickets</h2>
              <p className="text-sm text-slate-600">{Object.entries(s.tickets).map(([k, v]) => `${k.replace("_", " ").toLowerCase()}: ${v}`).join(" · ") || "none"}</p>
            </Card>
          </div>
          <Card>
            <h2 className="mb-2 text-sm font-medium">Evaluation runs (golden set)</h2>
            {s.eval_runs.length ? (
              <Table><thead><tr><Th>When</Th><Th>Mode</Th><Th>Overall</Th><Th>Answer acc.</Th><Th>Escalation P / R</Th><Th>Refusal</Th><Th>p95</Th></tr></thead>
                <tbody>{s.eval_runs.map((r) => (
                  <tr key={r.id}><Td>{when(r.createdAt)}</Td><Td>{r.mode}</Td><Td>{pct(r.metrics.overall_accuracy)}</Td><Td>{pct(r.metrics.answer_accuracy)}</Td>
                    <Td>{pct(r.metrics.escalation_precision)} / {pct(r.metrics.escalation_recall)}</Td><Td>{pct(r.metrics.refusal_accuracy)}</Td><Td>{ms(r.metrics.latency_p95_ms)}</Td></tr>))}</tbody></Table>
            ) : <Empty>No eval runs posted yet. Run <code>python -m eval.run_eval --post-to-api …</code>.</Empty>}
          </Card>
        </>
      )}
    </div>
  );
}
