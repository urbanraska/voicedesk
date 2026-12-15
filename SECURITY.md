# Security policy

VoiceDesk is a portfolio project, but I take security reports seriously.

## Reporting a vulnerability

Please **do not open a public issue** for a security problem. Use GitHub's private reporting instead:
**Security tab → Report a vulnerability** on this repository.

Include what you found, how to reproduce it, and the impact you expect. I aim to reply within 7 days.

## Scope

In scope: the code in this repository (auth, roles, webhook signing, the web proxy, the guardrails).

Out of scope: the hosted demo (it is private and only switched on for reviews), denial-of-service by volume, and findings that need a leaked secret.

## Secrets

Never commit real keys. `.env` files are git-ignored and only `.env.example` templates are tracked. If you find a secret in the history, report it privately so it can be rotated.
