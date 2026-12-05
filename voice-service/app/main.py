"""FastAPI entry point for the voice service. Protected by a shared bearer token (service-to-service auth)."""
from __future__ import annotations

import hmac
import logging
import time
import uuid
from contextlib import asynccontextmanager
from typing import Optional

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Request, UploadFile
from fastapi.responses import JSONResponse

from .cache import AnswerCache
from .config import Settings, get_settings
from .kb import create_knowledge_base, extract_text
from .logging_config import configure_logging
from .pipeline import TurnPipeline
from .prompts import PROMPT_VERSION
from .providers.no_stt import SpeechToTextUnavailable
from .schemas import TextTurnRequest, TurnResult

log = logging.getLogger("voice.http")
MAX_AUDIO_BYTES = 10 * 1024 * 1024
MAX_DOC_BYTES = 15 * 1024 * 1024


def build_llm(settings: Settings):
    if settings.llm_provider == "gemini":
        from .providers.gemini_provider import GeminiLLM

        return GeminiLLM(settings)  # AI Studio key (GOOGLE_API_KEY) or Vertex AI variables; no Groq key involved
    if settings.llm_provider == "groq":
        from .providers.groq_providers import GroqLLM

        if not settings.groq_api_key:
            raise RuntimeError("GROQ_API_KEY is required when LLM_PROVIDER=groq")
        return GroqLLM(settings)
    raise ValueError(f"LLM_PROVIDER must be 'gemini' or 'groq', got {settings.llm_provider!r}")


def build_stt(settings: Settings):
    choice = settings.stt_provider
    if choice == "auto":
        choice = "gemini" if settings.llm_provider == "gemini" else ("groq" if settings.groq_api_key else "none")
    if choice == "gemini":
        from .providers.gemini_speech import GeminiSTT

        return GeminiSTT(settings)
    if choice == "groq":
        from .providers.groq_providers import GroqSTT

        if not settings.groq_api_key:
            raise RuntimeError("GROQ_API_KEY is required when STT_PROVIDER=groq")
        return GroqSTT(settings)
    if choice == "none":
        from .providers.no_stt import NoSTT

        return NoSTT()
    raise ValueError(f"STT_PROVIDER must be 'auto', 'gemini', 'groq' or 'none', got {settings.stt_provider!r}")


def build_tts(settings: Settings):
    choice = settings.tts_provider
    if choice == "auto":
        choice = "gemini" if settings.llm_provider == "gemini" else "edge"
    if choice == "edge":
        from .providers.edge_tts_provider import EdgeTTS

        return EdgeTTS()
    if choice == "gemini":
        from .providers.gemini_speech import FallbackTTS, GeminiTTS

        backup = None
        if settings.tts_fallback_edge:
            from .providers.edge_tts_provider import EdgeTTS

            backup = EdgeTTS()
        return FallbackTTS(GeminiTTS(settings), backup)
    if choice == "none":
        class _NoTTS:
            async def synthesize(self, text: str, language: str):
                return None

        return _NoTTS()
    raise ValueError(f"TTS_PROVIDER must be 'auto', 'gemini', 'edge' or 'none', got {settings.tts_provider!r}")


def build_components(settings: Settings):
    kb = create_knowledge_base(settings)
    cache = AnswerCache(settings.redis_url, settings.cache_ttl_s)
    if settings.provider_mode == "mock":
        from .providers.fakes import FakeLLM, FakeSTT, FakeTTS

        llm, stt, tts = FakeLLM(), FakeSTT(), FakeTTS()
    else:
        llm, stt, tts = build_llm(settings), build_stt(settings), build_tts(settings)
    return kb, cache, TurnPipeline(settings, kb, llm, stt, tts, cache)


def seed_knowledge_base(settings: Settings, kb) -> list[str]:
    """Ingest the documents in KB_SEED_DIR that the KB does not already hold. Cloud Run's disk is wiped on every restart, so a
    fresh instance would otherwise answer from an empty knowledge base."""
    if not settings.kb_seed_dir:
        return []
    from pathlib import Path

    have, loaded = kb.sources(), []
    for f in sorted(Path(settings.kb_seed_dir).glob("*")):
        if f.suffix.lower() in (".md", ".txt", ".pdf") and f.name not in have:
            if kb.ingest(f.name, extract_text(f.name, f.read_bytes())):
                loaded.append(f.name)
    if loaded:
        log.info("kb_seeded", extra={"sources": loaded})
    return loaded


