"use client";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { Badge, Button, Card, ErrorNote } from "./ui";

type Status = "idle" | "connecting" | "in-call" | "error";

/** Browser softphone: fetches a short-lived Twilio Access Token from the API and places a WebRTC call to the TwiML app (our IVR). */
export function Phone() {
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState<unknown>(null);
  const deviceRef = useRef<any>(null);
  const callRef = useRef<any>(null);

  useEffect(() => () => { deviceRef.current?.destroy?.(); }, []);

  async function call() {
    setError(null); setStatus("connecting");
    try {
      const { token } = await api<{ token: string }>("/telephony/token");
      const { Device } = await import("@twilio/voice-sdk");
      const device = new Device(token, { logLevel: 1 });
      deviceRef.current = device;
      const c = await device.connect();
      callRef.current = c;
      c.on("accept", () => setStatus("in-call"));
      c.on("disconnect", () => setStatus("idle"));
      c.on("cancel", () => setStatus("idle"));
      c.on("error", (e: Error) => { setError(e); setStatus("error"); });
    } catch (e) { setError(e); setStatus("error"); }
  }
  function hangup() { callRef.current?.disconnect(); deviceRef.current?.disconnectAll?.(); setStatus("idle"); }

  return (
    <div className="mx-auto max-w-xl space-y-4">
      <h1 className="text-xl font-semibold">Phone (Twilio IVR)</h1>
      <Card className="space-y-3">
        <p className="text-sm text-slate-600">Place a test call from your browser into the same IVR a real caller reaches: press 1 or say “support” for the AI agent, 2 for a human, 3 for Hindi.</p>
        <div className="flex items-center gap-3">
          {status === "in-call" || status === "connecting"
            ? <Button variant="danger" onClick={hangup}>Hang up</Button>
            : <Button onClick={call}>📞 Call the IVR</Button>}
          <Badge tone={status === "in-call" ? "green" : status === "error" ? "red" : "slate"}>{status}</Badge>
        </div>
        <ErrorNote error={error} />
        <p className="text-xs text-slate-500">Requires Twilio credentials on the API (account SID, API key/secret, TwiML App SID). Without them the token endpoint returns 503 and this page shows the error.</p>
      </Card>
    </div>
  );
}
