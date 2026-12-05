"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { login } from "@/lib/api";
import { Button, Card, ErrorNote, Input } from "./ui";

export function LoginForm() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    try { await login(email, password); router.replace("/voice"); router.refresh(); }
    catch (err) { setError(err); setBusy(false); }
  }
  return (
    <Card className="w-full max-w-sm">
      <h1 className="mb-1 text-xl font-semibold">Sign in to VoiceDesk</h1>
      <p className="mb-4 text-sm text-slate-500">Support console for agents and admins.</p>
      <form onSubmit={submit} className="space-y-3">
        <label className="block text-sm">Email<Input type="email" required autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        <label className="block text-sm">Password<Input type="password" required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        <ErrorNote error={error} />
        <Button type="submit" className="w-full" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</Button>
      </form>
    </Card>
  );
}
