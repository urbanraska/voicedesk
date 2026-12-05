import { Config } from "../config";
import { HttpError } from "../errors";

export interface VoiceTurn {
  transcript: string;
  language: string;
  answer: string;
  intent: string;
  confidence: number;
  escalate: boolean;
  escalation_reason: string | null;
  refused: boolean;
  cached: boolean;
  sources: { chunk_id: string; source: string; score: number }[];
  prompt_version: string;
  stage_latency_ms: Record<string, number>;
  usage: { prompt_tokens: number; completion_tokens: number; stt_seconds: number; tts_chars: number };
  cost_usd: { stt: number; llm: number; tts: number; total: number };
  audio_b64: string | null;
  audio_mime: string | null;
}

export interface VoiceClient {
  turnAudio(audio: Buffer, filename: string, mime: string, withAudio: boolean): Promise<VoiceTurn>;
  turnText(text: string, language: string, withAudio: boolean): Promise<VoiceTurn>;
  ingest(file: Buffer, filename: string, mime: string): Promise<{ source: string; chunks: number }>;
  deleteSource(name: string): Promise<void>;
}

/** HTTP client for the FastAPI voice-service (bearer-token auth, hard timeout, upstream errors mapped to 502). */
export class HttpVoiceClient implements VoiceClient {
  constructor(
    private cfg: Config,
    private fetchFn: typeof fetch = fetch,
  ) {}

  private async call(path: string, init: RequestInit): Promise<any> {
    let res: Response;
    try {
      res = await this.fetchFn(`${this.cfg.VOICE_SERVICE_URL}${path}`, {
        ...init,
        headers: { ...(init.headers ?? {}), Authorization: `Bearer ${this.cfg.VOICE_SERVICE_TOKEN}` },
        signal: AbortSignal.timeout(this.cfg.VOICE_TIMEOUT_MS),
      });
    } catch (e) {
      throw new HttpError(502, `Voice service unreachable: ${(e as Error).name}`);
    }
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      const status = res.status >= 400 && res.status < 500 && res.status !== 401 && res.status !== 503 ? res.status : 502;
      throw new HttpError(status, `Voice service error (${res.status})`, body.slice(0, 300));
    }
    return res.json();
  }

  turnAudio(audio: Buffer, filename: string, mime: string, withAudio: boolean) {
    const form = new FormData();
    form.append("audio", new Blob([new Uint8Array(audio)], { type: mime }), filename);
    form.append("with_audio", String(withAudio));
    return this.call("/v1/turn", { method: "POST", body: form });
  }
  turnText(text: string, language: string, withAudio: boolean) {
    return this.call("/v1/turn-text", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, language, with_audio: withAudio }),
    });
  }
  ingest(file: Buffer, filename: string, mime: string) {
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(file)], { type: mime }), filename);
    return this.call("/v1/kb/ingest", { method: "POST", body: form });
  }
  async deleteSource(name: string) {
    await this.call(`/v1/kb/${encodeURIComponent(name)}`, { method: "DELETE" });
  }
}
