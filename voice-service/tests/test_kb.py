from app.kb import KnowledgeBase, chunk_text
from tests.conftest import make_settings


def test_chunking_respects_size_and_overlap():
    text = "\n\n".join(f"Paragraph {i} " + "word " * 40 for i in range(6))
    chunks = chunk_text(text, 300, 50)
    assert len(chunks) > 1
    assert all(len(c) <= 300 + 60 for c in chunks)


def test_ingest_query_and_version(kb):
    hits = kb.query("how much is the plus plan")
    assert hits and "799" in " ".join(h.text for h in hits)
    assert hits[0].score >= hits[-1].score
    v = kb.version
    kb.ingest("extra.md", "Special promo: free router upgrade for all Max plan customers this month.")
    assert kb.version != v
    assert "extra.md" in kb.sources()


def test_delete_source(kb):
    kb.ingest("tmp.md", "Temporary document about zebra grazing habits in savannah regions.")
    kb.delete_source("tmp.md")
    assert "tmp.md" not in kb.sources()


def test_empty_kb_returns_no_hits():
    assert KnowledgeBase(make_settings()).query("anything") == []


def test_reingest_same_source_replaces_chunks(settings):
    k = KnowledgeBase(settings)
    k.ingest("a.md", "Old content about alpha plan pricing and details for customers.")
    k.ingest("a.md", "New content about beta plan pricing and details for customers.")
    docs = k.col.get()["documents"]
    assert len(docs) == 1 and "New content" in docs[0]
