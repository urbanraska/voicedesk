"use client";
import { useMutation } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { api, json } from "@/lib/api";
import { ms, pct, usd } from "@/lib/format";
import type { TurnResult } from "@/lib/types";
import { Badge, Button, Card, ErrorNote, Input, Select } from "./ui";
import { Recording, startRecording } from "./recorder";

interface Msg { who: "caller" | "agent"; text: string; turn?: TurnResult }

export function VoiceDemo() {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [conversationId, setConversationId] = useState<string>();
  const [text, setText] = useState("");
  const [language, setLanguage] = useState("auto");
  const [recording, setRecording] = useState<Recording | null>(null);
  const [error, setError] = useState<unknown>(null);
  const audioRef = useRef<HTMLAudioElement>(null);

  function handleTurn(turn: TurnResult, said?: string) {
    setConversationId(turn.conversationId);
    setMsgs((m) => [...m, ...(said ? [{ who: "caller" as const, text: said }] : [{ who: "caller" as const, text: turn.transcript }]), { who: "agent", text: turn.answer, turn }]);
    if (turn.audio_b64 && audioRef.current) {
      audioRef.current.src = `data:${turn.audio_mime ?? "audio/mpeg"};base64,${turn.audio_b64}`;
      audioRef.current.play().catch(() => {});
    }
  }

  const sendText = useMutation({
    mutationFn: (t: string) => api<TurnResult>("/voice/turn-text", { method: "POST", ...json({ text: t, language: language === "auto" ? undefined : language, conversationId, withAudio: true }) }),
    onSuccess: (turn, t) => { handleTurn(turn, t); setText(""); setError(null); },
    onError: setError,
  });
  const sendAudio = useMutation({
    mutationFn: async (blob: Blob) => {
      const fd = new FormData();
      fd.set("audio", blob, `recording.${blob.type.includes("mp4") ? "m4a" : "webm"}`);
      fd.set("withAudio", "true");
      if (conversationId) fd.set("conversationId", conversationId);
      return api<TurnResult>("/voice/turn", { method: "POST", body: fd });
    },
    onSuccess: (turn) => { handleTurn(turn); setError(null); },
    onError: setError,
  });
  const busy = sendText.isPending || sendAudio.isPending;

  async function toggleRecord() {
    setError(null);
    if (recording) {
      const blob = await recording.stop();
      setRecording(null);
      sendAudio.mutate(blob);
    } else {
      try { setRecording(await startRecording()); } catch (e) { setError(e); }
    }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <h1 className="text-xl font-semibold">Voice demo</h1>
      <Card className="min-h-[320px] space-y-3" aria-live="polite">
        {msgs.length === 0 && <p className="py-12 text-center text-sm text-slate-500">Hold a conversation with the Brightline support agent: press the mic, or type below.</p>}
        {msgs.map((m, i) => (
          <div key={i} className={m.who === "caller" ? "flex justify-end" : "flex justify-start"}>
            <div className={`max-w-[85%] rounded-lg px-3 py-2 text-sm ${m.who === "caller" ? "bg-brand-600 text-white" : "bg-slate-100"}`}>
              <p>{m.text}</p>
              {m.turn && (
                <div className="mt-2 flex flex-wrap items-center gap-1 text-xs text-slate-600">
                  <Badge tone="blue">{m.turn.intent}</Badge>
                  <Badge>conf {pct(m.turn.confidence)}</Badge>
                  <Badge>{ms(m.turn.stage_latency_ms.total)}</Badge>
                  <Badge>{usd(m.turn.cost_usd.total)}</Badge>
                  {m.turn.cached && <Badge tone="green">cached</Badge>}
                  {m.turn.refused && <Badge tone="amber">refused</Badge>}
                  {m.turn.escalate && <Badge tone="red">escalated: {m.turn.escalation_reason ?? "human"}</Badge>}
                  {m.turn.sources.length > 0 && <span title={m.turn.sources.map((s) => `${s.source} (${s.score.toFixed(2)})`).join("\n")}>{m.turn.sources.length} source(s)</span>}
                </div>
              )}
            </div>
          </div>
        ))}
        {busy && <p className="text-sm text-slate-500">Thinking…</p>}
      </Card>
      <ErrorNote error={error} />
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (text.trim() && !busy) sendText.mutate(text.trim()); }}>
        <Button type="button" variant={recording ? "danger" : "ghost"} onClick={toggleRecord} disabled={busy} aria-pressed={!!recording}>{recording ? "Stop & send" : "🎤 Record"}</Button>
        <Input aria-label="Message" placeholder="Or type a question…" value={text} onChange={(e) => setText(e.target.value)} disabled={busy || !!recording} />
        <Select aria-label="Language" value={language} onChange={(e) => setLanguage(e.target.value)}>
          <option value="auto">Auto</option><option value="en">English</option><option value="hi">Hindi</option>
        </Select>
        <Button type="submit" disabled={busy || !text.trim()}>Send</Button>
      </form>
      <audio ref={audioRef} className="hidden" />
    </div>
  );
}
