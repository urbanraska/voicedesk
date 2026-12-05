"""The PostgreSQL + pgvector knowledge base, against a real database.

Needs PostgreSQL with the pgvector extension available. Set KB_TEST_DATABASE_URL to run, for example:
  docker run -d --name vd-pgvector -p 5433:5432 -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=kbtest pgvector/pgvector:pg16
  KB_TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5433/kbtest pytest tests/test_pgvector.py
Each test uses its own throwaway schema and drops it afterwards.
"""
import os
import uuid

import psycopg
import pytest

from app.embeddings import HashEmbedder
from app.kb_pgvector import PgVectorKnowledgeBase
from tests.conftest import KB_FILE, make_settings

URL = os.environ.get("KB_TEST_DATABASE_URL", "")
pytestmark = pytest.mark.skipif(not URL, reason="set KB_TEST_DATABASE_URL to run against PostgreSQL with pgvector")


@pytest.fixture
def schema():
    name = f"kbtest_{uuid.uuid4().hex[:10]}"
    yield name
    with psycopg.connect(URL, autocommit=True) as conn:
        conn.execute(f'DROP SCHEMA IF EXISTS "{name}" CASCADE')


@pytest.fixture
def kb(schema):
    k = PgVectorKnowledgeBase(make_settings(vector_store="pgvector", kb_database_url=URL, kb_schema=schema), HashEmbedder())
    k.ingest("brightline_support.md", KB_FILE.read_text(encoding="utf-8"))
    return k


class TinyEmbedder:
    """A second 'model' with another size, to prove models never share a table."""

    name, dim = "tiny_8", 8

    def embed_documents(self, texts):
        return [self.embed_query(t) for t in texts]

    def embed_query(self, text):
        v = [float((hash(w) % 7) + 1) for w in (text.lower().split() + ["x"] * 8)[:8]]
        n = sum(x * x for x in v) ** 0.5
        return [x / n for x in v]


def test_ingest_query_version_and_sources(kb):
    hits = kb.query("how much is the plus plan")
    assert hits and "799" in " ".join(h.text for h in hits)
    assert all(0.0 <= h.score <= 1.0 for h in hits) and hits[0].score >= hits[-1].score
    assert len(hits) <= kb.s.top_k
    v = kb.version
    kb.ingest("extra.md", "Special promo: free router upgrade for all Max plan customers this month.")
    assert kb.version != v and "extra.md" in kb.sources()
    assert kb.sources()["brightline_support.md"] == kb.count() - kb.sources()["extra.md"]


def test_delete_source(kb):
    kb.ingest("tmp.md", "Temporary document about zebra grazing habits in savannah regions.")
    kb.delete_source("tmp.md")
    assert "tmp.md" not in kb.sources()


def test_reingest_replaces_chunks_and_empty_store_returns_nothing(schema):
    k = PgVectorKnowledgeBase(make_settings(vector_store="pgvector", kb_database_url=URL, kb_schema=schema), HashEmbedder())
    assert k.query("anything") == [] and k.count() == 0
    k.ingest("a.md", "Old content about alpha plan pricing and details for customers.")
    k.ingest("a.md", "New content about beta plan pricing and details for customers.")
    assert k.count() == 1
    assert "New content" in k.query("beta plan pricing")[0].text


def test_a_failed_embedding_call_keeps_the_old_chunks(kb):
    before = kb.sources()["brightline_support.md"]

    class Broken(HashEmbedder):
        def embed_documents(self, texts):
            raise RuntimeError("429 quota")

    kb.embedder = Broken()
    with pytest.raises(RuntimeError):
        kb.ingest("brightline_support.md", "replacement text that never gets stored")
    assert kb.sources()["brightline_support.md"] == before


def test_each_embedding_model_gets_its_own_table(schema):
    settings = make_settings(vector_store="pgvector", kb_database_url=URL, kb_schema=schema)
    a = PgVectorKnowledgeBase(settings, HashEmbedder())
    b = PgVectorKnowledgeBase(settings, TinyEmbedder())
    a.ingest("a.md", "Alpha plan pricing details for customers on the fibre network.")
    assert a.table_name == "kb_chunks_hash_256" and b.table_name == "kb_chunks_tiny_8"
    assert a.count() == 1 and b.count() == 0
    b.ingest("b.md", "Beta plan pricing details for customers on the fibre network.")
    assert set(a.sources()) == {"a.md"} and set(b.sources()) == {"b.md"}


def test_source_names_with_quotes_are_safe(kb):
    kb.ingest("o'brien \"report\".md", "Text mentioning the Plus plan and its monthly price for customers.")
    assert "o'brien \"report\".md" in kb.sources()
    kb.delete_source("o'brien \"report\".md")
    assert "o'brien \"report\".md" not in kb.sources()


def test_hnsw_index_exists_for_small_dimensions(kb):
    with psycopg.connect(URL) as conn:
        names = [r[0] for r in conn.execute("SELECT indexname FROM pg_indexes WHERE schemaname = %s", (kb.s.kb_schema,)).fetchall()]
    assert f"{kb.table_name}_hnsw_idx" in names and f"{kb.table_name}_source_idx" in names


def test_full_pipeline_answers_from_pgvector(schema):
    """The same agent code runs unchanged on the pgvector store."""
    import asyncio

    from app.cache import AnswerCache
    from app.pipeline import TurnPipeline
    from app.providers.fakes import FakeLLM, FakeSTT, FakeTTS

    s = make_settings(vector_store="pgvector", kb_database_url=URL, kb_schema=schema)
    k = PgVectorKnowledgeBase(s, HashEmbedder())
    k.ingest("brightline_support.md", KB_FILE.read_text(encoding="utf-8"))
    r = asyncio.run(TurnPipeline(s, k, FakeLLM(), FakeSTT(), FakeTTS(), AnswerCache("", 60)).run_text("How much is the Plus plan?", "en"))
    assert "799" in r.answer and r.sources and not r.escalate
