"""Knowledge base on PostgreSQL + pgvector (Cloud SQL for PostgreSQL on Google Cloud). Same methods as kb.KnowledgeBase.

Chunks and their vectors live in one table per embedding model, inside their own schema (default "kb"):

    kb.kb_chunks_gemini_768   (chunk_id, source, idx, content, embedding vector(768))

A separate schema keeps this away from the tables Prisma manages for the api. One table per model means a model change never
meets old vectors of another size: a new table is created and the documents are simply ingested again.
Search is cosine similarity (pgvector's <=> operator is cosine distance, so score = 1 - distance), the same scale as the Chroma store.
"""
from __future__ import annotations

import logging
from contextlib import contextmanager
from typing import Iterator, Optional

import psycopg
from psycopg import sql

from .config import Settings
from .embeddings import Embedder, make_embedder
from .kb import Hit, chunk_text

log = logging.getLogger("voice.kb.pgvector")
HNSW_MAX_DIM = 2000  # pgvector's limit for an HNSW index on the `vector` type


def _literal(vec: list[float]) -> str:
    return "[" + ",".join(f"{x:.8g}" for x in vec) + "]"


class PgVectorKnowledgeBase:
    def __init__(self, settings: Settings, embedder: Optional[Embedder] = None) -> None:
        if not settings.kb_database_url:
            raise RuntimeError("KB_DATABASE_URL is required when VECTOR_STORE=pgvector (e.g. postgresql://user:pass@localhost:5432/voicedesk)")
        self.s = settings
        self.embedder = embedder or make_embedder(settings)
        self.dsn = settings.kb_database_url
        self.schema = sql.Identifier(settings.kb_schema)
        self.table_name = f"kb_chunks_{self.embedder.name}"
        self.table = sql.Identifier(settings.kb_schema, self.table_name)
        self._init_schema()

    @contextmanager
    def _conn(self) -> Iterator[psycopg.Connection]:
        with psycopg.connect(self.dsn, autocommit=True) as conn:
            yield conn

    def _init_schema(self) -> None:
        dim = int(self.embedder.dim)
        with self._conn() as conn:
            try:
                conn.execute("CREATE EXTENSION IF NOT EXISTS vector")
            except psycopg.errors.InsufficientPrivilege:
                if not conn.execute("SELECT 1 FROM pg_extension WHERE extname = 'vector'").fetchone():
                    raise RuntimeError("the pgvector extension is not installed and this database user may not create it: run `CREATE EXTENSION vector;` as an admin")
            conn.execute(sql.SQL("CREATE SCHEMA IF NOT EXISTS {}").format(self.schema))
            conn.execute(
                sql.SQL(
                    "CREATE TABLE IF NOT EXISTS {t} (chunk_id text PRIMARY KEY, source text NOT NULL, idx integer NOT NULL, "
                    "content text NOT NULL, embedding vector({d}) NOT NULL)"
                ).format(t=self.table, d=sql.SQL(str(dim)))
            )
            conn.execute(
                sql.SQL("CREATE INDEX IF NOT EXISTS {i} ON {t} (source)").format(i=sql.Identifier(f"{self.table_name}_source_idx"), t=self.table)
            )
            if dim <= HNSW_MAX_DIM:
                conn.execute(
                    sql.SQL("CREATE INDEX IF NOT EXISTS {i} ON {t} USING hnsw (embedding vector_cosine_ops)").format(
                        i=sql.Identifier(f"{self.table_name}_hnsw_idx"), t=self.table
                    )
                )
            else:
                log.warning("no_hnsw_index", extra={"dim": dim, "reason": f"pgvector HNSW supports at most {HNSW_MAX_DIM} dimensions; searches scan every row"})

    def count(self) -> int:
        with self._conn() as conn:
            return int(conn.execute(sql.SQL("SELECT count(*) FROM {}").format(self.table)).fetchone()[0])

    @property
    def version(self) -> str:
        """Changes whenever the corpus changes; part of the answer-cache key."""
        return f"n{self.count()}"

    def ingest(self, source: str, text: str) -> int:
        chunks = chunk_text(text, self.s.chunk_chars, self.s.chunk_overlap)
        if not chunks:
            return 0
        vectors = self.embedder.embed_documents(chunks)  # embed first: if the model call fails, the old chunks stay in place
        rows = [(f"{source}::{i}", source, i, c, _literal(v)) for i, (c, v) in enumerate(zip(chunks, vectors))]
        with self._conn() as conn, conn.transaction():
            conn.execute(sql.SQL("DELETE FROM {} WHERE source = %s").format(self.table), (source,))
            with conn.cursor() as cur:
                cur.executemany(
                    sql.SQL("INSERT INTO {} (chunk_id, source, idx, content, embedding) VALUES (%s, %s, %s, %s, %s::vector)").format(self.table), rows
                )
        return len(chunks)

    def delete_source(self, source: str) -> None:
        with self._conn() as conn:
            conn.execute(sql.SQL("DELETE FROM {} WHERE source = %s").format(self.table), (source,))

    def sources(self) -> dict[str, int]:
        with self._conn() as conn:
            rows = conn.execute(sql.SQL("SELECT source, count(*) FROM {} GROUP BY source").format(self.table)).fetchall()
        return {src: int(n) for src, n in rows}

    def query(self, question: str, top_k: Optional[int] = None) -> list[Hit]:
        k = top_k or self.s.top_k
        qv = _literal(self.embedder.embed_query(question))
        stmt = sql.SQL(
            "SELECT chunk_id, source, content, 1 - (embedding <=> %s::vector) AS score FROM {} ORDER BY embedding <=> %s::vector LIMIT %s"
        ).format(self.table)
        with self._conn() as conn:
            rows = conn.execute(stmt, (qv, qv, k)).fetchall()
        return [Hit(chunk_id=cid, source=src, text=content, score=max(0.0, float(score))) for cid, src, content, score in rows]
