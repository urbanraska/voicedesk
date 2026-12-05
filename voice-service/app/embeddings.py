"""Embedding models behind one small interface, so a vector store does not care which model produced the vectors.

  gemini : gemini-embedding-001 through the google-genai SDK (AI Studio key, or Vertex AI with the service account)
  onnx   : Chroma's bundled MiniLM model, runs locally (downloads about 80 MB once)
  hash   : deterministic bag-of-words hashing, lexical only, for tests, CI and offline evaluation

Each embedder has a `name` that includes its dimension (for example "gemini_768"). Stores put the name in their collection or
table name, so vectors from two different models can never be mixed in one index.
"""
from __future__ import annotations

import logging
import math
import time
from typing import Any, Callable, Optional, Protocol

from .config import Settings

log = logging.getLogger("voice.embeddings")


class Embedder(Protocol):
    name: str
    dim: int

    def embed_documents(self, texts: list[str]) -> list[list[float]]: ...

    def embed_query(self, text: str) -> list[float]: ...


def _normalize(vec: list[float]) -> list[float]:
    norm = math.sqrt(sum(v * v for v in vec)) or 1.0
    return [v / norm for v in vec]


class HashEmbedder:
    def __init__(self) -> None:
        from .kb import HashEmbedding  # imported here because kb.py imports this module

        self._fn = HashEmbedding()
        self.dim = HashEmbedding.DIM
        self.name = f"hash_{self.dim}"

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        return [list(map(float, v)) for v in self._fn(texts)]

    def embed_query(self, text: str) -> list[float]:
        return self.embed_documents([text])[0]


class OnnxEmbedder:
    DIM = 384

    def __init__(self) -> None:
        from chromadb.utils.embedding_functions import ONNXMiniLM_L6_V2

        self._fn = ONNXMiniLM_L6_V2()
        self.dim = self.DIM
        self.name = f"onnx_{self.dim}"

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        return [list(map(float, v)) for v in self._fn(texts)]

    def embed_query(self, text: str) -> list[float]:
        return self.embed_documents([text])[0]


class GeminiEmbedder:
    """gemini-embedding-001. Documents and queries use different task types, which is what the model is tuned for.

    The model returns 3072 numbers by default; `output_dimensionality` shortens that. 768 is used here because a pgvector HNSW
    index supports at most 2000 dimensions. Shortened vectors are not unit length, so they are normalised here.
    """

    BATCH = 50  # texts per request
    RETRIES = 3

    def __init__(self, model: str, dim: int, client: Any = None, sleep: Callable[[float], None] = time.sleep) -> None:
        if client is None:
            from google import genai

            client = genai.Client()  # reads GOOGLE_API_KEY, or the Vertex AI variables
        self.client, self.model, self.dim, self._sleep = client, model, dim, sleep
        self.name = f"gemini_{dim}"

    def _call(self, batch: list[str], task_type: str):
        from google.genai import types

        cfg = types.EmbedContentConfig(task_type=task_type, output_dimensionality=self.dim)
        for attempt in range(self.RETRIES + 1):
            try:
                return self.client.models.embed_content(model=self.model, contents=batch, config=cfg)
            except Exception as exc:  # rate limits on the free tier are the expected failure; anything else is re-raised
                limited = getattr(exc, "code", None) == 429 or "RESOURCE_EXHAUSTED" in str(exc) or "429" in str(exc)
                if not limited or attempt == self.RETRIES:
                    raise
                wait = 2.0 * (2**attempt)
                log.warning("embedding_rate_limited", extra={"retry_in_s": wait, "attempt": attempt + 1})
                self._sleep(wait)

    def _embed(self, texts: list[str], task_type: str) -> list[list[float]]:
        out: list[list[float]] = []
        for i in range(0, len(texts), self.BATCH):
            res = self._call(texts[i : i + self.BATCH], task_type)
            out.extend(_normalize(list(e.values)) for e in (res.embeddings or []))
        if len(out) != len(texts):
            raise RuntimeError(f"embedding model returned {len(out)} vectors for {len(texts)} texts")
        if out and len(out[0]) != self.dim:
            raise RuntimeError(f"embedding model returned {len(out[0])} dimensions, expected {self.dim}")
        return out

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        return self._embed(texts, "RETRIEVAL_DOCUMENT")

    def embed_query(self, text: str) -> list[float]:
        return self._embed([text], "RETRIEVAL_QUERY")[0]


def make_embedder(settings: Settings) -> Embedder:
    if settings.embedding_provider == "gemini":
        return GeminiEmbedder(settings.embedding_model, settings.embedding_dim)
    if settings.embedding_provider == "hash":
        return HashEmbedder()
    return OnnxEmbedder()
