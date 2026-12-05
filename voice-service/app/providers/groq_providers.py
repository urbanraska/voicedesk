"""Groq-backed STT (Whisper) and LLM (Llama) clients."""
from __future__ import annotations

from groq import AsyncGroq

from ..config import Settings
from .base import LLMResult, STTResult

# Whisper reports the language as an English name; map to ISO codes. Unmapped names pass through lower-cased.
WHISPER_LANG = {"english": "en", "hindi": "hi", "bengali": "bn", "tamil": "ta", "telugu": "te", "marathi": "mr", "urdu": "ur"}


class GroqSTT:
    def __init__(self, settings: Settings) -> None:
        self.s = settings
        self.client = AsyncGroq(api_key=settings.groq_api_key)

    async def transcribe(self, audio: bytes, filename: str) -> STTResult:
        res = await self.client.audio.transcriptions.create(
            file=(filename or "audio.webm", audio),
            model=self.s.stt_model,
            response_format="verbose_json",
            temperature=0.0,
        )
        data = res.model_dump() if hasattr(res, "model_dump") else dict(res)
        lang_name = str(data.get("language") or "english").lower()
        return STTResult(
            text=(data.get("text") or "").strip(),
            language=WHISPER_LANG.get(lang_name, lang_name),
            duration_s=float(data.get("duration") or 0.0),
        )


class GroqLLM:
    def __init__(self, settings: Settings) -> None:
        self.s = settings
        self.client = AsyncGroq(api_key=settings.groq_api_key)

    async def complete_json(self, system: str, user: str) -> LLMResult:
        res = await self.client.chat.completions.create(
            model=self.s.llm_model,
            messages=[{"role": "system", "content": system}, {"role": "user", "content": user}],
            response_format={"type": "json_object"},
            temperature=0.2,
            max_tokens=400,
        )
        usage = res.usage
        return LLMResult(
            text=res.choices[0].message.content or "",
            prompt_tokens=getattr(usage, "prompt_tokens", 0) or 0,
            completion_tokens=getattr(usage, "completion_tokens", 0) or 0,
        )
