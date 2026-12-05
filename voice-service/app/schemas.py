"""Pydantic models shared by the agent, the HTTP layer and the eval harness."""
from __future__ import annotations

from typing import Literal, Optional

from pydantic import BaseModel, Field

Intent = Literal["faq", "billing", "technical", "complaint", "human_request", "greeting", "off_topic", "unknown"]


class LLMAnswer(BaseModel):
    """Structured output the LLM must return (validated; one retry on failure)."""

    answer: str = Field(min_length=1)
    confidence: float = Field(ge=0.0, le=1.0)
    intent: Intent = "unknown"
    needs_human: bool = False


class Usage(BaseModel):
    prompt_tokens: int = 0
    completion_tokens: int = 0
    stt_seconds: float = 0.0
    tts_chars: int = 0


class Cost(BaseModel):
    stt: float = 0.0
    llm: float = 0.0
    tts: float = 0.0
    total: float = 0.0


class Source(BaseModel):
    chunk_id: str
    source: str
    score: float


class TurnResult(BaseModel):
    transcript: str
    language: str
    answer: str
    intent: str
    confidence: float
    escalate: bool
    escalation_reason: Optional[str] = None
    refused: bool = False
    cached: bool = False
    sources: list[Source] = []
    prompt_version: str
    stage_latency_ms: dict[str, float]
    usage: Usage
    cost_usd: Cost
    audio_b64: Optional[str] = None
    audio_mime: Optional[str] = None


class TextTurnRequest(BaseModel):
    text: str = Field(min_length=1, max_length=2000)
    language: str = "en"
    with_audio: bool = False
