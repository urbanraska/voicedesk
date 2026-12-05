"""Answer cache: Redis when REDIS_URL is set, otherwise a small in-process TTL dict."""
from __future__ import annotations

import hashlib
import json
import time
from typing import Any, Optional


def cache_key(text: str, language: str, kb_version: str, prompt_version: str) -> str:
    norm = " ".join(text.lower().split())
    return "vd:ans:" + hashlib.sha256(f"{norm}|{language}|{kb_version}|{prompt_version}".encode()).hexdigest()


class AnswerCache:
    def __init__(self, redis_url: str, ttl_s: int) -> None:
        self.ttl = ttl_s
        self._mem: dict[str, tuple[float, str]] = {}
        self._redis = None
        if redis_url:
            import redis.asyncio as redis

            self._redis = redis.from_url(redis_url, decode_responses=True)

    async def get(self, key: str) -> Optional[dict[str, Any]]:
        if self._redis is not None:
            try:
                raw = await self._redis.get(key)
                return json.loads(raw) if raw else None
            except Exception:
                return None  # a cache outage must never break a call
        hit = self._mem.get(key)
        if hit and hit[0] > time.time():
            return json.loads(hit[1])
        return None

    async def set(self, key: str, value: dict[str, Any]) -> None:
        payload = json.dumps(value)
        if self._redis is not None:
            try:
                await self._redis.set(key, payload, ex=self.ttl)
            except Exception:
                pass
            return
        if len(self._mem) > 2000:
            self._mem.clear()
        self._mem[key] = (time.time() + self.ttl, payload)

    async def close(self) -> None:
        if self._redis is not None:
            await self._redis.aclose()
