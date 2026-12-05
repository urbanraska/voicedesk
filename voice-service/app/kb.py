"""Knowledge base: chunking, embeddings and retrieval on ChromaDB (local). The PostgreSQL + pgvector version is in kb_pgvector.py."""
from __future__ import annotations

import hashlib
import io
import math
import re
import uuid
from dataclasses import dataclass
from typing import Optional

import chromadb
from chromadb.api.types import Documents, EmbeddingFunction, Embeddings

from .config import Settings
from .embeddings import Embedder, make_embedder

TOKEN_RE = re.compile(r"[\wऀ-ॿ]+", re.UNICODE)
STOPWORDS = {
    "the", "a", "an", "is", "are", "to", "of", "and", "or", "in", "on", "for", "my", "i", "do", "does",
    "can", "how", "what", "when", "where", "you", "your", "it", "me", "be", "with", "at", "this", "that",
    "will", "if", "so", "we", "us", "have", "has", "there",
}


def stem(tok: str) -> str:
    """Tiny suffix stripper so 'installation' and 'installed' match; used by the offline embedding and fake LLM only."""
    for suf in ("ation", "ing", "ed", "es", "s"):
        if len(tok) > len(suf) + 3 and tok.endswith(suf):
            tok = tok[: -len(suf)]
            break
    return tok[:-1] if tok.endswith("e") and len(tok) > 3 else tok


def tokenize(text: str) -> list[str]:
    return [t for t in (m.group(0).lower() for m in TOKEN_RE.finditer(text)) if t not in STOPWORDS and len(t) > 1]


class HashEmbedding(EmbeddingFunction[Documents]):
    """Deterministic bag-of-words hashing embedding (lexical, 256 dims). Used for tests, CI and offline eval.
    It is NOT semantic; production uses the ONNX MiniLM model (EMBEDDING_PROVIDER=onnx)."""

    DIM = 256

    def __init__(self) -> None:
        pass

    @staticmethod
    def name() -> str:
        return "voicedesk_hash"

    def get_config(self) -> dict:
        return {}

    @staticmethod
    def build_from_config(config: dict) -> "HashEmbedding":
        return HashEmbedding()

    def __call__(self, input: Documents) -> Embeddings:  # noqa: A002 (chroma's signature)
        out = []
        for doc in input:
            vec = [0.0] * self.DIM
            for tok in map(stem, tokenize(doc)):
                h = int(hashlib.md5(tok.encode()).hexdigest(), 16)
                vec[h % self.DIM] += 1.0
            norm = math.sqrt(sum(v * v for v in vec)) or 1.0
            out.append([v / norm for v in vec])
        return out


def chunk_text(text: str, size: int, overlap: int) -> list[str]:
    """Split on paragraph boundaries, then pack paragraphs into ~size-char chunks with character overlap."""
    paras = [p.strip() for p in re.split(r"\n\s*\n", text) if p.strip()]
    chunks: list[str] = []
    cur = ""
    for p in paras:
        if len(p) > size:  # very long paragraph: hard-split on sentences
            sentences = re.split(r"(?<=[.!?।])\s+", p)
        else:
            sentences = [p]
        for sent in sentences:
            if cur and len(cur) + len(sent) + 1 > size:
                chunks.append(cur)
                cur = (cur[-overlap:] + " " + sent) if overlap else sent
            else:
                cur = f"{cur}\n{sent}".strip() if cur else sent
    if cur:
        chunks.append(cur)
    return chunks


@dataclass
class Hit:
    chunk_id: str
    source: str
    text: str
    score: float  # 0..1, higher is more relevant


def extract_text(filename: str, data: bytes) -> str:
    if filename.lower().endswith(".pdf"):
        from pypdf import PdfReader

        reader = PdfReader(io.BytesIO(data))
        return "\n\n".join((page.extract_text() or "") for page in reader.pages)
    return data.decode("utf-8", errors="replace")


