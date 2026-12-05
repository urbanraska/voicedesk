"""Speech-to-text placeholder used when no speech provider is configured. Typed questions (/v1/turn-text) work without it."""
from __future__ import annotations

from .base import STTResult


class SpeechToTextUnavailable(Exception):
    """Raised on an audio turn when STT_PROVIDER is "none" (or "auto" with no GROQ_API_KEY)."""


class NoSTT:
    async def transcribe(self, audio: bytes, filename: str) -> STTResult:
        raise SpeechToTextUnavailable(
            "speech-to-text is not configured on this service; send typed questions to /v1/turn-text, or set GROQ_API_KEY (STT_PROVIDER=groq)"
        )
