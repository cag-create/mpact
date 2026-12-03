# Crea'fi / Mpact — Isolated Staging & Regression Harness

A **$0, reusable, fully isolated** environment for testing membership checkout, provisioning,
billing lifecycle and entitlement **without touching production or charging real customers**.

## What it isolates

| Concern            | Production                              | This staging rig                                   |
|--------------------|-----------------------------------------|----------------------------------------------------|
| Database           | Railway MySQL (`*.railway`)             | local `mpact_staging` MySQL (name contains `stag`) |
| Stripe             | live key + live webhook endpoint        | **test** key (`sk_test_…`) + `stripe listen`       |
| Webhook delivery   | Stripe → ourmpact.com / creafigenius    | Stripe test → `stripe listen` → localhost only     |
| Email (Brevo)      | sends real customer/admin mail          | **disabled** (`IS_STAGING` suppresses all mail)    |
| Identity/API key   | production secrets                      | deterministic throwaway values                     |

**Guarantees (enforced in code, not by convention):**
- `staging/boot.mjs` refuses to boot if the Stripe key isn't `sk_test_/rk_test_`, or if
  `DATABASE_URL` points at a Railway/production host.
- `server.js › assertEnvSeparation()` FATAL-exits a staging process that sees a live Stripe key
  or a non-staging database.
- The only production value the rig reads is `STRIPE_TEST_SECRET_KEY` (via `railway run`); it is
  remapped in-process and never written to disk or printed.

## Run it

```bash
cd "<mpact repo>"
bash staging/run-staging.sh          # mysql + server + stripe listen + seed + full matrix
bash staging/run-staging.sh --test-only   # re-run just the matrix
bash staging/run-staging.sh --down        # stop server + listener
```

Prereqs: homebrew `mysql`, `stripe` CLI, `railway` CLI linked to the Mpact project.

## Files
- `boot.mjs` — staging launcher (forces test env, imports `../server.js`).
- `seed.mjs` — synthetic communities, **approved** plans (one per tier), gated lessons/replays/events.
- `test-matrix.mjs` — HTTP integration matrix (tier resolution, upgrades, revocation, idempotency,
  content gating). Writes `last-run.json` (gitignored). Exit code ≠ 0 on any failure → usable as a
  pre-deploy regression gate.
- `run-staging.sh` — one-command orchestrator.

## Genuine webhook end-to-end (Stripe test mode)
`stripe listen` makes a dashboard webhook endpoint unnecessary — it mints its own signing secret and
forwards test events to localhost. Example that provisions a Lite member through the real signed event:

```bash
railway run bash -c 'stripe trigger checkout.session.completed \
  --api-key "$STRIPE_TEST_SECRET_KEY" \
  --override price:metadata.tier=creafi-lite \
  --override checkout_session:metadata.source=mpact-app'
```

Never point a Stripe **dashboard** webhook endpoint at this rig, and never run it against the
production database — the guards above will stop it, but don't rely on them.
