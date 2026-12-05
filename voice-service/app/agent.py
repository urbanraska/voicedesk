"""LangGraph agent: guard_input -> retrieve -> answer -> guard_output -> finalize, with early exits for refusals and
escalations. Every node records its own latency; LLM token usage is accumulated in state."""
from __future__ import annotations

import json
import time
from typing import Annotated, Any, Awaitable, Callable, Optional, TypedDict

from langgraph.graph import END, START, StateGraph
from pydantic import ValidationError

from . import guardrails
from .config import Settings
from .kb import Hit, KnowledgeBase
from .prompts import (
    ESCALATION_MESSAGES,
    FALLBACK_ERROR_MESSAGE,
    LANGUAGE_NAMES,
    REFUSAL_MESSAGES,
    RETRY_SUFFIX,
    SYSTEM_PROMPT,
    TRANSLATE_PROMPT,
    USER_TEMPLATE,
)
from .providers.base import LLM
from .schemas import LLMAnswer


def _merge(a: dict, b: dict) -> dict:
    return {**(a or {}), **(b or {})}


def _add(a: dict, b: dict) -> dict:
    out = dict(a or {})
    for k, v in (b or {}).items():
        out[k] = out.get(k, 0) + v
    return out


class AgentState(TypedDict, total=False):
    transcript: str
    language: str
    masked: str
    pii: list[str]
    route: str  # retrieve | refuse | escalate
    hits: list[Hit]
    draft: Optional[LLMAnswer]
    answer: str
    intent: str
    confidence: float
    escalate: bool
    escalation_reason: Optional[str]
    refused: bool
    latency_ms: Annotated[dict, _merge]
    tokens: Annotated[dict, _add]


def timed(name: str, fn: Callable[[AgentState], Awaitable[dict[str, Any]]]):
    async def wrapper(state: AgentState) -> dict[str, Any]:
        t0 = time.perf_counter()
        out = await fn(state)
        out["latency_ms"] = {name: round((time.perf_counter() - t0) * 1000, 2)}
        return out

    return wrapper


def input_policy(transcript: str) -> dict[str, Any]:
    """Shared by every agent framework: mask PII, then decide whether to refuse, escalate or go on to retrieval."""
    masked, pii = guardrails.mask_pii(transcript)
    if guardrails.looks_like_injection(masked):
        return {"masked": masked, "pii": pii, "route": "refuse", "escalation_reason": "prompt_injection"}
    if guardrails.asks_for_human(masked):
        return {"masked": masked, "pii": pii, "route": "escalate", "escalation_reason": "human_requested", "intent": "human_request", "confidence": 1.0}
    return {"masked": masked, "pii": pii, "route": "retrieve"}


def output_policy(settings: Settings, state: "AgentState") -> dict[str, Any]:
    """Shared by every agent framework: decide from the model's draft whether to answer, refuse or escalate."""
    draft = state.get("draft")
    if draft is None:
        return {"escalate": True, "escalation_reason": state.get("escalation_reason") or "invalid_llm_output", "intent": "unknown", "confidence": 0.0}
    if draft.intent == "off_topic":
        return {"refused": True, "route": "refuse", "intent": "off_topic", "confidence": draft.confidence, "escalation_reason": "off_topic"}
    if draft.needs_human or draft.intent in ("human_request",):
        return {"escalate": True, "escalation_reason": "needs_human", "intent": draft.intent, "confidence": draft.confidence}
    if draft.intent == "complaint" and draft.confidence < 0.8:
        return {"escalate": True, "escalation_reason": "complaint", "intent": draft.intent, "confidence": draft.confidence}
    if draft.intent != "greeting" and (not state.get("hits")):
        return {"escalate": True, "escalation_reason": "no_relevant_context", "intent": draft.intent, "confidence": draft.confidence}
    if draft.confidence < settings.escalation_confidence and draft.intent != "greeting":
        return {"escalate": True, "escalation_reason": "low_confidence", "intent": draft.intent, "confidence": draft.confidence}
    text, _ = guardrails.mask_pii(draft.answer)
    text = guardrails.trim_for_voice(text, settings.max_answer_words)
    return {"answer": text, "intent": draft.intent, "confidence": draft.confidence, "escalate": False}