class KnowledgeBase:
    COLLECTION = "voicedesk_kb"

    def __init__(self, settings: Settings, embedding_function: Optional[EmbeddingFunction] = None, embedder: Optional[Embedder] = None) -> None:
        self.s = settings
        if settings.chroma_path == ":memory:":
            self.client = chromadb.EphemeralClient(settings=chromadb.Settings(anonymized_telemetry=False, allow_reset=True))
        else:
            self.client = chromadb.PersistentClient(path=settings.chroma_path, settings=chromadb.Settings(anonymized_telemetry=False))
        # Gemini vectors are computed by us (document and query task types differ), so Chroma stores them without an embedding function.
        self.embedder = embedder
        if self.embedder is None and embedding_function is None and settings.embedding_provider == "gemini":
            self.embedder = make_embedder(settings)
        if embedding_function is None and self.embedder is None:
            embedding_function = HashEmbedding() if settings.embedding_provider == "hash" else None
        kwargs = {"embedding_function": embedding_function} if embedding_function is not None else {}
        base = f"{self.COLLECTION}_{self.embedder.name}" if self.embedder is not None else self.COLLECTION  # one collection per model, so models never mix
        # EphemeralClient state is process-global, so in-memory instances get a unique collection name.
        name = f"{base}_{uuid.uuid4().hex[:8]}" if settings.chroma_path == ":memory:" else base
        self.col = self.client.get_or_create_collection(name, metadata={"hnsw:space": "cosine"}, **kwargs)

    def count(self) -> int:
        return self.col.count()

    @property
    def version(self) -> str:
        """Changes whenever the corpus changes; part of the answer-cache key."""
        return f"n{self.col.count()}"

    def ingest(self, source: str, text: str) -> int:
        chunks = chunk_text(text, self.s.chunk_chars, self.s.chunk_overlap)
        if not chunks:
            return 0
        extra = {"embeddings": self.embedder.embed_documents(chunks)} if self.embedder is not None else {}  # embed first: a failed API call keeps the old chunks
        self.delete_source(source)
        ids = [f"{source}::{i}" for i in range(len(chunks))]
        self.col.add(ids=ids, documents=chunks, metadatas=[{"source": source, "idx": i} for i in range(len(chunks))], **extra)
        return len(chunks)

    def delete_source(self, source: str) -> None:
        self.col.delete(where={"source": source})

    def sources(self) -> dict[str, int]:
        got = self.col.get(include=["metadatas"])
        counts: dict[str, int] = {}
        for m in got["metadatas"] or []:
            counts[m["source"]] = counts.get(m["source"], 0) + 1
        return counts

    def query(self, question: str, top_k: Optional[int] = None) -> list[Hit]:
        if self.col.count() == 0:
            return []
        k = min(top_k or self.s.top_k, self.col.count())
        who = {"query_embeddings": [self.embedder.embed_query(question)]} if self.embedder is not None else {"query_texts": [question]}
        res = self.col.query(n_results=k, include=["documents", "metadatas", "distances"], **who)
        hits: list[Hit] = []
        for cid, doc, meta, dist in zip(res["ids"][0], res["documents"][0], res["metadatas"][0], res["distances"][0]):
            hits.append(Hit(chunk_id=cid, source=meta["source"], text=doc, score=max(0.0, 1.0 - float(dist))))
        return hits


def create_knowledge_base(settings: Settings, embedder: Optional[Embedder] = None):
    """The knowledge base the service uses: Chroma (VECTOR_STORE=chroma, default) or PostgreSQL + pgvector (VECTOR_STORE=pgvector).
    Both expose the same methods: ingest, delete_source, sources, query, count and version."""
    if settings.vector_store == "pgvector":
        from .kb_pgvector import PgVectorKnowledgeBase

        return PgVectorKnowledgeBase(settings, embedder)
    if settings.vector_store != "chroma":
        raise ValueError(f"VECTOR_STORE must be 'chroma' or 'pgvector', got {settings.vector_store!r}")
    return KnowledgeBase(settings, embedder=embedder)
