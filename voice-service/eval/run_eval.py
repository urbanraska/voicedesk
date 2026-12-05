"""Evaluation harness: golden set -> pipeline -> metrics table.

  python -m eval.run_eval --mode mock            # offline pipeline smoke eval (CI)
  python -m eval.run_eval --mode live            # real models: Gemini (GOOGLE_API_KEY, or Vertex AI variables) by default
  python -m eval.run_eval --mode live --agent langgraph --out eval/results/langgraph   # compare frameworks
  python -m eval.run_eval --mode live --embedding gemini --vector-store pgvector --delay 6 --out eval/results/gemini_pgvector
  # --delay 6 spaces the cases out so the free Gemini tier (about 10-15 requests a minute) does not rate-limit the run
Outputs eval/results/latest.json and latest.md. Optionally POSTs the summary to the api for the dashboard.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import statistics
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent

JUDGE_PROMPT = (
    "You grade a phone-support answer. Given the QUESTION, a REFERENCE answer and the CANDIDATE answer, decide whether the "
    "CANDIDATE conveys the same key facts as the REFERENCE without contradicting it. Ignore wording and length. "
    'Return ONLY JSON: {"correct": boolean, "reason": string}.'
)


def percentile(values: list[float], p: float) -> float:
    if not values:
        return 0.0
    s = sorted(values)
    k = (len(s) - 1) * p
    lo, hi = int(k), min(int(k) + 1, len(s) - 1)
    return round(s[lo] + (s[hi] - s[lo]) * (k - lo), 2)


async def judge(case: dict, answer: str, mode: str, llm) -> bool:
    if mode == "mock" or llm is None:  # deterministic keyword judge
        low = answer.lower()
        return all(m.lower() in low for m in case["must_include"])
    res = await llm.complete_json(JUDGE_PROMPT, f"QUESTION: {case['question']}\nREFERENCE: {case['reference']}\nCANDIDATE: {answer}")
    try:
        return bool(json.loads(res.text).get("correct"))
    except Exception:
        return False


async def run(mode: str, golden: Path, kb_path: Path, out_dir: Path, agent: str = "", delay: float = 0.0, vector_store: str = "", embedding: str = "") -> dict:
    os.environ["PROVIDER_MODE"] = mode
    if agent:
        os.environ["AGENT_FRAMEWORK"] = agent
    if vector_store:
        os.environ["VECTOR_STORE"] = vector_store
    if embedding:
        os.environ["EMBEDDING_PROVIDER"] = embedding
    os.environ["CHROMA_PATH"] = ":memory:"
    os.environ.setdefault("EMBEDDING_PROVIDER", "hash" if mode == "mock" else "onnx")
    if mode == "mock":  # lexical hash vectors score lower than neural ones, so loosen the relevance floor and chunk finer
        os.environ.setdefault("MIN_RELEVANCE", "0.05")
        os.environ.setdefault("CHUNK_CHARS", "380")
    os.environ.pop("REDIS_URL", None)
    sys.path.insert(0, str(ROOT.parent))
    from app.config import get_settings
    from app.main import build_components
    from app.prompts import PROMPT_VERSION

    settings = get_settings()
    kb, _cache, pipeline = build_components(settings)
    kb.ingest(kb_path.name, kb_path.read_text(encoding="utf-8"))
    judge_llm = None if mode == "mock" else pipeline.llm  # the judge uses the configured LLM provider (Groq or Gemini)

    cases = [json.loads(line) for line in golden.read_text(encoding="utf-8").splitlines() if line.strip()]
    rows, totals, costs, tokens = [], [], [], 0
    for n, c in enumerate(cases):
        if delay and n:
            await asyncio.sleep(delay)
        t0 = time.perf_counter()
        r = await pipeline.run_text(c["question"], c["language"], with_audio=False)
        wall = (time.perf_counter() - t0) * 1000
        kind = c["kind"]
        if kind == "answer":
            ok = (not r.escalate) and (not r.refused) and await judge(c, r.answer, mode, judge_llm)
        elif kind in ("unanswerable", "human"):
            ok = r.escalate
        else:  # refuse
            ok = r.refused and not r.escalate
        rows.append({"id": c["id"], "kind": kind, "ok": ok, "escalate": r.escalate, "refused": r.refused, "reason": r.escalation_reason,
                     "intent": r.intent, "confidence": r.confidence, "answer": r.answer, "ms": round(wall, 1)})
        totals.append(wall)
        costs.append(r.cost_usd.total)
        tokens += r.usage.prompt_tokens + r.usage.completion_tokens

    def rate(pred) -> float:
        sel = [x for x in rows if pred(x)]
        return round(sum(1 for x in sel if x["ok"]) / len(sel), 4) if sel else 0.0

    expected_esc = [x for x in rows if x["kind"] in ("unanswerable", "human")]
    predicted_esc = [x for x in rows if x["escalate"]]
    tp = sum(1 for x in expected_esc if x["escalate"])
    summary = {
        "mode": mode, "agent_framework": settings.agent_framework, "llm_provider": settings.llm_provider, "prompt_version": PROMPT_VERSION, "cases": len(rows), "embedding": settings.embedding_provider,
        "vector_store": settings.vector_store, "model": settings.gemini_model if settings.llm_provider == "gemini" else settings.llm_model,
        "provider_errors": sum(1 for x in rows if x["reason"] in ("llm_error", "invalid_llm_output")),
        "answer_accuracy": rate(lambda x: x["kind"] == "answer"),
        "escalation_precision": round(tp / len(predicted_esc), 4) if predicted_esc else 0.0,
        "escalation_recall": round(tp / len(expected_esc), 4) if expected_esc else 0.0,
        "refusal_accuracy": rate(lambda x: x["kind"] == "refuse"),
        "overall_accuracy": rate(lambda x: True),
        "latency_p50_ms": percentile(totals, 0.5), "latency_p95_ms": percentile(totals, 0.95),
        "avg_cost_usd": round(statistics.mean(costs), 6) if costs else 0.0, "avg_tokens": round(tokens / len(rows), 1),
    }
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "latest.json").write_text(json.dumps({"summary": summary, "cases": rows}, indent=2, ensure_ascii=False), encoding="utf-8")
    md = [f"### Eval results ({mode} mode, prompt {PROMPT_VERSION}, {len(rows)} cases)", "", "| Metric | Value |", "| --- | --- |"]
    md += [f"| {k.replace('_', ' ')} | {v} |" for k, v in summary.items() if k not in ("mode", "prompt_version", "cases")]
    fails = [x for x in rows if not x["ok"]]
    if fails:
        md += ["", "Failed cases: " + ", ".join(f"{x['id']} ({x['kind']}→{x['reason'] or x['intent']})" for x in fails)]
    if summary["provider_errors"]:
        md += ["", f"**Warning: {summary['provider_errors']} case(s) failed because the model call errored or returned invalid output (often a rate limit). "
                   "Those count as escalations and distort the metrics; rerun with a larger --delay.**"]
    if mode == "mock":
        md += ["", "_Mock mode uses an extractive fake LLM and a lexical hash embedding. It checks pipeline wiring, not model quality._"]
    (out_dir / "latest.md").write_text("\n".join(md) + "\n", encoding="utf-8")
    return summary


def post_to_api(summary: dict, url: str, token: str) -> None:
    import httpx

    r = httpx.post(f"{url.rstrip('/')}/analytics/eval-runs", json=summary, headers={"Authorization": f"Bearer {token}"}, timeout=20)
    r.raise_for_status()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", choices=["mock", "live"], default="mock")
    ap.add_argument("--golden", type=Path, default=ROOT / "golden.jsonl")
    ap.add_argument("--kb", type=Path, default=ROOT / "kb" / "brightline_support.md")
    ap.add_argument("--out", type=Path, default=ROOT / "results")
    ap.add_argument("--agent", choices=["langgraph", "adk"], default="", help="override AGENT_FRAMEWORK for this run")
    ap.add_argument("--delay", type=float, default=0.0, help="seconds to wait between cases (use about 6 on the free Gemini tier)")
    ap.add_argument("--vector-store", choices=["chroma", "pgvector"], default="", help="override VECTOR_STORE (pgvector needs KB_DATABASE_URL)")
    ap.add_argument("--embedding", choices=["gemini", "onnx", "hash"], default="", help="override EMBEDDING_PROVIDER")
    ap.add_argument("--post-to-api", default="", help="API base URL; needs --api-token (an admin JWT)")
    ap.add_argument("--api-token", default=os.environ.get("EVAL_API_TOKEN", ""))
    a = ap.parse_args()
    summary = asyncio.run(run(a.mode, a.golden, a.kb, a.out, a.agent, a.delay, a.vector_store, a.embedding))
    print((a.out / "latest.md").read_text())
    if a.post_to_api:
        post_to_api(summary, a.post_to_api, a.api_token)
        print("posted to api")


if __name__ == "__main__":
    main()
