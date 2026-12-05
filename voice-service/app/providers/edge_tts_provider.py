"""Text-to-speech through edge-tts (free, unofficial Microsoft endpoint; swap for a paid TTS in production)."""
from __future__ import annotations

import logging
from typing import Optional

import edge_tts

from .base import TTSResult

log = logging.getLogger("voice.tts")
VOICES = {"en": "en-IN-NeerjaNeural", "hi": "hi-IN-SwaraNeural"}


class EdgeTTS:
    async def synthesize(self, text: str, language: str) -> Optional[TTSResult]:
        voice = VOICES.get(language, VOICES["en"])
        try:
            chunks = bytearray()
            async for ev in edge_tts.Communicate(text, voice).stream():
                if ev["type"] == "audio":
                    chunks.extend(ev["data"])
            return TTSResult(audio=bytes(chunks), mime="audio/mpeg") if chunks else None
        except Exception as exc:  # degrade gracefully: the caller still gets the text answer
            log.warning("tts_failed", extra={"error": str(exc)})
            return None
