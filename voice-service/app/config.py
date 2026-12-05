"""Runtime configuration, read once from environment variables."""
from __future__ import annotations

import os
from dataclasses import dataclass, field


def _f(name: str, default: float) -> float:
    return float(os.environ.get(name, default))


@dataclass(frozen=True)
class Settings:
    # Provider mode: "mock" runs fully offline (tests, CI, eval smoke run); anything else ("live", or the older "groq") uses real APIs.
    provider_mode: str = field(default_factory=lambda: os.environ.get("PROVIDER_MODE", "live"))
    groq_api_key: str = field(default_factory=lambda: os.environ.get("GROQ_API_KEY", ""))
    stt_model: str = field(default_factory=lambda: os.environ.get("STT_MODEL", "whisper-large-v3-turbo"))
    llm_model: str = field(default_factory=lambda: os.environ.get("LLM_MODEL", "llama-3.3-70b-versatile"))

    # Speech-to-text: "auto" uses Groq Whisper when GROQ_API_KEY is set and otherwise leaves audio turns switched off (typed
    # questions still work, so a Google-only setup needs no Groq key); "groq" requires the key; "none" always disables audio turns.
    # "gemini" sends the audio to Gemini (same key as the answers). "auto" = gemini when LLM_PROVIDER=gemini, else Groq if its key is set.
    stt_provider: str = field(default_factory=lambda: os.environ.get("STT_PROVIDER", "auto"))
    gemini_stt_model: str = field(default_factory=lambda: os.environ.get("GEMINI_STT_MODEL", ""))  # empty = same as GEMINI_MODEL

    # Text-to-speech: "gemini" (Gemini TTS model, falls back to edge-tts if it fails), "edge" (free, unofficial Microsoft voices), "none".
    # "auto" = gemini when LLM_PROVIDER=gemini, else edge. The TTS model name changes often: check the Gemini API speech-generation page.
    tts_provider: str = field(default_factory=lambda: os.environ.get("TTS_PROVIDER", "auto"))
    gemini_tts_model: str = field(default_factory=lambda: os.environ.get("GEMINI_TTS_MODEL", "gemini-3.1-flash-tts-preview"))
    gemini_tts_voice: str = field(default_factory=lambda: os.environ.get("GEMINI_TTS_VOICE", "Kore"))
    tts_fallback_edge: bool = field(default_factory=lambda: os.environ.get("TTS_FALLBACK_EDGE", "true").lower() != "false")

    # Which LLM answers: "gemini" (default) or "groq" (Llama). Gemini works with an AI Studio key (GOOGLE_API_KEY) or on Vertex AI
    # (GOOGLE_GENAI_USE_VERTEXAI=true + GOOGLE_CLOUD_PROJECT + GOOGLE_CLOUD_LOCATION), where Cloud Run's service account is used.
    # gemini-2.5-flash was shut down on the Gemini API on 1 Dec 2026 (calls are silently re-routed), so the default is its successor.
    llm_provider: str = field(default_factory=lambda: os.environ.get("LLM_PROVIDER", "gemini"))
    gemini_model: str = field(default_factory=lambda: os.environ.get("GEMINI_MODEL", "gemini-3.5-flash-lite"))

    # Which agent runs the turn: "adk" (Google Agent Development Kit, tool-calling agent; default) or "langgraph" (explicit graph, the baseline).
    agent_framework: str = field(default_factory=lambda: os.environ.get("AGENT_FRAMEWORK", "adk"))

    # Documents ingested at startup (Cloud Run disks are wiped on restart). Empty = skip.
    kb_seed_dir: str = field(default_factory=lambda: os.environ.get("KB_SEED_DIR", ""))

    # Service-to-service auth: the api sends "Authorization: Bearer <token>".
    service_token: str = field(default_factory=lambda: os.environ.get("VOICE_SERVICE_TOKEN", ""))

    # Retrieval. VECTOR_STORE picks where chunks and vectors live: "chroma" (local folder) or "pgvector" (PostgreSQL + pgvector,
    # e.g. Cloud SQL). EMBEDDING_PROVIDER picks the embedding model: "gemini" (gemini-embedding-001), "onnx" (local MiniLM) or "hash" (offline tests).
    vector_store: str = field(default_factory=lambda: os.environ.get("VECTOR_STORE", "chroma"))
    chroma_path: str = field(default_factory=lambda: os.environ.get("CHROMA_PATH", "./.chroma"))
    kb_database_url: str = field(default_factory=lambda: os.environ.get("KB_DATABASE_URL", ""))  # pgvector only; deliberately not DATABASE_URL
    kb_schema: str = field(default_factory=lambda: os.environ.get("KB_SCHEMA", "kb"))
    embedding_provider: str = field(default_factory=lambda: os.environ.get("EMBEDDING_PROVIDER", "onnx"))  # gemini | onnx | hash
    embedding_model: str = field(default_factory=lambda: os.environ.get("EMBEDDING_MODEL", "gemini-embedding-001"))
    embedding_dim: int = field(default_factory=lambda: int(os.environ.get("EMBEDDING_DIM", "768")))  # gemini only; 768 fits a pgvector HNSW index
    top_k: int = field(default_factory=lambda: int(os.environ.get("TOP_K", "4")))
    chunk_chars: int = field(default_factory=lambda: int(os.environ.get("CHUNK_CHARS", "700")))
    chunk_overlap: int = field(default_factory=lambda: int(os.environ.get("CHUNK_OVERLAP", "120")))
    min_relevance: float = field(default_factory=lambda: _f("MIN_RELEVANCE", 0.25))

    # Guardrails
    escalation_confidence: float = field(default_factory=lambda: _f("ESCALATION_CONFIDENCE", 0.55))
    max_answer_words: int = field(default_factory=lambda: int(os.environ.get("MAX_ANSWER_WORDS", "70")))

    # Cache
    redis_url: str = field(default_factory=lambda: os.environ.get("REDIS_URL", ""))
    cache_ttl_s: int = field(default_factory=lambda: int(os.environ.get("CACHE_TTL_S", "900")))

    # Prices in USD. These are configuration, not facts: check your provider's pricing page.
    # STT: Groq Whisper $0.04/hour; Gemini audio input is billed as tokens ($0.30 per 1M, 25 tokens per second = about $0.027/hour).
    price_stt_per_hour: float = field(default_factory=lambda: _f("PRICE_STT_PER_HOUR", 0.04 if os.environ.get("STT_PROVIDER", "auto") == "groq" else 0.027))
    # Defaults follow the chosen LLM. Gemini 3.5 Flash-Lite paid tier (Dec 2026): $0.30 in / $2.50 out per 1M tokens (output includes
    # thinking tokens). Groq Llama 3.3 70B: $0.59 / $0.79. On the free tier you are not billed; the figure is the paid-tier equivalent.
    # Embedding calls (gemini-embedding-001, $0.15 per 1M tokens) are not in the per-turn cost: a question is about 10 tokens.
    price_llm_in_per_m: float = field(default_factory=lambda: _f("PRICE_LLM_IN_PER_M", 0.59 if os.environ.get("LLM_PROVIDER", "gemini") == "groq" else 0.30))
    price_llm_out_per_m: float = field(default_factory=lambda: _f("PRICE_LLM_OUT_PER_M", 0.79 if os.environ.get("LLM_PROVIDER", "gemini") == "groq" else 2.50))
    price_tts_per_m_chars: float = field(default_factory=lambda: _f("PRICE_TTS_PER_M_CHARS", 0.0))  # edge-tts is free


def get_settings() -> Settings:
    return Settings()
