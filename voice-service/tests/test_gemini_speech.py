"""Gemini speech-to-text and text-to-speech with fake SDK clients (no key needed), plus the provider selection rules."""
import io
import json
import wave
from types import SimpleNamespace

import pytest

from app.main import build_stt, build_tts
from app.providers.base import TTSResult
from app.providers.gemini_speech import FallbackTTS, GeminiSTT, GeminiTTS, audio_mime_for, pcm_to_wav
from tests.conftest import make_settings


class FakeClient:
    def __init__(self, response=None, error=None):
        self.calls, self.response, self.error = [], response, error
        self.aio = SimpleNamespace(models=SimpleNamespace(generate_content=self._gen))

    async def _gen(self, model, contents, config):
        self.calls.append({"model": model, "contents": contents, "config": config})
        if self.error:
            raise self.error
        return self.response


def stt_response(text, language, audio_tokens=0):
    usage = SimpleNamespace(prompt_tokens_details=[SimpleNamespace(modality="MediaModality.AUDIO", token_count=audio_tokens),
                                                   SimpleNamespace(modality="MediaModality.TEXT", token_count=90)])
    return SimpleNamespace(text=json.dumps({"text": text, "language": language}), usage_metadata=usage)


async def test_gemini_stt_returns_text_language_and_duration():
    client = FakeClient(stt_response("How much is the Plus plan?", "en", audio_tokens=100))
    out = await GeminiSTT(make_settings(gemini_model="m-test"), client).transcribe(b"\x00\x01", "rec.webm")
    assert (out.text, out.language, out.duration_s) == ("How much is the Plus plan?", "en", 4.0)  # 100 tokens / 25 per second
    call = client.calls[0]
    assert call["model"] == "m-test" and call["config"].response_mime_type == "application/json"
    part = call["contents"][0]
    assert part.inline_data.mime_type == "audio/webm" and part.inline_data.data == b"\x00\x01"
    assert "only transcribe" in call["contents"][1]


async def test_gemini_stt_hindi_and_stt_model_override():
    client = FakeClient(stt_response("मेरा बिल कब तक भरना होता है?", "HI", 50))
    out = await GeminiSTT(make_settings(gemini_stt_model="other-model"), client).transcribe(b"x", "a.ogg")
    assert out.language == "hi" and client.calls[0]["model"] == "other-model"
    assert client.calls[0]["contents"][0].inline_data.mime_type == "audio/ogg"


async def test_gemini_stt_survives_invalid_json_and_missing_usage():
    bad = SimpleNamespace(text='{"text": "cut off', usage_metadata=None)
    out = await GeminiSTT(make_settings(), FakeClient(bad)).transcribe(b"x", "a.webm")
    assert out.text == "" and out.language == "en" and out.duration_s == 0.0


def test_tts_client_asks_for_the_v1beta_api(monkeypatch):
    seen = []
    monkeypatch.setattr("app.providers.gemini_speech._client", lambda v=None: seen.append(v) or object())
    GeminiTTS(make_settings())
    GeminiSTT(make_settings())
    assert seen == ["v1beta", None]


async def test_gemini_stt_accepts_fenced_json_and_plain_text_but_not_cut_off_json():
    for raw, want in (('```json\n{"text": "hello there", "language": "en"}\n```', "hello there"), ("hello there", "hello there"), ('{"text": "cut of', "")):
        client = FakeClient(SimpleNamespace(text=raw, usage_metadata=None))
        assert (await GeminiSTT(make_settings(), client).transcribe(b"x", "a.webm")).text == want


async def test_gemini_stt_sends_a_schema_and_a_roomy_token_limit():
    client = FakeClient(stt_response("hi", "en", 25))
    await GeminiSTT(make_settings(), client).transcribe(b"x", "a.webm")
    cfg = client.calls[0]["config"]
    assert cfg.max_output_tokens >= 1000 and cfg.response_schema is not None


def test_audio_mime_follows_the_file_extension():
    assert audio_mime_for("a.webm") == "audio/webm" and audio_mime_for("x.M4A") == "audio/mp4" and audio_mime_for("noext") == "audio/webm"


def test_pcm_is_wrapped_in_a_valid_wav():
    pcm = b"\x01\x00" * 2400  # 0.1 s at 24 kHz, 16-bit mono
    with wave.open(io.BytesIO(pcm_to_wav(pcm)), "rb") as w:
        assert (w.getframerate(), w.getnchannels(), w.getsampwidth(), w.getnframes()) == (24000, 1, 2, 2400)


async def test_gemini_tts_requests_audio_with_the_configured_voice():
    pcm = b"\x02\x00" * 100
    part = SimpleNamespace(inline_data=SimpleNamespace(data=pcm))
    client = FakeClient(SimpleNamespace(candidates=[SimpleNamespace(content=SimpleNamespace(parts=[part]))]))
    out = await GeminiTTS(make_settings(gemini_tts_model="tts-test", gemini_tts_voice="Puck"), client).synthesize("Hello there", "en")
    call = client.calls[0]
    assert out.mime == "audio/wav" and out.audio[:4] == b"RIFF" and call["model"] == "tts-test"
    assert call["config"].response_modalities == ["AUDIO"]
    assert call["config"].speech_config.voice_config.prebuilt_voice_config.voice_name == "Puck"
    assert "Hello there" in call["contents"]


class Voice:
    def __init__(self, result=None, error=None):
        self.result, self.error, self.calls = result, error, 0

    async def synthesize(self, text, language):
        self.calls += 1
        if self.error:
            raise self.error
        return self.result


async def test_fallback_tts_uses_the_backup_on_error_or_empty_audio():
    good = TTSResult(b"mp3", "audio/mpeg")
    for primary in (Voice(error=RuntimeError("429")), Voice(result=None)):
        backup = Voice(good)
        assert await FallbackTTS(primary, backup).synthesize("hi", "en") is good and backup.calls == 1
    ok = Voice(TTSResult(b"wav", "audio/wav"))
    backup = Voice(good)
    assert (await FallbackTTS(ok, backup).synthesize("hi", "en")).mime == "audio/wav" and backup.calls == 0
    assert await FallbackTTS(Voice(error=RuntimeError("x")), None).synthesize("hi", "en") is None


def test_stt_provider_selection(monkeypatch):
    class Stub:
        def __init__(self, *a, **k): ...

    monkeypatch.setattr("app.providers.gemini_speech._client", lambda *a, **k: object())
    assert type(build_stt(make_settings(stt_provider="auto", llm_provider="gemini"))).__name__ == "GeminiSTT"
    assert type(build_stt(make_settings(stt_provider="gemini", llm_provider="groq"))).__name__ == "GeminiSTT"
    assert type(build_stt(make_settings(stt_provider="auto", llm_provider="groq", groq_api_key=""))).__name__ == "NoSTT"
    assert type(build_stt(make_settings(stt_provider="none", llm_provider="gemini"))).__name__ == "NoSTT"


def test_tts_provider_selection(monkeypatch):
    monkeypatch.setattr("app.providers.gemini_speech._client", lambda *a, **k: object())
    t = build_tts(make_settings(tts_provider="auto", llm_provider="gemini"))
    assert type(t).__name__ == "FallbackTTS" and type(t.backup).__name__ == "EdgeTTS"
    assert build_tts(make_settings(tts_provider="gemini", tts_fallback_edge=False)).backup is None
    assert type(build_tts(make_settings(tts_provider="auto", llm_provider="groq"))).__name__ == "EdgeTTS"
    with pytest.raises(ValueError):
        build_tts(make_settings(tts_provider="polly"))
