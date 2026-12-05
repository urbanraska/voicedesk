"""Gemini embeddings (with a fake SDK client, no key needed), the Chroma store with a precomputed-vector embedder, and the
optional-Groq startup wiring."""
import math
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.embeddings import GeminiEmbedder, HashEmbedder, make_embedder
from app.kb import KnowledgeBase, create_knowledge_base
from app.main import build_llm, build_stt, create_app
from app.providers.no_stt import NoSTT
from tests.conftest import KB_FILE, make_settings


class FakeEmbedClient:
    """Mimics google-genai's client.models.embed_content: returns a vector of the requested size for every input text."""

    def __init__(self, dim_returned=None, fail_times=0, error=None):
        self.calls, self.fail_times, self.error, self.dim_returned = [], fail_times, error, dim_returned
        self.models = SimpleNamespace(embed_content=self._embed)

    def _embed(self, model, contents, config):
        self.calls.append({"model": model, "n": len(contents), "task": config.task_type, "dim": config.output_dimensionality})
        if self.fail_times:
            self.fail_times -= 1
            raise self.error
        dim = self.dim_returned or config.output_dimensionality
        # not unit length on purpose: the embedder must normalise
        return SimpleNamespace(embeddings=[SimpleNamespace(values=[3.0, 4.0] + [0.0] * (dim - 2)) for _ in contents])


def test_gemini_embedder_uses_task_types_dimension_and_normalises():
    client = FakeEmbedClient()
    e = GeminiEmbedder("gemini-embedding-001", 8, client=client)
    docs = e.embed_documents(["a", "b", "c"])
    q = e.embed_query("question")
    assert [c["task"] for c in client.calls] == ["RETRIEVAL_DOCUMENT", "RETRIEVAL_QUERY"]
    assert all(c["dim"] == 8 and c["model"] == "gemini-embedding-001" for c in client.calls)
    assert len(docs) == 3 and all(len(v) == 8 for v in docs) and len(q) == 8
    assert math.isclose(math.sqrt(sum(x * x for x in q)), 1.0) and math.isclose(q[0], 0.6) and math.isclose(q[1], 0.8)
    assert e.name == "gemini_8"


def test_gemini_embedder_batches_requests():
    client = FakeEmbedClient()
    e = GeminiEmbedder("m", 4, client=client)
    out = e.embed_documents([f"t{i}" for i in range(120)])
    assert len(out) == 120 and [c["n"] for c in client.calls] == [50, 50, 20]


def test_gemini_embedder_retries_rate_limits_then_succeeds():
    waits = []
    client = FakeEmbedClient(fail_times=2, error=Exception("429 RESOURCE_EXHAUSTED: quota"))
    e = GeminiEmbedder("m", 4, client=client, sleep=waits.append)
    assert len(e.embed_documents(["x"])) == 1
    assert waits == [2.0, 4.0] and len(client.calls) == 3


def test_gemini_embedder_gives_up_after_retries_and_does_not_retry_other_errors():
    waits = []
    limited = GeminiEmbedder("m", 4, client=FakeEmbedClient(fail_times=99, error=Exception("429 RESOURCE_EXHAUSTED")), sleep=waits.append)
    with pytest.raises(Exception, match="429"):
        limited.embed_documents(["x"])
    assert len(waits) == GeminiEmbedder.RETRIES
    broken = FakeEmbedClient(fail_times=99, error=ValueError("bad request"))
    with pytest.raises(ValueError):
        GeminiEmbedder("m", 4, client=broken, sleep=waits.append).embed_documents(["x"])
    assert len(broken.calls) == 1


def test_gemini_embedder_rejects_a_wrong_dimension():
    with pytest.raises(RuntimeError, match="dimensions"):
        GeminiEmbedder("m", 4, client=FakeEmbedClient(dim_returned=6)).embed_documents(["x"])


def test_make_embedder_picks_by_setting():
    assert isinstance(make_embedder(make_settings(embedding_provider="hash")), HashEmbedder)
    assert make_embedder(make_settings(embedding_provider="hash")).name == "hash_256"


def test_chroma_store_works_with_a_precomputed_vector_embedder():
    """The Gemini path hands Chroma ready-made vectors; HashEmbedder stands in for the model here."""
    kb = KnowledgeBase(make_settings(), embedder=HashEmbedder())
    kb.ingest("brightline_support.md", KB_FILE.read_text(encoding="utf-8"))
    hits = kb.query("how much is the plus plan")
    assert kb.count() > 0 and hits and "799" in " ".join(h.text for h in hits)
    kb.ingest("brightline_support.md", "Replaced content about the Max plan only.")  # re-ingest replaces, never duplicates
    assert kb.sources() == {"brightline_support.md": 1}


def test_factory_validates_the_vector_store_setting():
    assert isinstance(create_knowledge_base(make_settings()), KnowledgeBase)
    with pytest.raises(RuntimeError, match="KB_DATABASE_URL"):
        create_knowledge_base(make_settings(vector_store="pgvector"))
    with pytest.raises(ValueError, match="VECTOR_STORE"):
        create_knowledge_base(make_settings(vector_store="pinecone"))


# ---- Groq is optional: a Google-only setup starts, and audio turns say clearly that they are switched off ----

def test_stt_auto_without_a_groq_key_disables_audio_instead_of_failing_startup():
    assert isinstance(build_stt(make_settings(stt_provider="auto", groq_api_key="")), NoSTT)
    assert isinstance(build_stt(make_settings(stt_provider="none", groq_api_key="x")), NoSTT)


def test_stt_groq_requires_the_key_and_unknown_values_are_rejected():
    with pytest.raises(RuntimeError, match="GROQ_API_KEY"):
        build_stt(make_settings(stt_provider="groq", groq_api_key=""))
    with pytest.raises(ValueError):
        build_stt(make_settings(stt_provider="whisperx"))


def test_stt_auto_with_a_groq_key_uses_groq():
    from app.providers.groq_providers import GroqSTT

    assert isinstance(build_stt(make_settings(stt_provider="auto", groq_api_key="gsk-test")), GroqSTT)


def test_groq_llm_requires_its_key_and_unknown_llm_is_rejected():
    with pytest.raises(RuntimeError, match="GROQ_API_KEY"):
        build_llm(make_settings(llm_provider="groq", groq_api_key=""))
    with pytest.raises(ValueError):
        build_llm(make_settings(llm_provider="claude"))


def test_audio_turn_without_stt_returns_501_but_text_turns_work():
    with TestClient(create_app(make_settings())) as c:
        c.app.state.pipeline.stt = NoSTT()
        auth = {"Authorization": "Bearer test-token"}
        c.post("/v1/kb/ingest", headers=auth, files={"file": ("brightline_support.md", KB_FILE.read_bytes(), "text/markdown")})
        r = c.post("/v1/turn", headers=auth, files={"audio": ("a.webm", b"hello", "audio/webm")})
        assert r.status_code == 501 and "speech-to-text" in r.json()["detail"]
        assert c.post("/v1/turn-text", headers=auth, json={"text": "How much is the Plus plan?"}).status_code == 200
