"""One conversational turn: (audio ->) STT -> agent graph -> (TTS), with caching, latency and cost accounting."""
from __future__ import annotations

import base64
import logging
import time
from typing import Optional

from .agent import build_agent
from .cache import AnswerCache, cache_key
from .config import Settings
from .guardrails import mask_pii
from .cost import compute_cost
from .kb import KnowledgeBase
from .prompts import (
    ESCALATION_MESSAGES,
    FALLBACK_ERROR_MESSAGE,
    PROMPT_VERSION,
    UNSUPPORTED_LANGUAGE_MESSAGE,
)
from .providers.base import LLM, STT, TTS
from .schemas import Source, TurnResult, Usage

log = logging.getLogger("voice.pipeline")
SUPPORTED_LANGUAGES = {"en", "hi"}
NOT_UNDERSTOOD = {"en": "Sorry, I didn't catch that. Could you say it again?", "hi": "क्षमा करें, मैं सुन नहीं पाई। क्या आप दोबारा बोल सकते हैं?"}


class TurnPipeline:
    def __init__(self, settings: Settings, kb: KnowledgeBase, llm: LLM, stt: STT, tts: TTS, cache: AnswerCache) -> None:
        self.s, self.kb, self.llm, self.stt, self.tts, self.cache = settings, kb, llm, stt, tts, cache
        if settings.agent_framework == "adk":
            from .adk_agent import build_adk_agent

            if settings.provider_mode == "mock":
                from .providers.adk_fake import ScriptedAdkModel

                model = ScriptedAdkModel()
            else:
                model = settings.gemini_model  # ADK resolves a Gemini name using the same credentials as GeminiLLM
            self.graph = build_adk_agent(settings, kb, model)
        else:
            self.graph = build_agent(settings, kb, llm)

    async def run_audio(self, audio: bytes, filename: str, with_audio: bool = True) -> TurnResult:
        t0 = time.perf_counter()
        stt = await self.stt.transcribe(audio, filename)
        stt_ms = round((time.perf_counter() - t0) * 1000, 2)
        usage = Usage(stt_seconds=stt.duration_s)
        if not stt.text:
            return await self._finish(stt.text, stt.language if stt.language in SUPPORTED_LANGUAGES else "en", NOT_UNDERSTOOD.get(stt.language, NOT_UNDERSTOOD["en"]),
                                      {"stt": stt_ms}, usage, with_audio, extra={"intent": "unknown", "escalation_reason": "empty_transcript"})
        if stt.language not in SUPPORTED_LANGUAGES:
            return await self._finish(stt.text, "en", UNSUPPORTED_LANGUAGE_MESSAGE, {"stt": stt_ms}, usage, with_audio,
                                      extra={"intent": "unknown", "escalate": True, "escalation_reason": "unsupported_language"})
        return await self.run_text(stt.text, stt.language, with_audio, stage={"stt": stt_ms}, usage=usage)

    async def run_text(self, text: str, language: str, with_audio: bool = False, stage: Optional[dict] = None, usage: Optional[Usage] = None) -> TurnResult:
        stage = dict(stage or {})
        usage = usage or Usage()
        key = cache_key(text, language, self.kb.version, PROMPT_VERSION)
        cached = await self.cache.get(key)
        if cached:
            return await self._finish(text, language, cached["answer"], stage, usage, with_audio, cached_flag=True,
                                      extra={k: cached[k] for k in ("intent", "confidence", "escalate", "escalation_reason", "refused", "sources")})
        try:
            final = await self.graph.ainvoke({"transcript": text, "language": language})
        except Exception as exc:  # provider outage: fail safe to a human, never go silent
            log.exception("agent_failed", extra={"error": str(exc)})
            return await self._finish(text, language, FALLBACK_ERROR_MESSAGE.get(language, FALLBACK_ERROR_MESSAGE["en"]), stage, usage, with_audio,
                                      extra={"intent": "unknown", "escalate": True, "escalation_reason": "llm_error"})
        stage.update(final.get("latency_ms", {}))
        tokens = final.get("tokens", {})
        usage.prompt_tokens += tokens.get("prompt", 0)
        usage.completion_tokens += tokens.get("completion", 0)
        sources = [Source(chunk_id=h.chunk_id, source=h.source, score=round(h.score, 3)).model_dump() for h in final.get("hits", [])]
        extra = {
            "intent": final.get("intent", "unknown"),
            "confidence": float(final.get("confidence", 0.0)),
            "escalate": bool(final.get("escalate", False)),
            "escalation_reason": final.get("escalation_reason") if (final.get("escalate") or final.get("refused")) else None,
            "refused": bool(final.get("refused", False)),
            "sources": sources,
        }
        if not extra["escalate"] and extra["escalation_reason"] != "llm_error":
            await self.cache.set(key, {"answer": final["answer"], **extra})
        return await self._finish(text, language, final["answer"], stage, usage, with_audio, extra=extra)

    async def _finish(self, transcript: str, language: str, answer: str, stage: dict, usage: Usage, with_audio: bool,
                      extra: Optional[dict] = None, cached_flag: bool = False) -> TurnResult:
        extra = extra or {}
        audio_b64 = audio_mime = None
        if with_audio:
            t = time.perf_counter()
            speech = await self.tts.synthesize(answer, language)
            stage["tts"] = round((time.perf_counter() - t) * 1000, 2)
            usage.tts_chars += len(answer)
            if speech:
                audio_b64, audio_mime = base64.b64encode(speech.audio).decode(), speech.mime
        stage["total"] = round(sum(v for k, v in stage.items() if k != "total"), 2)
        transcript, _ = mask_pii(transcript)  # only PII-masked transcripts ever leave this service
        return TurnResult(
            transcript=transcript, language=language, answer=answer,
            intent=extra.get("intent", "unknown"), confidence=float(extra.get("confidence", 0.0)),
            escalate=bool(extra.get("escalate", False)), escalation_reason=extra.get("escalation_reason"),
            refused=bool(extra.get("refused", False)), cached=cached_flag,
            sources=[Source(**s) for s in extra.get("sources", [])],
            prompt_version=PROMPT_VERSION, stage_latency_ms=stage, usage=usage,
            cost_usd=compute_cost(usage, self.s), audio_b64=audio_b64, audio_mime=audio_mime,
        )
