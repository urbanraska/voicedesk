"""Per-turn cost attribution (USD). Prices come from Settings so they can be updated without code changes."""
from __future__ import annotations

from .config import Settings
from .schemas import Cost, Usage


def compute_cost(usage: Usage, s: Settings) -> Cost:
    stt = usage.stt_seconds / 3600.0 * s.price_stt_per_hour
    llm = usage.prompt_tokens / 1e6 * s.price_llm_in_per_m + usage.completion_tokens / 1e6 * s.price_llm_out_per_m
    tts = usage.tts_chars / 1e6 * s.price_tts_per_m_chars
    return Cost(stt=round(stt, 8), llm=round(llm, 8), tts=round(tts, 8), total=round(stt + llm + tts, 8))
