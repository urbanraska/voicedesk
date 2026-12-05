"""Gemini LLM via the google-genai SDK. Works with a Google AI Studio key (GOOGLE_API_KEY) or on Vertex AI
(GOOGLE_GENAI_USE_VERTEXAI=true, GOOGLE_CLOUD_PROJECT, GOOGLE_CLOUD_LOCATION), where Cloud Run's service account
is the credential and no key is stored anywhere."""
from __future__ import annotations

from ..config import Settings
from .base import LLMResult


class GeminiLLM:
    def __init__(self, settings: Settings, client=None) -> None:
        self.s = settings
        if client is None:
            from google import genai

            client = genai.Client()  # reads GOOGLE_API_KEY, or the Vertex AI variables above
        self.client = client

    async def complete_json(self, system: str, user: str) -> LLMResult:
        from google.genai import types

        res = await self.client.aio.models.generate_content(
            model=self.s.gemini_model,
            contents=user,
            config=types.GenerateContentConfig(
                system_instruction=system,
                response_mime_type="application/json",
                temperature=0.2,
                max_output_tokens=400,
            ),
        )
        usage = getattr(res, "usage_metadata", None)
        return LLMResult(
            text=res.text or "",
            prompt_tokens=getattr(usage, "prompt_token_count", 0) or 0,
            completion_tokens=getattr(usage, "candidates_token_count", 0) or 0,
        )
