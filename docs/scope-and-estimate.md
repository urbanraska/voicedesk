# Scope & estimate: VoiceDesk for a support-voice customer

*Template written as a forward-deployed engineer would hand to a customer. Figures are planning estimates, not measurements.*

## 1. Problem and success criteria
Callers wait on hold for answers that exist in the FAQ. Goal: the AI resolves routine questions by voice (web, phone), hands everything else to humans with context, and writes to the customer's CRM.

| Success measure | Target for pilot | How measured |
|---|---|---|
| Containment (resolved without human) on in-scope questions | ≥ 60% | Analytics: 1 − escalation rate, filtered to FAQ intents |
| Wrong-answer rate on golden set | ≤ 5% | `eval.run_eval --mode live` |
| p95 turn latency (text in → answer) | ≤ 3 s | Analytics p95 |
| Unsafe/PII leaks | 0 | Guardrail tests + UAT |

## 2. In scope
Web voice demo, Twilio IVR (English + Hindi), RAG over customer documents (md/txt/pdf), human handoff, ticket sync to CRM via signed webhooks, agent console, analytics, evaluation harness, deployment and runbook.
## 3. Out of scope (pilot)
Outbound calling, payments, account changes inside the customer's billing system, languages beyond English/Hindi, voice biometrics, CRM-specific adapters beyond a generic webhook (quoted separately).

## 4. Assumptions
Customer supplies the knowledge documents and a CRM webhook (or sandbox), a Twilio number, and a named UAT owner. Documents are non-confidential or covered by a DPA with the model provider.

## 5. Effort estimate
| Work package | Days |
|---|---|
| Discovery, knowledge-base audit, golden-set authoring with customer | 3 |
| Environment setup, Twilio number, CRM sandbox integration | 2 |
| Prompt/guardrail tuning against golden set (2 iterations) | 3 |
| UAT support and fixes | 3 |
| Go-live, monitoring, hypercare (2 weeks, light) | 3 |
| **Total** | **14 engineer-days** (+20% contingency) |

## 6. Risks
| Risk | Mitigation |
|---|---|
| Knowledge base is stale/contradictory | Audit in discovery; owner named; document versioning in the KB page |
| Model confidently wrong | Confidence threshold → escalate; golden-set regression gate in CI before prompt changes ship |
| Provider outage | Fail-safe escalation; text fallback; status page |
| Phone speech recognition on accents/noise | Measure on real recordings in UAT; DTMF fallback in the IVR |
| Cost drift | Per-turn cost tracked; answer cache; alert on avg cost/turn |
