"""Provider interfaces. Real implementations call Groq / edge-tts; fakes keep tests and CI offline."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Optional, Protocol


@dataclass
class STTResult:
    text: str
    language: str  # ISO-639-1 code, e.g. "en", "hi"
    duration_s: float


@dataclass
class LLMResult:
    text: str
    prompt_tokens: int
    completion_tokens: int


@dataclass
class TTSResult:
    audio: bytes
    mime: str


class STT(Protocol):
    async def transcribe(self, audio: bytes, filename: str) -> STTResult: ...


class LLM(Protocol):
    async def complete_json(self, system: str, user: str) -> LLMResult: ...


class TTS(Protocol):
    async def synthesize(self, text: str, language: str) -> Optional[TTSResult]: ...
