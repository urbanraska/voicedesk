import asyncio
from pathlib import Path

from app.cost import compute_cost
from app.schemas import Usage
from eval.run_eval import percentile, run
from tests.conftest import make_settings

ROOT = Path(__file__).resolve().parent.parent


def test_cost_math():
    s = make_settings(price_stt_per_hour=0.04, price_llm_in_per_m=0.59, price_llm_out_per_m=0.79, price_tts_per_m_chars=0.0)
    c = compute_cost(Usage(prompt_tokens=1_000_000, completion_tokens=1_000_000, stt_seconds=3600, tts_chars=500), s)
    assert round(c.stt, 4) == 0.04 and round(c.llm, 4) == 1.38 and c.tts == 0 and round(c.total, 4) == 1.42


def test_percentile():
    assert percentile([1, 2, 3, 4], 0.5) == 2.5 and percentile([], 0.9) == 0.0


def test_golden_set_has_40_cases_covering_each_kind():
    import json
    rows = [json.loads(line) for line in (ROOT / "eval" / "golden.jsonl").read_text(encoding="utf-8").splitlines()]
    kinds = {r["kind"] for r in rows}
    assert len(rows) == 40 and kinds == {"answer", "unanswerable", "human", "refuse"}


def test_eval_smoke_gate(tmp_path):
    """Regression gate for pipeline wiring (mock providers). Real model quality is measured with --mode live."""
    s = asyncio.run(run("mock", ROOT / "eval" / "golden.jsonl", ROOT / "eval" / "kb" / "brightline_support.md", tmp_path))
    assert s["cases"] == 40
    assert s["overall_accuracy"] >= 0.7
    assert s["refusal_accuracy"] == 1.0
    assert s["escalation_precision"] >= 0.8
    assert (tmp_path / "latest.md").exists()
