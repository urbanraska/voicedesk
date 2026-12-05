"""Google Agent Development Kit (ADK) version of the support agent.

Same contract as the LangGraph agent in agent.py: `await agent.ainvoke({"transcript", "language"})` returns the final state.
The input/output policies (PII masking, injection and human-request checks, escalation rules) are the SAME functions, so the
two frameworks differ only in HOW the answer is produced:

  LangGraph : fixed graph  guard_input -> retrieve -> answer -> guard_output -> finalize
  ADK       : a tool-calling LlmAgent decides to call search_knowledge_base / escalate_to_human, then returns the JSON answer;
              guard_input runs before it and guard_output after it, in plain code, so safety never depends on the model.
"""
from __future__ import annotations

import asyncio
import json
import time
import uuid
from typing import Any, Optional

from google.adk.agents import LlmAgent
from google.adk.runners import Runner
from google.adk.sessions import InMemorySessionService
from google.genai import types
from pydantic import ValidationError

from .agent import AgentState, finalize_state, input_policy, output_policy
from .config import Settings
from .kb import KnowledgeBase
from .prompts import ADK_TOOL_RULES, LANGUAGE_NAMES, RETRY_SUFFIX, SYSTEM_PROMPT
from .schemas import LLMAnswer

APP_NAME = "voicedesk"
RUN_TIMEOUT_S = 30.0


class _Run:
    """Per-call scratch space the tools write into (the agent object itself is rebuilt per call, so calls never share state)."""

    def __init__(self) -> None:
        self.hits: list = []
        self.retrieve_ms = 0.0
        self.escalate_reason: Optional[str] = None


def build_adk_agent(settings: Settings, kb: KnowledgeBase, model: Any):
    """`model` is a Gemini model name (ADK resolves it) or any ADK BaseLlm instance (tests pass a scripted one)."""

    async def ainvoke(state: AgentState) -> dict[str, Any]:
        st: dict[str, Any] = dict(state)
        lat: dict[str, float] = {}
        tokens = {"prompt": 0, "completion": 0}

        t0 = time.perf_counter()
        st.update(input_policy(state["transcript"]))
        lat["guard_input"] = round((time.perf_counter() - t0) * 1000, 2)
        if st["route"] != "retrieve":
            st.update(finalize_state(st))
            st["latency_ms"], st["tokens"] = lat, tokens
            return st

        run = _Run()

        def search_knowledge_base(query: str) -> dict:
            """Search the Brightline Fiber support documents and return the most relevant passages.

            Args:
                query: the customer's question, written in English.

            Returns:
                A dict with "passages": a list of {"n", "source", "text"}; empty when nothing relevant exists.
            """
            t = time.perf_counter()
            hits = [h for h in kb.query(query) if h.score >= settings.min_relevance]
            run.hits = hits
            run.retrieve_ms += (time.perf_counter() - t) * 1000
            return {"passages": [{"n": i + 1, "source": h.source, "text": h.text} for i, h in enumerate(hits)]}

        def escalate_to_human(reason: str) -> dict:
            """Hand the conversation to a human agent. Use when the customer asks for a person, is upset, or reports a safety issue.

            Args:
                reason: one short phrase explaining why.

            Returns:
                A confirmation dict.
            """
            run.escalate_reason = reason[:120]
            return {"status": "escalation_requested"}

        lang = state.get("language", "en")
        system = SYSTEM_PROMPT.format(max_words=settings.max_answer_words, language_name=LANGUAGE_NAMES.get(lang, "English")) + ADK_TOOL_RULES
        agent = LlmAgent(
            name="asha_support_agent",
            model=model,
            description="Brightline Fiber voice support agent.",
            instruction=lambda _ctx: system,  # a callable skips ADK's {placeholder} templating, which would choke on the JSON braces
            tools=[search_knowledge_base, escalate_to_human],
            generate_content_config=types.GenerateContentConfig(temperature=0.2, max_output_tokens=500),
        )
        sessions = InMemorySessionService()
        runner = Runner(app_name=APP_NAME, agent=agent, session_service=sessions, auto_create_session=True)
        sid, uid = uuid.uuid4().hex, "caller"

        async def say(text: str) -> str:
            final = ""
            msg = types.Content(role="user", parts=[types.Part(text=text)])
            async for ev in runner.run_async(user_id=uid, session_id=sid, new_message=msg):
                um = getattr(ev, "usage_metadata", None)
                if um:
                    tokens["prompt"] += getattr(um, "prompt_token_count", 0) or 0
                    tokens["completion"] += getattr(um, "candidates_token_count", 0) or 0
                if ev.is_final_response() and ev.content and ev.content.parts:
                    final = "".join(p.text or "" for p in ev.content.parts if getattr(p, "text", None))
            return final

        draft: Optional[LLMAnswer] = None
        t1 = time.perf_counter()
        try:
            text = st["masked"]
            last_error = ""
            for attempt in range(2):  # one structured-output retry, same as the LangGraph path
                raw = await asyncio.wait_for(say(text if attempt == 0 else RETRY_SUFFIX.format(error=last_error)), RUN_TIMEOUT_S)
                try:
                    draft = LLMAnswer.model_validate(json.loads(_strip_fence(raw)))
                    break
                except (json.JSONDecodeError, ValidationError) as exc:
                    last_error = str(exc).replace("\n", " ")[:200]
        finally:
            await runner.close()
        total_ms = (time.perf_counter() - t1) * 1000
        lat["retrieve"] = round(run.retrieve_ms, 2)
        lat["answer"] = round(max(0.0, total_ms - run.retrieve_ms), 2)

        if draft is not None and run.escalate_reason:
            draft = draft.model_copy(update={"needs_human": True})
        st.update({"hits": run.hits, "draft": draft})
        if draft is None:
            st["escalation_reason"] = "invalid_llm_output"
        t2 = time.perf_counter()
        st.update(output_policy(settings, st))
        st.update(finalize_state(st))
        lat["guard_output"] = round((time.perf_counter() - t2) * 1000, 2)
        st["latency_ms"], st["tokens"] = lat, tokens
        return st

    return _Agent(ainvoke)


def _strip_fence(raw: str) -> str:
    """Gemini sometimes wraps JSON in a ```json fence even when told not to."""
    s = raw.strip()
    if s.startswith("```"):
        s = s.strip("`")
        s = s[4:] if s.lower().startswith("json") else s
    return s.strip()


class _Agent:
    def __init__(self, fn) -> None:
        self._fn = fn

    async def ainvoke(self, state: AgentState) -> dict[str, Any]:
        return await self._fn(state)
