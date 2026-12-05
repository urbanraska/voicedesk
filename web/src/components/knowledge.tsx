"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { api } from "@/lib/api";
import { when } from "@/lib/format";
import type { KbDoc } from "@/lib/types";
import { Button, Card, Empty, ErrorNote, Table, Td, Th } from "./ui";

export function Knowledge() {
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [notice, setNotice] = useState("");
  const list = useQuery({ queryKey: ["kb"], queryFn: () => api<{ items: KbDoc[] }>("/kb/documents") });
  const upload = useMutation({
    mutationFn: (file: File) => { const fd = new FormData(); fd.set("file", file); return api<KbDoc>("/kb/documents", { method: "POST", body: fd }); },
    onSuccess: (d) => { setNotice(`Indexed ${d.name} (${d.chunks} chunks)`); qc.invalidateQueries({ queryKey: ["kb"] }); if (input.current) input.current.value = ""; },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api<null>(`/kb/documents/${id}`, { method: "DELETE" }),
    onSuccess: () => { setNotice("Document removed"); qc.invalidateQueries({ queryKey: ["kb"] }); },
  });
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Knowledge base</h1>
      <Card className="flex items-center gap-3">
        <input ref={input} type="file" accept=".md,.txt,.pdf" aria-label="Document" className="text-sm" />
        <Button disabled={upload.isPending} onClick={() => { const f = input.current?.files?.[0]; if (f) { setNotice(""); upload.mutate(f); } }}>{upload.isPending ? "Indexing…" : "Upload & index"}</Button>
        <span className="text-xs text-slate-500">Admins only · .md, .txt or .pdf</span>
      </Card>
      {notice && <p role="status" className="text-sm text-green-700">{notice}</p>}
      <ErrorNote error={list.error ?? upload.error ?? remove.error} />
      <Card>
        {list.isLoading ? <Empty>Loading…</Empty> : !list.data?.items.length ? <Empty>No documents indexed yet.</Empty> : (
          <Table>
            <thead><tr><Th>Name</Th><Th>Chunks</Th><Th>Added</Th><Th /></tr></thead>
            <tbody>
              {list.data.items.map((d) => (
                <tr key={d.id}><Td>{d.name}</Td><Td>{d.chunks}</Td><Td>{when(d.createdAt)}</Td>
                  <Td><Button variant="ghost" disabled={remove.isPending} onClick={() => confirm(`Remove ${d.name}?`) && remove.mutate(d.id)}>Remove</Button></Td></tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </div>
  );
}
