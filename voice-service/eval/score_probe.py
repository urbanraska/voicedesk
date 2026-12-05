"""Print the best retrieval score for every golden question, grouped by kind, to choose MIN_RELEVANCE.
Run with the same environment as the eval (GOOGLE_API_KEY, KB_DATABASE_URL, KB_SCHEMA=kb_eval, EMBEDDING_PROVIDER, VECTOR_STORE)."""
import json
import time
from pathlib import Path

from app.config import get_settings
from app.kb import create_knowledge_base

ROOT = Path(__file__).parent
kb = create_knowledge_base(get_settings())
print("chunks in store:", kb.count())
rows = []
for line in (ROOT / "golden.jsonl").read_text(encoding="utf-8").splitlines():
    if not line.strip():
        continue
    c = json.loads(line)
    if c["kind"] in ("answer", "unanswerable"):
        hits = kb.query(c["question"])
        rows.append((c["kind"], c["id"], max((h.score for h in hits), default=0.0), c["question"]))
        time.sleep(1.5)  # stay under the free embedding rate limit
for kind in ("answer", "unanswerable"):
    print(f"\n== {kind} (best score per question, lowest first)")
    for k, i, s, q in sorted((r for r in rows if r[0] == kind), key=lambda r: r[2]):
        print(f"{s:.3f}  {i}  {q[:70]}")