def create_app(settings: Optional[Settings] = None) -> FastAPI:
    settings = settings or get_settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        configure_logging()
        kb, cache, pipeline = build_components(settings)
        seed_knowledge_base(settings, kb)
        log.info("stack", extra={"mode": settings.provider_mode, "llm": settings.llm_provider, "model": settings.gemini_model if settings.llm_provider == "gemini" else settings.llm_model,
                                 "agent": settings.agent_framework, "vector_store": settings.vector_store, "embeddings": settings.embedding_provider, "kb_chunks": kb.count(),
                                 "stt": type(pipeline.stt).__name__, "tts": type(pipeline.tts).__name__})
        app.state.settings, app.state.kb, app.state.pipeline = settings, kb, pipeline
        yield
        await cache.close()

    app = FastAPI(title="VoiceDesk voice-service", version="1.0.0", lifespan=lifespan)

    @app.middleware("http")
    async def request_log(request: Request, call_next):
        rid = request.headers.get("x-request-id") or uuid.uuid4().hex[:12]
        t0 = time.perf_counter()
        response = await call_next(request)
        response.headers["x-request-id"] = rid
        log.info("request", extra={"request_id": rid, "method": request.method, "path": request.url.path,
                                   "status": response.status_code, "ms": round((time.perf_counter() - t0) * 1000, 1)})
        return response

    def require_token(request: Request, authorization: Optional[str] = Header(default=None)) -> None:
        expected = request.app.state.settings.service_token
        if not expected:
            raise HTTPException(503, "VOICE_SERVICE_TOKEN is not configured")
        supplied = (authorization or "").removeprefix("Bearer ").strip()
        if not hmac.compare_digest(supplied.encode(), expected.encode()):
            raise HTTPException(401, "invalid service token")

    @app.get("/healthz")
    async def healthz():
        return {"status": "ok", "prompt_version": PROMPT_VERSION}

    @app.get("/readyz")
    async def readyz(request: Request):
        return {"status": "ready", "kb_chunks": request.app.state.kb.count(), "mode": request.app.state.settings.provider_mode}

    @app.post("/v1/turn", response_model=TurnResult, dependencies=[Depends(require_token)])
    async def turn_audio(request: Request, audio: UploadFile = File(...), with_audio: bool = Form(True)):
        data = await audio.read()
        if not data:
            raise HTTPException(400, "empty audio upload")
        if len(data) > MAX_AUDIO_BYTES:
            raise HTTPException(413, "audio too large (10 MB max)")
        return await request.app.state.pipeline.run_audio(data, audio.filename or "audio.webm", with_audio)

    @app.post("/v1/turn-text", response_model=TurnResult, dependencies=[Depends(require_token)])
    async def turn_text(request: Request, body: TextTurnRequest):
        return await request.app.state.pipeline.run_text(body.text, body.language, body.with_audio)

    @app.post("/v1/kb/ingest", dependencies=[Depends(require_token)])
    async def kb_ingest(request: Request, file: UploadFile = File(...)):
        data = await file.read()
        if len(data) > MAX_DOC_BYTES:
            raise HTTPException(413, "document too large (15 MB max)")
        name = file.filename or "document.txt"
        if not name.lower().endswith((".pdf", ".txt", ".md")):
            raise HTTPException(415, "only .pdf, .txt and .md are supported")
        text = extract_text(name, data)
        chunks = request.app.state.kb.ingest(name, text)
        if chunks == 0:
            raise HTTPException(422, "no extractable text in document")
        return {"source": name, "chunks": chunks}

    @app.delete("/v1/kb/{source}", dependencies=[Depends(require_token)])
    async def kb_delete(request: Request, source: str):
        request.app.state.kb.delete_source(source)
        return {"deleted": source}

    @app.get("/v1/kb", dependencies=[Depends(require_token)])
    async def kb_stats(request: Request):
        return {"sources": request.app.state.kb.sources(), "version": request.app.state.kb.version}

    @app.exception_handler(SpeechToTextUnavailable)
    async def no_speech(request: Request, exc: SpeechToTextUnavailable):
        return JSONResponse({"detail": str(exc)}, status_code=501)

    @app.exception_handler(Exception)
    async def unhandled(request: Request, exc: Exception):
        log.exception("unhandled", extra={"path": request.url.path})
        return JSONResponse({"detail": "internal error"}, status_code=500)

    return app


app = create_app()
