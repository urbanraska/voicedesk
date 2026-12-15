# Contributing

Thanks for taking a look. Issues and pull requests are welcome.

## Set up

Follow **Quick start** in the README. For work without API keys use `PROVIDER_MODE=mock` and `EMBEDDING_PROVIDER=hash`.

## Before you open a pull request

Run the tests for the parts you touched:

| Part | Command |
|---|---|
| `voice-service/` | `pytest` |
| `api/` | `npm test` (needs a `DATABASE_URL`) |
| `web/` | `npm test` |

If you change the prompt, retrieval or guardrails, also run the evaluation and include the before and after numbers in the pull request:

```
python -m eval.run_eval --mode live --agent adk --embedding gemini --vector-store pgvector --delay 8
```

## Pull request rules

- One change per pull request, with a short description of why.
- Add or update a test for any behaviour you change.
- Never commit secrets, `.env` files or real customer data.
- Keep the CI green.

## Reporting bugs

Use the bug report template. For security problems, see `SECURITY.md` and do not open a public issue.