def finalize_state(state: "AgentState") -> dict[str, Any]:
    lang = state.get("language", "en")
    if state.get("route") == "refuse" or state.get("refused"):
        return {"answer": REFUSAL_MESSAGES.get(lang, REFUSAL_MESSAGES["en"]), "refused": True, "escalate": False,
                "intent": state.get("intent") or "off_topic", "confidence": state.get("confidence", 1.0)}
    if state.get("escalate") or state.get("route") == "escalate":
        msgs = FALLBACK_ERROR_MESSAGE if state.get("escalation_reason") in ("invalid_llm_output", "llm_error") else ESCALATION_MESSAGES
        return {"answer": msgs.get(lang, msgs["en"]), "escalate": True, "refused": False}
    return {}


def build_agent(settings: Settings, kb: KnowledgeBase, llm: LLM):
    async def guard_input(state: AgentState) -> dict[str, Any]:
        return input_policy(state["transcript"])

    async def retrieve(state: AgentState) -> dict[str, Any]:
        # The embedding model and the knowledge base are English, so non-English questions are translated for retrieval only.
        query, tokens = state["masked"], {}
        if state.get("language", "en") != "en":
            try:
                res = await llm.complete_json(TRANSLATE_PROMPT, state["masked"])
                query = str(json.loads(res.text).get("english") or query)
                tokens = {"prompt": res.prompt_tokens, "completion": res.completion_tokens}
            except Exception:
                pass  # fall back to the original text
        hits = [h for h in kb.query(query) if h.score >= settings.min_relevance]
        return {"hits": hits, "tokens": tokens}

    async def answer(state: AgentState) -> dict[str, Any]:
        lang = state.get("language", "en")
        hits = state.get("hits", [])
        context = "\n\n".join(f"[{i + 1}] {h.text}" for i, h in enumerate(hits)) or "(no relevant context found)"
        system = SYSTEM_PROMPT.format(max_words=settings.max_answer_words, language_name=LANGUAGE_NAMES.get(lang, "English"))
        user = USER_TEMPLATE.format(context=context, question=state["masked"])

        tokens = {"prompt": 0, "completion": 0}
        last_error = ""
        for attempt in range(2):  # one structured-output retry
            res = await llm.complete_json(system, user + (RETRY_SUFFIX.format(error=last_error) if attempt else ""))
            tokens["prompt"] += res.prompt_tokens
            tokens["completion"] += res.completion_tokens
            try:
                draft = LLMAnswer.model_validate(json.loads(res.text))
                return {"draft": draft, "tokens": tokens}
            except (json.JSONDecodeError, ValidationError) as exc:
                last_error = str(exc).replace("\n", " ")[:200]
        return {"draft": None, "tokens": tokens, "escalation_reason": "invalid_llm_output"}

    async def guard_output(state: AgentState) -> dict[str, Any]:
        return output_policy(settings, state)

    async def finalize(state: AgentState) -> dict[str, Any]:
        return finalize_state(state)

    def after_guard_input(state: AgentState) -> str:
        return {"retrieve": "retrieve", "refuse": "finalize", "escalate": "finalize"}[state["route"]]

    g = StateGraph(AgentState)
    g.add_node("guard_input", timed("guard_input", guard_input))
    g.add_node("retrieve", timed("retrieve", retrieve))
    g.add_node("answer", timed("answer", answer))
    g.add_node("guard_output", timed("guard_output", guard_output))
    g.add_node("finalize", timed("finalize", finalize))
    g.add_edge(START, "guard_input")
    g.add_conditional_edges("guard_input", after_guard_input, {"retrieve": "retrieve", "finalize": "finalize"})
    g.add_edge("retrieve", "answer")
    g.add_edge("answer", "guard_output")
    g.add_edge("guard_output", "finalize")
    g.add_edge("finalize", END)
    return g.compile()
