#!/usr/bin/env bash
# Reusable, $0 isolated STAGING + regression harness for Crea'fi / Mpact membership.
#
# Brings up a fully isolated environment on this machine:
#   • local MySQL database  mpact_staging   (never the Railway production DB)
#   • the Mpact server in APP_ENV=staging    (test Stripe key, no real email)
#   • Stripe CLI `stripe listen` forwarding   (test mode, ephemeral signing secret)
# then seeds synthetic content and runs the full entitlement test matrix.
#
# The ONLY production secret used is STRIPE_TEST_SECRET_KEY, read from the Railway env via
# `railway run` and remapped in staging/boot.mjs — it is never written to disk or printed.
#
# Usage:
#   cd "<mpact repo>" && bash staging/run-staging.sh            # bring up + seed + test, leave running
#   bash staging/run-staging.sh --test-only                    # just re-run the matrix (assumes server up)
#   bash staging/run-staging.sh --down                         # stop server + listener
#
# Prereqs: homebrew mysql, stripe CLI, railway CLI linked to the Mpact project.
set -euo pipefail
cd "$(dirname "$0")/.."
PORT="${STAGING_PORT:-4100}"
DBURL="mysql://root@127.0.0.1:3306/mpact_staging"
MYSQL="/opt/homebrew/opt/mysql/bin/mysql"
RUNDIR="${TMPDIR:-/tmp}/creafi-staging"; mkdir -p "$RUNDIR"

down() {
  [ -f "$RUNDIR/server.pid" ] && kill "$(cat "$RUNDIR/server.pid")" 2>/dev/null || true
  [ -f "$RUNDIR/listen.pid" ] && kill "$(cat "$RUNDIR/listen.pid")" 2>/dev/null || true
  rm -f "$RUNDIR/server.pid" "$RUNDIR/listen.pid"
  echo "staging server + listener stopped."
}
[ "${1:-}" = "--down" ] && { down; exit 0; }

if [ "${1:-}" != "--test-only" ]; then
  echo "▶ ensuring local MySQL…"
  pgrep -x mysqld >/dev/null || { "$(dirname "$MYSQL")/mysqld" --user="$(whoami)" >"$RUNDIR/mysqld.log" 2>&1 & sleep 2; }
  for i in $(seq 1 30); do "$MYSQL" -u root -e "SELECT 1" >/dev/null 2>&1 && break; sleep 1; done
  "$MYSQL" -u root -e "CREATE DATABASE IF NOT EXISTS mpact_staging CHARACTER SET utf8mb4;"

  echo "▶ capturing Stripe TEST listen signing secret…"
  WH=$(railway run bash -c 'stripe listen --api-key "$STRIPE_TEST_SECRET_KEY" --print-secret 2>/dev/null' | tr -d ' \n')
  [[ "$WH" == whsec_* ]] || { echo "✗ could not get listen signing secret (is railway linked + stripe logged in?)"; exit 1; }

  echo "▶ starting staging server on :$PORT (test Stripe, staging DB, no email)…"
  railway run bash -c "STAGING_WEBHOOK_SECRET=$WH STAGING_PORT=$PORT node staging/boot.mjs" >"$RUNDIR/server.log" 2>&1 &
  echo $! > "$RUNDIR/server.pid"
  for i in $(seq 1 30); do [ "$(curl -s -o /dev/null -w '%{http_code}' http://localhost:$PORT/health)" = "200" ] && break; sleep 1; done

  echo "▶ starting Stripe listen forwarder (test mode)…"
  railway run bash -c 'stripe listen --api-key "$STRIPE_TEST_SECRET_KEY" --forward-to localhost:'"$PORT"'/api/stripe-webhook --skip-verify' >"$RUNDIR/listen.log" 2>&1 &
  echo $! > "$RUNDIR/listen.pid"
  sleep 3

  echo "▶ seeding synthetic reference content…"
  DATABASE_URL="$DBURL" node staging/seed.mjs
fi

echo "▶ running entitlement test matrix…"
DATABASE_URL="$DBURL" STAGING_BASE="http://localhost:$PORT" node staging/test-matrix.mjs
echo
echo "Staging is up:  http://localhost:$PORT   (logs: $RUNDIR)"
echo "Webhook E2E:    railway run bash -c 'stripe trigger checkout.session.completed --api-key \"\$STRIPE_TEST_SECRET_KEY\" --override price:metadata.tier=creafi-lite --override checkout_session:metadata.source=mpact-app'"
echo "Tear down:      bash staging/run-staging.sh --down"
