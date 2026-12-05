import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from tests.conftest import KB_FILE, make_settings

AUTH = {"Authorization": "Bearer test-token"}


@pytest.fixture
def client():
    with TestClient(create_app(make_settings())) as c:
        c.post("/v1/kb/ingest", headers=AUTH, files={"file": ("brightline_support.md", KB_FILE.read_bytes(), "text/markdown")})
        yield c


def test_health_is_public(client):
    assert client.get("/healthz").json()["status"] == "ok"


def test_protected_routes_require_the_token(client):
    assert client.post("/v1/turn-text", json={"text": "hi"}).status_code == 401
    assert client.post("/v1/turn-text", json={"text": "hi"}, headers={"Authorization": "Bearer nope"}).status_code == 401


def test_unconfigured_token_fails_closed():
    with TestClient(create_app(make_settings(service_token=""))) as c:
        assert c.post("/v1/turn-text", json={"text": "hi"}, headers=AUTH).status_code == 503


def test_text_turn_returns_full_result(client):
    r = client.post("/v1/turn-text", headers=AUTH, json={"text": "How much is the Plus plan?", "with_audio": True})
    body = r.json()
    assert r.status_code == 200 and "799" in body["answer"] and body["audio_b64"] and body["cost_usd"]["total"] > 0


def test_text_turn_validates_input(client):
    assert client.post("/v1/turn-text", headers=AUTH, json={"text": ""}).status_code == 422


def test_audio_turn(client):
    r = client.post("/v1/turn", headers=AUTH, files={"audio": ("a.webm", b"What does the red LOS light mean?", "audio/webm")}, data={"with_audio": "false"})
    assert r.status_code == 200 and "fibre" in r.json()["answer"].lower()


def test_empty_audio_rejected(client):
    assert client.post("/v1/turn", headers=AUTH, files={"audio": ("a.webm", b"", "audio/webm")}).status_code == 400


def test_kb_ingest_validates_type_and_lists_sources(client):
    bad = client.post("/v1/kb/ingest", headers=AUTH, files={"file": ("x.exe", b"abc", "application/octet-stream")})
    assert bad.status_code == 415
    ok = client.post("/v1/kb/ingest", headers=AUTH, files={"file": ("promo.txt", b"Free router upgrade for Max plan customers this month only.", "text/plain")})
    assert ok.status_code == 200 and ok.json()["chunks"] >= 1
    assert "promo.txt" in client.get("/v1/kb", headers=AUTH).json()["sources"]
    assert client.delete("/v1/kb/promo.txt", headers=AUTH).status_code == 200
    assert "promo.txt" not in client.get("/v1/kb", headers=AUTH).json()["sources"]
