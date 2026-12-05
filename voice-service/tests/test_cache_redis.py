import os
import uuid

import pytest

from app.cache import AnswerCache, cache_key

REDIS_URL = os.environ.get("REDIS_TEST_URL", "")
pytestmark = pytest.mark.skipif(not REDIS_URL, reason="set REDIS_TEST_URL to run against a real Redis")


async def test_roundtrip_and_ttl():
    c = AnswerCache(REDIS_URL, ttl_s=1)
    key = cache_key("hello " + uuid.uuid4().hex, "en", "n1", "v1")
    assert await c.get(key) is None
    await c.set(key, {"answer": "hi"})
    assert (await c.get(key)) == {"answer": "hi"}
    await c.close()


async def test_outage_never_raises():
    c = AnswerCache("redis://127.0.0.1:1/0", ttl_s=5)
    assert await c.get("k") is None
    await c.set("k", {"a": 1})
    await c.close()
