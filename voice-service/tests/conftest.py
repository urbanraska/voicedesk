from pathlib import Path

import pytest

from app.cache import AnswerCache
from app.config import Settings
from app.kb import KnowledgeBase
from app.pipeline import TurnPipeline
from app.providers.fakes import FakeLLM, FakeSTT, FakeTTS

KB_FILE = Path(__file__).resolve().parent.parent / "eval" / "kb" / "brightline_support.md"


def make_settings(**kw) -> Settings:
    # The service defaults to ADK + Gemini; the pipeline tests below script the LangGraph agent's model, so pin that here.
    # tests/test_adk.py passes agent_framework="adk" explicitly.
    base = dict(provider_mode="mock", chroma_path=":memory:", embedding_provider="hash", min_relevance=0.05, chunk_chars=380,
                service_token="test-token", redis_url="", agent_framework="langgraph", llm_provider="groq", vector_store="chroma", kb_database_url="")
    base.update(kw)
    return Settings(**base)


@pytest.fixture
def settings() -> Settings:
    return make_settings()


@pytest.fixture
def kb(settings) -> KnowledgeBase:
    k = KnowledgeBase(settings)
    k.ingest("brightline_support.md", KB_FILE.read_text(encoding="utf-8"))
    return k


@pytest.fixture
def make_pipeline(settings, kb):
    def factory(llm=None, **overrides) -> TurnPipeline:
        s = make_settings(**overrides) if overrides else settings
        return TurnPipeline(s, kb, llm or FakeLLM(), FakeSTT(), FakeTTS(), AnswerCache("", 60))

    return factory
