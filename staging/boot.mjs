// Isolated STAGING launcher for the Mpact hub server.
//
// Purpose: boot server.js against a *local* test database and Stripe *test* mode, with
// hard guarantees that it can never touch the production database, live Stripe, or send
// real customer/admin email. Reusable: `npm run staging` (see package.json) or
// `railway run node staging/boot.mjs` — railway only supplies STRIPE_TEST_SECRET_KEY so
// the test key is never written to disk or printed.
//
// Safety model:
//   - STRIPE_SECRET_KEY is remapped from STRIPE_TEST_SECRET_KEY (must be sk_test/rk_test).
//     server.js assertEnvSeparation() FATAL-exits if a live key is seen in staging.
//   - DATABASE_URL points at the local mpact_staging DB (name contains "stag" → passes the
//     staging DB guard). We refuse to boot if it somehow resolves to a non-staging DB.
//   - BREVO/SENDINBLUE keys are deleted so no email can be sent even if a code path tried;
//     server.js also suppresses all mail when IS_STAGING.
//   - A deterministic test JWT secret, API key and admin are injected if absent.
import { createRequire } from 'node:module'

const env = process.env
env.APP_ENV = 'staging'

// 1) Stripe: force TEST key, drop any live key that railway injected.
const testKey = env.STRIPE_TEST_SECRET_KEY || ''
if (!/^(sk|rk)_test_/.test(testKey)) {
  console.error('FATAL [staging/boot]: STRIPE_TEST_SECRET_KEY is missing or not a test key (expected sk_test_/rk_test_).')
  process.exit(1)
}
env.STRIPE_SECRET_KEY = testKey
delete env.STRIPE_TEST_SECRET_KEY // don't leave it lying in the process env for child procs

// 2) Database: force the local staging DB unless an explicit staging URL was provided.
const DEFAULT_STAGING_DB = 'mysql://root@127.0.0.1:3306/mpact_staging'
if (!env.DATABASE_URL || !/stag/i.test(env.DATABASE_URL)) env.DATABASE_URL = DEFAULT_STAGING_DB
if (/railway\.internal|proxy\.rlwy\.net|\brailway\b/i.test(env.DATABASE_URL)) {
  console.error('FATAL [staging/boot]: DATABASE_URL points at a Railway (production) database. Refusing to boot staging.')
  process.exit(1)
}

// 3) Webhook secret: provided by `stripe listen` via STAGING_WEBHOOK_SECRET (whsec_...). We do NOT
//    inherit the production STRIPE_WEBHOOK_SECRET — a placeholder is used until the listener attaches.
env.STRIPE_WEBHOOK_SECRET = env.STAGING_WEBHOOK_SECRET || 'whsec_staging_placeholder'

// 4) No real mail, ever, from staging.
delete env.BREVO_API_KEY; delete env.BREVO_KEY; delete env.SENDINBLUE_API_KEY

// 5) Deterministic local test identity/config. HARD-SET (not ||=): `railway run` injects production
//    values for these, which staging must never use. Only the Stripe TEST key is inherited from railway.
env.JWT_SECRET           = 'staging-jwt-secret-not-for-production'
env.MPACT_API_KEY        = 'staging-api-key'
env.MPACT_ADMIN_EMAIL    = 'admin@staging.local'
env.MPACT_ADMIN_PASSWORD = 'staging-admin-pass'
env.PORT                 = env.STAGING_PORT || '4100'
env.PUBLIC_URL           = `http://localhost:${env.PORT}`
env.CREAFI_SITE_URL      = `http://localhost:${env.PORT}`
env.ADMIN_ALERT_EMAIL    = '' // no alerts out of staging

console.log(`[staging/boot] APP_ENV=staging  PORT=${env.PORT}  DB=${env.DATABASE_URL.replace(/\/\/[^@]*@/, '//***@')}  stripe=${testKey.slice(0, 8)}…(test)  webhook=${env.STRIPE_WEBHOOK_SECRET.slice(0, 11)}…`)

createRequire(import.meta.url) // keep bundlers honest
await import('../server.js')
