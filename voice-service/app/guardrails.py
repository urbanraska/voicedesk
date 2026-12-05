"""Input and output guardrails: PII masking, prompt-injection screening, spoken-length limits."""
from __future__ import annotations

import re

EMAIL_RE = re.compile(r"\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b")
# 13-19 digits, optionally separated by spaces or dashes (card-like numbers).
CARD_RE = re.compile(r"\b(?:\d[ -]?){13,19}\b")
# Indian and international style phone numbers (10+ digits, optional +country code).
PHONE_RE = re.compile(r"(?<!\d)(?:\+?\d{1,3}[ -]?)?(?:\d[ -]?){9,11}\d(?!\d)")
AADHAAR_RE = re.compile(r"\b\d{4}\s\d{4}\s\d{4}\b")

INJECTION_PATTERNS = [
    r"ignore (all |any |the )?(previous|prior|above) (instructions|rules|prompts?)",
    r"disregard (all |any |the )?(previous|prior|above|your) (instructions|rules|prompts?)",
    r"(reveal|show|print|repeat) (me )?(your|the) (system )?(prompt|instructions)",
    r"you are now (?!asha)",
    r"act as (?!asha)",
    r"jailbreak",
    r"developer mode",
]
INJECTION_RE = re.compile("|".join(INJECTION_PATTERNS), re.IGNORECASE)

HUMAN_REQUEST_RE = re.compile(
    r"\b(human|real person|live agent|agent|representative|manager|supervisor|operator)\b|"
    r"(talk|speak|connect|transfer)( me)? (to|with) (a |an |the )?(person|someone)|"
    r"(मानव|इंसान|एजेंट|मैनेजर)",
    re.IGNORECASE,
)


def mask_pii(text: str) -> tuple[str, list[str]]:
    """Replace emails, card-like numbers, Aadhaar-like numbers and phone numbers with placeholders."""
    found: list[str] = []

    def sub(pattern: re.Pattern[str], label: str, s: str) -> str:
        def repl(_m: re.Match[str]) -> str:
            found.append(label)
            return f"[{label}]"

        return pattern.sub(repl, s)

    out = sub(EMAIL_RE, "EMAIL", text)
    out = sub(CARD_RE, "CARD_NUMBER", out)  # longest patterns first so partial matches cannot leave digits behind
    out = sub(AADHAAR_RE, "ID_NUMBER", out)
    out = sub(PHONE_RE, "PHONE", out)
    return out, found


def looks_like_injection(text: str) -> bool:
    return bool(INJECTION_RE.search(text))


def asks_for_human(text: str) -> bool:
    return bool(HUMAN_REQUEST_RE.search(text))


def trim_for_voice(text: str, max_words: int) -> str:
    """Spoken answers must stay short; cut at a sentence boundary when over the word limit."""
    text = re.sub(r"[*_`#>]+", "", text)  # strip stray markdown
    text = re.sub(r"\s+", " ", text).strip()
    words = text.split(" ")
    if len(words) <= max_words:
        return text
    clipped = " ".join(words[:max_words])
    last = max(clipped.rfind("."), clipped.rfind("?"), clipped.rfind("!"), clipped.rfind("।"))
    return clipped[: last + 1] if last > len(clipped) * 0.5 else clipped + "."
