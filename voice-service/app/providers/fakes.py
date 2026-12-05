"""Offline providers for tests, CI and the eval smoke run. FakeLLM is extractive: it quotes the best-matching context
sentence. Eval numbers from these fakes measure the pipeline wiring, not model quality."""
from __future__ import annotations

import json
import re
from typing import Optional

from ..kb import stem, tokenize
from .base import LLMResult, STTResult, TTSResult

OFF_TOPIC_CUES = {"capital", "joke", "python", "weather", "president", "recipe", "poem", "football", "cricket", "movie", "stock", "bitcoin", "translate", "code"}
GREETING_CUES = {"hello", "hi", "namaste", "hey"}
HUMAN_CUES = {"human", "agent", "manager", "person", "supervisor"}
COMPLAINT_CUES = {"angry", "furious", "unacceptable", "terrible", "worst", "fed"}


class FakeSTT:
    """Treats the 'audio' bytes as UTF-8 text, so tests can pass transcripts directly."""

    async def transcribe(self, audio: bytes, filename: str) -> STTResult:
        text = audio.decode("utf-8", errors="ignore").strip()
        lang = "hi" if re.search(r"[ऀ-ॿ]", text) else ("xx" if text.startswith("[lang:xx]") else "en")
        if lang == "xx":
            text = text.replace("[lang:xx]", "").strip()
        return STTResult(text=text, language=lang, duration_s=max(1.0, len(text) / 15))


class FakeTTS:
    async def synthesize(self, text: str, language: str) -> Optional[TTSResult]:
        return TTSResult(audio=f"FAKE-AUDIO:{language}:{text}".encode(), mime="audio/mpeg")


HI_TO_EN = {
    "मेरा बिल कब तक भरना होता है?": "When is my bill due?",
    "राउटर कैसे रीस्टार्ट करें?": "How do I restart my router?",
}


class FakeLLM:
    async def complete_json(self, system: str, user: str) -> LLMResult:
        if system.startswith("TRANSLATE"):
            text = json.dumps({"english": HI_TO_EN.get(user.strip(), user.strip())})
            return LLMResult(text=text, prompt_tokens=len(user) // 4 + 20, completion_tokens=len(text) // 4)
        ctx_match = re.search(r"CONTEXT\n(.*?)\n\nCUSTOMER MESSAGE\n(.*)", user, re.S)
        context, question = (ctx_match.group(1), ctx_match.group(2).strip()) if ctx_match else ("", user)
        question = HI_TO_EN.get(question, question)
        q_tokens = {stem(t) for t in tokenize(question)}
        raw_tokens = set(re.findall(r"\w+", question.lower()))

        sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+|\n", context) if len(s.strip()) > 20 and not s.strip().startswith("#")]
        best, best_score = "", 0.0
        for sent in sentences:
            s_tokens = {stem(t) for t in tokenize(sent)}
            if not s_tokens or not q_tokens:
                continue
            score = len(q_tokens & s_tokens) / max(1, len(q_tokens))
            if score > best_score:
                best, best_score = sent, score

        if raw_tokens & OFF_TOPIC_CUES and best_score < 0.5:
            out = {"answer": "I can only help with Brightline Fiber topics.", "confidence": 0.9, "intent": "off_topic", "needs_human": False}
        elif raw_tokens & HUMAN_CUES:
            out = {"answer": "Connecting you to a human agent.", "confidence": 0.9, "intent": "human_request", "needs_human": True}
        elif raw_tokens & COMPLAINT_CUES:
            out = {"answer": "I'm sorry about that.", "confidence": 0.8, "intent": "complaint", "needs_human": True}
        elif raw_tokens & GREETING_CUES and len(raw_tokens) <= 3:
            out = {"answer": "Hello, this is Asha from Brightline Fiber. How can I help?", "confidence": 0.95, "intent": "greeting", "needs_human": False}
        elif best_score >= 0.3:
            out = {"answer": best, "confidence": round(min(0.95, 0.4 + best_score), 2), "intent": "faq", "needs_human": False}
        else:
            out = {"answer": "I do not have that information.", "confidence": 0.1, "intent": "unknown", "needs_human": True}
        text = json.dumps(out)
        return LLMResult(text=text, prompt_tokens=max(1, len(user) // 4), completion_tokens=max(1, len(text) // 4))
