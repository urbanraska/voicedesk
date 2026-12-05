"""Scripted ADK model for offline tests and the mock-mode eval. It plays the part Gemini plays in production, so the REAL ADK
runner, tool dispatch and event loop execute; only the model's decisions are scripted:
  turn 1: ask ADK to call search_knowledge_base(query=<question in English>)
  turn 2: read the tool's passages, answer with the same extractive FakeLLM the LangGraph tests use."""
from __future__ import annotations

import json
from typing import AsyncGenerator

from google.adk.models import BaseLlm, LlmRequest, LlmResponse
from google.genai import types

from ..prompts import USER_TEMPLATE
from .fakes import HI_TO_EN, FakeLLM


class ScriptedAdkModel(BaseLlm):
    model: str = "scripted-fake"

    @classmethod
    def supported_models(cls) -> list[str]:
        return ["scripted-fake"]

    async def generate_content_async(self, llm_request: LlmRequest, stream: bool = False) -> AsyncGenerator[LlmResponse, None]:
        question, passages, answered_tool = "", [], False
        for content in llm_request.contents or []:
            for part in content.parts or []:
                if content.role == "user" and part.text and not question:
                    question = part.text
                if part.function_response and part.function_response.name == "search_knowledge_base":
                    answered_tool = True
                    passages = (part.function_response.response or {}).get("passages", [])

        usage = types.GenerateContentResponseUsageMetadata(prompt_token_count=max(1, len(question) // 4 + 40), candidates_token_count=20)
        if not answered_tool:
            call = types.FunctionCall(name="search_knowledge_base", args={"query": HI_TO_EN.get(question.strip(), question)})
            yield LlmResponse(content=types.Content(role="model", parts=[types.Part(function_call=call)]), usage_metadata=usage)
            return
        context = "\n\n".join(f"[{p['n']}] {p['text']}" for p in passages) or "(no relevant context found)"
        res = await FakeLLM().complete_json("ANSWER", USER_TEMPLATE.format(context=context, question=question))
        yield LlmResponse(content=types.Content(role="model", parts=[types.Part(text=res.text)]),
                          usage_metadata=types.GenerateContentResponseUsageMetadata(prompt_token_count=res.prompt_tokens, candidates_token_count=res.completion_tokens))
