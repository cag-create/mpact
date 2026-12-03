import express from 'express'
import Stripe from 'stripe'
import mysql from 'mysql2/promise'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import crypto from 'crypto'
import { fileURLToPath } from 'url'
import { dirname, join } from 'path'
import { readFileSync } from 'fs'
import { resolveTier, hubForTier } from './src/lib/provisioning.js'

const app = express()

// ─── Environment separation safeguards ────────────────────────────────────────
// APP_ENV is 'staging' on the staging service (set that var there), else 'production'. These guards
// make it impossible for staging to touch live Stripe or the production database, and warn if prod
// is ever handed a test key. They FAIL FAST (exit) so a misconfigured staging deploy never boots
// against live credentials. Fully inert in production with a live key (the normal case).
const APP_ENV = (process.env.APP_ENV || (/stag/i.test(process.env.RAILWAY_ENVIRONMENT_NAME || '') ? 'staging' : 'production')).toLowerCase()
const IS_STAGING = APP_ENV === 'staging'
;(function assertEnvSeparation() {
  const key = process.env.STRIPE_SECRET_KEY || ''
  const db = process.env.DATABASE_URL || ''
  if (IS_STAGING) {
    if (/^(sk|rk)_live/.test(key)) { console.error('FATAL: staging must use a TEST Stripe key (sk_test/rk_test), got a LIVE key.'); process.exit(1) }
    // Staging DB must be an explicitly-marked staging database (name/host contains "stag"), unless
    // the operator deliberately overrides. Prevents staging from ever opening the prod schema.
    if (db && !/stag/i.test(db) && process.env.ALLOW_NONSTAGING_DB !== 'yes') { console.error('FATAL: staging DATABASE_URL is not a staging database (expected "stag" in the URL).'); process.exit(1) }
  } else {
    if (/^(sk|rk)_test/.test(key)) console.error('WARNING: production is configured with a TEST Stripe key — live payments will not work.')
  }
  console.log(`[env] APP_ENV=${APP_ENV} stripe=${key ? key.slice(0, 7) : 'none'} emails=${IS_STAGING ? 'DISABLED (staging)' : 'enabled'}`)
})()
const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null
const __dirname = dirname(fileURLToPath(import.meta.url))
const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex')
const PUBLIC_URL = (process.env.PUBLIC_URL || 'https://mpact-production.up.railway.app').replace(/\/$/, '')
// Where a paused member updates their card to restore access (Crea'fi Stripe billing portal).
const BILLING_URL = process.env.BILLING_PORTAL_URL || 'https://billing.stripe.com/p/login/3cIbJ0gR2bJF2f10Cy97G00'
const PAUSED_MSG = "Your membership is paused — a payment didn't go through. Update your card to restore access, or email support@creafigenius.com if you need help."

// ─── Database (Railway MySQL via DATABASE_URL) ─────────────────────────────────
// All shared app state lives in hub_state (one JSON blob per collection) and
// accounts live in hub_users. This replaces the browser-only localStorage the
// app started with, so members share one community from any device.
const pool = process.env.DATABASE_URL ? mysql.createPool(process.env.DATABASE_URL) : null

async function initDb() {
  if (!pool) { console.warn('DATABASE_URL not set — running without persistence'); return }
  await pool.query(`CREATE TABLE IF NOT EXISTS hub_state (
    k VARCHAR(64) PRIMARY KEY, v LONGTEXT NOT NULL,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP)`)
  await pool.query(`CREATE TABLE IF NOT EXISTS hub_users (
    id VARCHAR(40) PRIMARY KEY, email VARCHAR(255) NOT NULL UNIQUE, password_hash VARCHAR(100) NOT NULL,
    name VARCHAR(255), role VARCHAR(32) NOT NULL DEFAULT 'member', community_id VARCHAR(64), member_id VARCHAR(64),
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP, last_login_at DATETIME NULL)`)
  // Affiliate program: every member gets a referral handle (unique per community); each paid referral
  // is a row worth `amount`, owed until the operator marks it paid. Indexed so lookups don't scan.
  await pool.query(`CREATE TABLE IF NOT EXISTS affiliates (
    community_id VARCHAR(64) NOT NULL, handle VARCHAR(80) NOT NULL, name VARCHAR(255), email VARCHAR(255),
    member_user_id VARCHAR(40) NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (community_id, handle), INDEX idx_aff_email (community_id, email))`)
  await pool.query(`CREATE TABLE IF NOT EXISTS referrals (
    id VARCHAR(40) PRIMARY KEY, community_id VARCHAR(64) NOT NULL, affiliate_handle VARCHAR(80) NOT NULL,
    affiliate_name VARCHAR(255), affiliate_email VARCHAR(255),
    referred_email VARCHAR(255), referred_name VARCHAR(255), amount INT NOT NULL DEFAULT 75,
    status VARCHAR(16) NOT NULL DEFAULT 'owed', created_at DATETIME DEFAULT CURRENT_TIMESTAMP, paid_at DATETIME NULL,
    INDEX idx_ref_aff (community_id, affiliate_handle), INDEX idx_ref_status (community_id, status))`)
  // Payment-plan payout gating: a referral is "cleared" (safe to pay the affiliate) only once the member's
  // plan is fully collected. Pay-in-full clears immediately; a 4-pay plan clears on its final installment.
  const addCol = async (table, col, ddl) => {
    const [c] = await pool.query('SELECT 1 FROM information_schema.COLUMNS WHERE table_schema=DATABASE() AND table_name=? AND column_name=?', [table, col])
    if (!c.length) await pool.query(`ALTER TABLE ${table} ADD COLUMN ${ddl}`)
  }
  await addCol('referrals', 'plan', `plan VARCHAR(24) NOT NULL DEFAULT 'paid_in_full'`)
  await addCol('referrals', 'installments_total', `installments_total INT NOT NULL DEFAULT 1`)
  await addCol('referrals', 'installments_paid', `installments_paid INT NOT NULL DEFAULT 1`)
  await addCol('referrals', 'cleared', `cleared TINYINT NOT NULL DEFAULT 1`)
  await addCol('referrals', 'subscription_id', `subscription_id VARCHAR(64) NULL`)
  // Seed the platform admin from env the first time.
  const [admins] = await pool.query(`SELECT id FROM hub_users WHERE role='platform_admin' LIMIT 1`)
  if (!admins.length && process.env.MPACT_ADMIN_EMAIL && process.env.MPACT_ADMIN_PASSWORD) {
    await pool.query(`INSERT INTO hub_users (id,email,password_hash,name,role) VALUES (?,?,?,?,?)`,
      ['u_admin', process.env.MPACT_ADMIN_EMAIL.toLowerCase(), await bcrypt.hash(process.env.MPACT_ADMIN_PASSWORD, 10), 'Chad Glover', 'platform_admin'])
    console.log('Seeded platform admin', process.env.MPACT_ADMIN_EMAIL)
  }
}

const SHARED_KEYS = ['communities','members','events','posts','plans','modules','lessons','enrollments','educators','educatorPlan','messages','notifications','sequences','courses','replays','progress','merch','contracts']
const ADMIN_KEYS  = new Set(['communities','plans','modules','lessons','educators','educatorPlan','sequences','events','courses','replays','merch','contracts'])
const MERGE_KEYS  = new Set(['members','posts','messages','notifications','enrollments','progress'])
// Admin full-replaces these; guard against a stale tab/device wiping them (see PUT /api/state/:key).
const WIPE_GUARD_KEYS = new Set(['courses','modules','lessons','events'])
const isAdmin = (u) => u && (u.role === 'platform_admin' || u.role === 'admin' || u.role === 'owner')
// Entitlement tiers — MUST stay in sync with src/lib/entitlements.js.
// STOREFRONT_TIERS: tiers shown together in the one hub, each gated per purchase.
// FULL_ACCESS_TIERS: a member holding one of these unlocks EVERY storefront tier.
const STOREFRONT_TIERS = ['creafi', 'creafi-lite']
const FULL_ACCESS_TIERS = ['creafi', 'creafi-mastermind']
// Content entitlement tags (audit §4): the tier a lesson/course/event/replay may be gated to via its
// `communityId`. Empty/absent = free/public. A value outside this set gates the item to a tier no
// member can hold → it silently vanishes for everyone (or, if it ever matched a real tier, leaks to
// the wrong members). Content tags are validated on write and scanned by the monitor.
const CONTENT_TIERS = new Set(['creafi', 'creafi-lite', 'creafi-mastermind'])
const CONTENT_KEYS = new Set(['courses', 'modules', 'lessons', 'events', 'replays'])
// Items in a content collection whose communityId is a non-empty value that is NOT a known tier.
function invalidContentTags(key, value) {
  if (!CONTENT_KEYS.has(key) || !Array.isArray(value)) return []
  return value
    .filter(it => it && it.communityId != null && it.communityId !== '' && !CONTENT_TIERS.has(it.communityId))
    .map(it => ({ key, id: it.id, title: it.title || it.name || it.id, communityId: it.communityId }))
}
// Persist an ambiguous/unknown purchase for admin review instead of granting access.
async function flagProvisionReview(detail) {
  try {
    const flags = (await getState('provisionFlags')) || []
    flags.push({ id: `pf${Date.now()}`, at: new Date().toISOString(), ...detail })
    await setState('provisionFlags', flags.slice(-500))
  } catch (e) { /* non-fatal */ }
  console.error('PROVISION REVIEW NEEDED (no access granted):', JSON.stringify(detail))
}

async function getState(key) {
  const [rows] = await pool.query('SELECT v FROM hub_state WHERE k=?', [key])
  return rows.length ? JSON.parse(rows[0].v) : null
}
async function setState(key, value) {
  await pool.query('INSERT INTO hub_state (k,v) VALUES (?,?) ON DUPLICATE KEY UPDATE v=VALUES(v)', [key, JSON.stringify(value)])
}
function mergeById(serverList, clientList) {
  const out = new Map((serverList || []).map(x => [x.id, x]))
  for (const item of clientList || []) if (item && item.id) out.set(item.id, item)
  return [...out.values()]
}
const publicUser = (r) => ({ id: r.id, email: r.email, name: r.name, role: r.role, communityId: r.community_id, memberId: r.member_id, createdAt: r.created_at, lastLoginAt: r.last_login_at })
const signToken = (u) => jwt.sign({ uid: u.id, role: u.role }, JWT_SECRET, { expiresIn: '30d' })
const AVATAR_COLORS = ['#6366f1','#10b981','#f59e0b','#ef4444','#8b5cf6','#06b6d4','#ec4899','#f97316','#14b8a6','#84cc16']

async function createMemberAndUser({ communityId, name, email, password, title = '', bio = '', avatarUrl = null, intake = null, rulesSignedAt = null, contractId = null }) {
  const memberId = `m${Date.now()}${Math.floor(Math.random()*1000)}`
  const member = { id: memberId, communityId, name, email, title, bio, avatarUrl, role: 'member', points: 0, badges: ['New Member'],
    color: AVATAR_COLORS[Math.floor(Math.random()*AVATAR_COLORS.length)], joinedAt: new Date().toISOString().split('T')[0],
    ...(intake ? { intake } : {}), ...(rulesSignedAt ? { rulesSignedAt } : {}), ...(contractId ? { contractId } : {}) }
  const members = (await getState('members')) || []
  await setState('members', [...members, member])
  const communities = await getState('communities')
  if (communities) await setState('communities', communities.map(c => c.id === communityId ? { ...c, memberCount: (c.memberCount || 0) + 1 } : c))
  const id = `u${Date.now()}${Math.floor(Math.random()*1000)}`
  await pool.query(`INSERT INTO hub_users (id,email,password_hash,name,role,community_id,member_id,last_login_at) VALUES (?,?,?,?,?,?,?,NOW())`,
    [id, email, await bcrypt.hash(password, 10), name, 'member', communityId, memberId])
  const [rows] = await pool.query('SELECT * FROM hub_users WHERE id=?', [id])
  return { user: rows[0], member }
}

// ─── Middleware ───────────────────────────────────────────────────────────────
async function auth(req, res, next) {
  const h = req.headers.authorization || ''
  const token = h.startsWith('Bearer ') ? h.slice(7) : null
  if (!token) return res.status(401).json({ error: 'Not signed in' })
  try {
    const { uid } = jwt.verify(token, JWT_SECRET)
    const [rows] = await pool.query('SELECT * FROM hub_users WHERE id=?', [uid])
    if (!rows.length) return res.status(401).json({ error: 'Account not found' })
    req.user = rows[0]; next()
  } catch { return res.status(401).json({ error: 'Session expired' }) }
}
const needDb = (req, res, next) => pool ? next() : res.status(503).json({ error: 'Database not configured' })

app.get('/health', (_req, res) => res.json({ status: 'ok', ts: Date.now(), db: !!pool }))

// Stripe webhook needs raw body — must come BEFORE express.json()
app.post('/api/stripe-webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  if (!stripe) return res.status(503).send('Stripe not configured')
  let event
  try { event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], process.env.STRIPE_WEBHOOK_SECRET) }
  catch (err) { return res.status(400).send(`Webhook Error: ${err.message}`) }
  console.log('stripe event', event.type)
  // Idempotency: Stripe retries, and this shared account delivers each event to multiple
  // endpoints. Process every event.id at most once so a duplicate can never create a second
  // account/enrollment/plan. (ensureEnrollment is also idempotent as a second line of defense.)
  try {
    if (pool) {
      const seen = (await getState('processedStripeEvents')) || []
      if (seen.includes(event.id)) { console.log('stripe: duplicate event ignored', event.id); return res.json({ received: true, duplicate: true }) }
      await setState('processedStripeEvents', [...seen, event.id].slice(-1000))
    }
  } catch (e) { /* non-fatal: fall through, downstream ops are still idempotent */ }
  // Fulfillment: on a completed checkout, grant the buyer the tier they paid for.
  // ACK first-class so Stripe never retries on our processing error; log instead.
  try { if (event.type === 'checkout.session.completed') await fulfillCheckout(event.data.object) }
  catch (err) { console.error('stripe fulfill error', err) }
  res.json({ received: true })
})

app.use(express.json({ limit: '10mb' }))

// ─── Auth ─────────────────────────────────────────────────────────────────────
app.post('/api/auth/login', needDb, async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase(), password = String(req.body.password || '')
  const [rows] = await pool.query('SELECT * FROM hub_users WHERE email=?', [email])
  if (!rows.length || !(await bcrypt.compare(password, rows[0].password_hash))) return res.status(401).json({ error: 'Incorrect email or password' })
  // Account authentication is SEPARATE from membership entitlement (audit §5): a lapsed/canceled
  // subscription does not block the whole account. The member keeps their identity, history, course
  // progress and any free access; paid content is withheld per-tier by the active-enrollment gate in
  // userEntitledTiers. (A member with multiple entitlements keeps every unaffected one.)
  await pool.query('UPDATE hub_users SET last_login_at=NOW() WHERE id=?', [rows[0].id])
  res.json({ token: signToken(rows[0]), user: publicUser({ ...rows[0], last_login_at: new Date() }) })
})

app.post('/api/auth/register', needDb, async (req, res) => {
  const { communityId, name, email: rawEmail, password, title, bio, avatarUrl } = req.body || {}
  const email = String(rawEmail || '').trim().toLowerCase()
  if (!communityId || !name || !email || !password) return res.status(400).json({ error: 'Missing fields' })
  if (String(password).length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' })
  const [dupe] = await pool.query('SELECT id FROM hub_users WHERE email=?', [email])
  if (dupe.length) return res.status(409).json({ error: 'Email already in use' })
  const gate = ((await getState('communities')) || []).find(c => c.id === communityId)
  if (gate?.joinUrl) return res.status(403).json({ error: `Membership for ${gate.name} is by purchase. Join at ${gate.joinUrl}` })
  const { user, member } = await createMemberAndUser({ communityId, name: String(name).trim(), email, password, title, bio, avatarUrl })
  res.json({ token: signToken(user), user: publicUser(user), member })
})

app.get('/api/auth/me', needDb, auth, async (req, res) => {
  // Account identity is never bounced for a billing lapse (audit §5); paid content is gated per-tier
  // by the active-enrollment filter, so a lapsed member simply sees free/preview content.
  res.json({ user: publicUser(req.user) })
})

app.post('/api/auth/change-password', needDb, auth, async (req, res) => {
  const { oldPassword, newPassword } = req.body || {}
  if (!newPassword || String(newPassword).length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' })
  if (!(await bcrypt.compare(String(oldPassword || ''), req.user.password_hash))) return res.status(401).json({ error: 'Current password is incorrect' })
  await pool.query('UPDATE hub_users SET password_hash=? WHERE id=?', [await bcrypt.hash(String(newPassword), 10), req.user.id])
  res.json({ ok: true })
})

// Admin reset: an owner/admin resets a member's password and SEES the new one (to relay directly).
// Does not email; never touches the platform admin.
app.post('/api/auth/admin-reset', needDb, auth, async (req, res) => {
  if (!isAdmin(req.user)) return res.status(403).json({ error: 'Admin only' })
  const email = String(req.body.email || '').trim().toLowerCase()
  const [rows] = await pool.query('SELECT * FROM hub_users WHERE email=?', [email])
  if (!rows.length) return res.status(404).json({ error: 'No login exists for that email' })
  if (rows[0].role === 'platform_admin') return res.status(400).json({ error: 'That is the platform admin account' })
  const password = crypto.randomBytes(9).toString('base64url').replace(/[-_]/g, 'x').slice(0, 12)
  await pool.query('UPDATE hub_users SET password_hash=? WHERE id=?', [await bcrypt.hash(password, 10), rows[0].id])
  res.json({ ok: true, email, password, name: rows[0].name, loginUrl: `${PUBLIC_URL}/login` })
})

// Forgot password (server-to-server, called by the community site which sends the email).
// Resets an EXISTING member's password and returns it; never creates an account, never touches
// the platform admin. Replies {found:false} for unknown emails so nothing is revealed downstream.
app.post('/api/auth/forgot', needDb, async (req, res) => {
  if (!process.env.MPACT_API_KEY || req.headers['x-api-key'] !== process.env.MPACT_API_KEY) return res.status(401).json({ error: 'Bad API key' })
  const email = String(req.body.email || '').trim().toLowerCase()
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.json({ found: false })
  const [rows] = await pool.query('SELECT * FROM hub_users WHERE email=?', [email])
  if (!rows.length || rows[0].role === 'platform_admin') return res.json({ found: false })
  const password = crypto.randomBytes(9).toString('base64url').replace(/[-_]/g, 'x').slice(0, 12)
  await pool.query('UPDATE hub_users SET password_hash=? WHERE id=?', [await bcrypt.hash(password, 10), rows[0].id])
  res.json({ found: true, email, password, name: rows[0].name, loginUrl: `${PUBLIC_URL}/login` })
})

// Find a community's plan by name (case-insensitive). Plan ids are DETERMINISTIC per
// (communityId, name) so concurrent/duplicate provisioning can never create two plans for the
// same thing (the Dec-2026 stray "Crea'fi Lite" plan). If no matching plan exists we create a
// single canonical one and flag it for admin review — normal provisioning should reference an
// approved plan, so an unexpected creation is worth surfacing (audit: no unauthorized plans).
const slugId = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)
// Find the APPROVED membership plan for a tier/community. Normal checkout/provisioning must NEVER
// create a membership plan (audit §6) — only an admin-authorized configuration path may. Returns the
// plan or null; a missing plan is flagged for admin review (and the enrollment is still created so a
// paying member is never denied access — access is driven by the enrollment tier, not the plan row).
async function findApprovedPlan(communityId, { name } = {}) {
  const plans = (await getState('plans')) || []
  const want = String(name || '').trim().toLowerCase()
  // Exact name match for this community, else the single approved plan for a non-hub tier.
  let plan = (want && plans.find(p => p.communityId === communityId && String(p.name || '').toLowerCase() === want)) || null
  if (plan) return plan
  const forCommunity = plans.filter(p => p.communityId === communityId && p.isActive !== false)
  if (forCommunity.length === 1) return forCommunity[0]
  if (communityId !== 'creafi' && forCommunity.length >= 1) return forCommunity[0]
  return null
}

// Place a member on a tier (idempotent): one active enrollment per member/community. Reactivates a
// previously lapsed enrollment instead of creating a second one. Business-level idempotency: a repeat
// Stripe event for the same purchase (same member+tier, or same subscriptionId) never adds a row.
async function ensureEnrollment({ communityId, memberId, planName, price, interval, amount, subscriptionId }) {
  if (!memberId) return null
  // Never create an enrollment for a member that doesn't exist (prevents orphaned enrollments).
  const members = (await getState('members')) || []
  if (!members.some(m => m.id === memberId)) { console.warn('ensureEnrollment: no such member', memberId); return null }
  const enrollments = (await getState('enrollments')) || []
  // Already active for this tier, or already have this exact subscription → idempotent no-op.
  if (enrollments.some(e => e.memberId === memberId && e.communityId === communityId && e.status === 'active')) return null
  if (subscriptionId && enrollments.some(e => e.subscriptionId === subscriptionId)) return null
  // Reactivate a lapsed/canceled enrollment for this tier rather than creating a duplicate.
  const existing = enrollments.find(e => e.memberId === memberId && e.communityId === communityId)
  if (existing) {
    const next = enrollments.map(e => e === existing ? { ...e, status: 'active', statusAt: new Date().toISOString().split('T')[0], ...(subscriptionId ? { subscriptionId } : {}) } : e)
    await setState('enrollments', next); return next.find(e => e.id === existing.id)
  }
  const plan = await findApprovedPlan(communityId, { name: planName })
  if (!plan) await flagProvisionReview({ kind: 'missing_plan', communityId, planName: planName || '', recommended: 'create/approve a membership plan for this tier in the admin Payments tab' })
  const enr = { id: `en${Date.now()}${Math.floor(Math.random()*1000)}`, communityId, memberId, planId: plan ? plan.id : '',
    status: 'active', enrolledAt: new Date().toISOString().split('T')[0], amount: Number(amount ?? price) || 0, ...(subscriptionId ? { subscriptionId } : {}) }
  await setState('enrollments', [...enrollments, enr])
  return enr
}

// Fulfill a completed Stripe Checkout: grant the buyer the tier they paid for.
// Driven by the tier's communityId in the session metadata (set when we create
// the checkout). An EXISTING member buying another tier just gets the new
// enrollment added — we never reset their password. A brand-new buyer gets an
// account + enrollment and is emailed their login.
async function fulfillCheckout(session) {
  if (!pool || !session) return
  const md = session.metadata || {}
  // This Stripe account is shared with creafigenius.com, so checkout.session.completed
  // is delivered to BOTH webhook endpoints. Only fulfill sessions WE created.
  if (md.source !== 'mpact-app') { console.log('stripe fulfill: ignoring session not created by this app'); return }
  // Business-level idempotency: different events can reference the same checkout session. Fulfill a
  // given session.id at most once (belt-and-suspenders with event.id dedupe + one-active-enrollment).
  const doneSessions = (await getState('processedSessions')) || []
  if (session.id && doneSessions.includes(session.id)) { console.log('stripe fulfill: session already processed', session.id); return }
  const email = String(session.customer_details?.email || session.customer_email || '').trim().toLowerCase()
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { console.warn('stripe fulfill: no usable email'); return }
  const name = String(session.customer_details?.name || md.name || email).trim() || email
  const amount = typeof session.amount_total === 'number' ? session.amount_total / 100 : undefined
  // Pull the real Stripe Price ID + its metadata.tier from the line items — this is the
  // authoritative, discount-proof entitlement signal. Amount is NEVER used to decide the tier.
  let priceId, priceTier
  try {
    const li = await stripe.checkout.sessions.listLineItems(session.id, { limit: 1, expand: ['data.price'] })
    const price = li?.data?.[0]?.price
    priceId = price?.id || md.priceId
    priceTier = price?.metadata?.tier
  } catch (e) { priceId = md.priceId; console.warn('listLineItems failed', e?.message) }
  // Resolve the paid TIER authoritatively — never default to the full 'creafi' tier.
  const tier = resolveTier({ priceId, priceTier, communityId: md.communityId, tier: md.tier, planName: md.planName })
  if (!tier) { await flagProvisionReview({ kind: 'checkout', email, name, planName: md.planName, priceId, communityId: md.communityId, amount, interval: md.interval }); return }
  const hub = hubForTier(tier)
  const subscriptionId = typeof session.subscription === 'string' ? session.subscription : (session.subscription?.id || null)
  const planInfo = {
    communityId: tier,                           // enrollment on the TIER (grants access)
    planName: md.planName || 'Membership',
    price:    md.price !== undefined && md.price !== '' ? Number(md.price) : undefined,
    interval: md.interval || 'month',
    amount, subscriptionId,
  }
  const markDone = async () => { await setState('processedSessions', [...doneSessions, session.id].slice(-1000)) }
  const [rows] = await pool.query('SELECT * FROM hub_users WHERE email=?', [email])
  if (rows.length) {
    if (rows[0].role === 'platform_admin') return               // never touch the admin
    await ensureEnrollment({ ...planInfo, memberId: rows[0].member_id })   // add tier, keep their password
    await markDone()
    console.log('stripe fulfill: added tier', tier, 'to existing', email)
    return
  }
  const password = crypto.randomBytes(9).toString('base64url').replace(/[-_]/g, 'x').slice(0, 12)
  const { member } = await createMemberAndUser({ communityId: hub, name, email, password })  // HOME = hub
  await ensureEnrollment({ ...planInfo, memberId: member.id })
  await markDone()
  await sendWelcomeEmail({ email, name, password }).catch(e => console.error('welcome email failed', e?.message))
  console.log('stripe fulfill: created', hub, 'account for', email)
}

// Best-effort welcome email for a brand-new self-serve buyer (Brevo). No-op when
// Brevo isn't configured — the buyer can still use Forgot Password on /login.
async function sendWelcomeEmail({ email, name, password }) {
  if (IS_STAGING) { console.log('[staging] welcome email suppressed for', email); return }
  const apiKey = process.env.BREVO_API_KEY || process.env.BREVO_KEY || process.env.SENDINBLUE_API_KEY
  if (!apiKey) return
  const senderEmail = process.env.BREVO_SENDER_EMAIL || 'support@creafigenius.com'
  const senderName  = process.env.BREVO_SENDER_NAME  || "Crea'fi Genius"
  const loginUrl = `${PUBLIC_URL}/login`
  const htmlContent = `<p>Welcome${name ? `, ${name}` : ''}!</p>
    <p>Your membership is ready. Sign in here: <a href="${loginUrl}">${loginUrl}</a></p>
    <p><b>Email:</b> ${email}<br><b>Temporary password:</b> ${password}</p>
    <p>Please change your password once you're in. If this password ever stops working, use “Forgot password” on the login page.</p>`
  await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { accept: 'application/json', 'api-key': apiKey, 'content-type': 'application/json' },
    body: JSON.stringify({ sender: { name: senderName, email: senderEmail }, to: [{ email, name: name || email }], subject: "Your Crea'fi Genius login", htmlContent }),
  })
}

// Which tiers (community ids) a user may access. Returns null for admins (meaning
// "everything — no filtering"); for everyone else, their home community plus any
// tier they hold an active enrollment for. Mirrors src/lib/entitlements.js.
async function userEntitledTiers(user) {
  if (isAdmin(user)) return null
  // Access is driven by what the member BOUGHT — their active enrollments — NOT by
  // which community/hub they live in. This lets a Lite buyer sit in the main 'creafi'
  // hub (so they show in the admin roster) while only unlocking the Lite tier.
  const set = new Set()
  if (user?.member_id) {
    const enrollments = (await getState('enrollments')) || []
    for (const e of enrollments) if (e && e.status === 'active' && e.memberId === user.member_id && e.communityId) set.add(e.communityId)
  }
  // No-lockout fallback: a member with NO enrollment rows keeps their home-community access —
  // but NEVER a full-access tier. A missing/failed enrollment must not silently hand out premium
  // (the audit requirement). Legacy full members all hold explicit creafi enrollments, so this
  // only affects the degenerate "no enrollment" case, where premium is withheld by design.
  if (set.size === 0 && user?.community_id && !FULL_ACCESS_TIERS.includes(user.community_id)) set.add(user.community_id)
  // Full-access tiers (Genius / 1-on-1 / Mastermind) unlock — and get content for — every storefront tier.
  for (const t of Array.from(set)) if (FULL_ACCESS_TIERS.includes(t)) for (const s of STOREFRONT_TIERS) set.add(s)
  return set
}

// ─── Provisioning (server-to-server, used by creafigenius.com after payment) ──
app.post('/api/members/provision', needDb, async (req, res) => {
  const key = req.headers['x-api-key']
  if (!process.env.MPACT_API_KEY || key !== process.env.MPACT_API_KEY) return res.status(401).json({ error: 'Bad API key' })
  const email = String(req.body.email || '').trim().toLowerCase(), name = String(req.body.name || '').trim() || email
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: 'Bad email' })
  const planName = req.body.planName || req.body.plan || 'Membership'
  // Resolve the paid TIER (enrollment) authoritatively — NEVER default to the full 'creafi' tier,
  // and NEVER from the payment amount. Prefer the Stripe price-ID / price.metadata.tier the caller
  // forwards, then the explicit tier field, then the plan name.
  const tier = resolveTier({ priceId: req.body.priceId, priceTier: req.body.priceTier, communityId: req.body.communityId, tier: req.body.tier, planName })
  if (!tier) {
    await flagProvisionReview({ kind: 'provision', email, name, planName, priceId: req.body.priceId, communityId: req.body.communityId, amount: req.body.amount, interval: req.body.interval })
    return res.status(202).json({ flagged: true, error: 'Purchase could not be mapped to a membership tier — flagged for admin review; no access granted.' })
  }
  const hub = hubForTier(tier)                 // HOME community (one shared hub → shows in admin)
  const communityId = hub
  // Plan the buyer paid for — enrollment is on the TIER, which is what grants access.
  const planInfo = {
    communityId: tier,
    planName,
    price:    req.body.planPrice,
    interval: req.body.interval || 'once',
    amount:   req.body.amount,
  }
  // Onboarding details for the admin roster: what they filled on the form + rules-signed status.
  const intake = req.body.intake && typeof req.body.intake === 'object' ? req.body.intake : null
  const rulesSignedAt = req.body.rulesSignedAt || null
  const contractId = req.body.contractId || null
  const [rows] = await pool.query('SELECT * FROM hub_users WHERE email=?', [email])
  if (rows.length) {
    if (rows[0].role === 'platform_admin') return res.status(409).json({ error: 'That email belongs to the platform admin; sign in normally.' })
    // EXISTING member (upgrade / downgrade / repurchase): preserve their account, password, member
    // id and course progress. Just add/adjust the tier enrollment and backfill onboarding fields.
    // A purchase must NEVER reset an existing member's password (audit requirement).
    await ensureEnrollment({ ...planInfo, memberId: rows[0].member_id })
    await updateMemberFields(rows[0].member_id, { ...(intake ? { intake } : {}), ...(rulesSignedAt ? { rulesSignedAt } : {}), ...(contractId ? { contractId } : {}) })
    return res.json({ existing: true, passwordReset: false, email, loginUrl: `${PUBLIC_URL}/login` })
  }
  const password = crypto.randomBytes(9).toString('base64url').replace(/[-_]/g, 'x').slice(0, 12)
  const { member } = await createMemberAndUser({ communityId, name, email, password, intake, rulesSignedAt, contractId })
  await ensureEnrollment({ ...planInfo, memberId: member.id })
  res.json({ existing: false, email, password, loginUrl: `${PUBLIC_URL}/login` })
})

// Merge fields into a member record (state blob) — used to backfill onboarding details.
async function updateMemberFields(memberId, fields) {
  if (!memberId || !fields || !Object.keys(fields).length) return
  const members = (await getState('members')) || []
  if (!members.some(m => m.id === memberId)) return
  await setState('members', members.map(m => m.id === memberId ? { ...m, ...fields } : m))
}

// Per-ENTITLEMENT billing status. The community site calls this on Stripe payment events to pause
// or restore access to a SPECIFIC membership tier (audit §5) — never the whole account. A lapse on
// one subscription leaves every other entitlement (and the account login) intact. The affected tier
// is identified by `tier`/`communityId` or by `subscriptionId`; access is withheld by flipping that
// enrollment out of 'active' (userEntitledTiers only grants active enrollments).
app.post('/api/members/access', needDb, async (req, res) => {
  if (!process.env.MPACT_API_KEY || req.headers['x-api-key'] !== process.env.MPACT_API_KEY) return res.status(401).json({ error: 'Bad API key' })
  const email = String(req.body.email || '').trim().toLowerCase()
  const status = ['active', 'past_due', 'revoked', 'canceled'].includes(req.body.status) ? req.body.status : null
  const tier = req.body.tier || req.body.communityId || null
  const subscriptionId = req.body.subscriptionId || null
  if (!email || !status) return res.status(400).json({ error: 'email + status required' })
  const [rows] = await pool.query('SELECT member_id, role FROM hub_users WHERE email=?', [email])
  if (!rows.length) return res.json({ found: false })
  if (rows[0].role === 'platform_admin') return res.json({ found: false })   // never touch the admin
  const memberId = rows[0].member_id
  const enrollments = (await getState('enrollments')) || []
  const mine = enrollments.filter(e => e.memberId === memberId)
  // Match the affected enrollment(s): by subscription id or explicit tier, for THIS member only.
  let matches = mine.filter(e => (subscriptionId && e.subscriptionId === subscriptionId) || (tier && e.communityId === tier))
  // Legacy account-level call (no tier/sub): only safe when the member has exactly ONE enrollment —
  // then the target is unambiguous. With multiple entitlements we must NOT guess (a lifetime Full
  // must survive a Mastermind lapse), so we flag for review and change nothing.
  let ambiguous = false
  if (!matches.length && !tier && !subscriptionId) {
    if (mine.length === 1) matches = mine
    else if (mine.length > 1) ambiguous = true
  }
  // Record a display-only billing status on the member (never gates login).
  await updateMemberFields(memberId, { billingStatus: status, billingStatusAt: new Date().toISOString().split('T')[0] })
  if (!matches.length) {
    if (status !== 'active' && (ambiguous || tier || subscriptionId))
      await flagProvisionReview({ kind: 'access_unmatched', email, status, tier, subscriptionId, memberEnrollments: mine.length, recommended: 'identify the affected membership tier; no entitlement was changed' })
    return res.json({ found: true, email, status, changed: 0, ambiguous, note: ambiguous ? 'multiple entitlements; specify tier — account untouched' : 'no matching entitlement; account untouched' })
  }
  const next = enrollments.map(e => matches.includes(e) ? { ...e, status, statusAt: new Date().toISOString().split('T')[0] } : e)
  await setState('enrollments', next)
  res.json({ found: true, email, status, changed: matches.length, tiers: matches.map(m => m.communityId) })
})

// ─── Admin monitoring ─────────────────────────────────────────────────────────
// Compute entitlement/billing anomalies. Shared by the admin endpoint and the automated scan.
// Never includes passwords, API keys or payment credentials — only ids, emails, tiers, actions.
async function computeMonitoring() {
  const members = (await getState('members')) || []
  const enrollments = (await getState('enrollments')) || []
  const plans = (await getState('plans')) || []
  const flags = (await getState('provisionFlags')) || []
  const memberIds = new Set(members.map(m => m.id))
  const planIds = new Set(plans.map(p => p.id))
  // Orphaned enrollments: member missing, or a non-empty planId that doesn't resolve.
  const orphanedEnrollments = enrollments.filter(e => !memberIds.has(e.memberId) || (e.planId && !planIds.has(e.planId)))
    .map(e => ({ id: e.id, memberId: e.memberId, planId: e.planId, communityId: e.communityId, issue: !memberIds.has(e.memberId) ? 'member missing' : 'plan missing', action: 'remove or repair enrollment' }))
  // Duplicate active enrollments for the same member+tier.
  const seen = new Map(), duplicateEnrollments = []
  for (const e of enrollments) { if (e.status !== 'active') continue; const k = `${e.memberId}|${e.communityId}`; if (seen.has(k)) duplicateEnrollments.push({ keep: seen.get(k), duplicate: e.id, memberId: e.memberId, communityId: e.communityId, action: 'cancel the duplicate enrollment' }); else seen.set(k, e.id) }
  // Auto-created / unapproved plans (provisioning must reference an approved plan).
  const autoCreatedPlans = plans.filter(p => p.autoCreated).map(p => ({ id: p.id, name: p.name, communityId: p.communityId, action: 'confirm as approved plan or remove' }))
  // Conflicting entitlements: a member holding BOTH Lite and a full/mastermind active enrollment.
  const byMember = new Map()
  for (const e of enrollments) if (e.status === 'active') { const a = byMember.get(e.memberId) || new Set(); a.add(e.communityId); byMember.set(e.memberId, a) }
  const conflictingEntitlements = []
  for (const [mid, tiers] of byMember) if (tiers.has('creafi-lite') && (tiers.has('creafi') || tiers.has('creafi-mastermind'))) conflictingEntitlements.push({ memberId: mid, tiers: [...tiers], action: 'keep the higher tier; cancel Lite' })
  // Mis-tagged content (audit §4): content gated to an unknown tier, or a lesson whose tier differs
  // from its course (under-tags leak premium content; over-tags hide paid-for content). Detected
  // continuously and alerted, so a bad tag that reached the DB another way never sits silently.
  const courses = (await getState('courses')) || []
  const modules = (await getState('modules')) || []
  const courseTier = new Map(courses.map(c => [c.id, c.communityId || '']))
  const moduleCourse = new Map(modules.map(m => [m.id, m.courseId]))
  const misTaggedContent = []
  for (const k of ['courses', 'modules', 'lessons', 'events', 'replays']) {
    for (const it of invalidContentTags(k, (await getState(k)) || [])) misTaggedContent.push({ ...it, issue: 'unknown tier', action: `set communityId to ${[...CONTENT_TIERS].join('/')} or leave blank` })
  }
  for (const l of ((await getState('lessons')) || [])) {
    if (!l || l.isFreePreview) continue
    const cid = l.courseId || (l.moduleId && moduleCourse.get(l.moduleId)) || ''
    if (!cid || !courseTier.has(cid)) continue
    const ct = courseTier.get(cid), lt = l.communityId || ''
    if (lt && ct && lt !== ct) misTaggedContent.push({ key: 'lessons', id: l.id, title: l.title || l.id, communityId: lt, issue: `tier differs from course (${ct})`, action: 'align lesson tier with its course, or confirm the exception' })
  }
  const anomalyCount = orphanedEnrollments.length + duplicateEnrollments.length + autoCreatedPlans.length + conflictingEntitlements.length + misTaggedContent.length + flags.length
  return { ok: true, at: new Date().toISOString(), anomalyCount,
    counts: { members: members.length, enrollments: enrollments.length, plans: plans.length, flags: flags.length },
    provisionFlags: flags.slice(-100), orphanedEnrollments, duplicateEnrollments, autoCreatedPlans, conflictingEntitlements, misTaggedContent }
}
app.get('/api/admin/monitoring', needDb, auth, async (req, res) => {
  if (!isAdmin(req.user)) return res.status(403).json({ error: 'Admin only' })
  res.json(await computeMonitoring())
})

// Automated detection + alert: scan on an interval and email support@ when the anomaly signature
// changes (so admins are notified without manually opening the endpoint). No secrets in the email.
async function sendAdminAlert(subject, lines) {
  if (IS_STAGING) { console.log('[staging] admin alert suppressed:', subject); return }
  const apiKey = process.env.BREVO_API_KEY || process.env.BREVO_KEY || process.env.SENDINBLUE_API_KEY
  if (!apiKey) return
  const to = process.env.ADMIN_ALERT_EMAIL || process.env.MPACT_ADMIN_EMAIL || 'support@creafigenius.com'
  const html = `<p>${subject}</p><ul>${lines.map(l => `<li>${l}</li>`).join('')}</ul>` +
    `<p style="color:#8a857c;font-size:13px">Full detail (admin): ${PUBLIC_URL}/api/admin/monitoring</p>`
  await fetch('https://api.brevo.com/v3/smtp/email', { method: 'POST',
    headers: { accept: 'application/json', 'api-key': apiKey, 'content-type': 'application/json' },
    body: JSON.stringify({ sender: { name: "Crea'fi Genius Monitoring", email: process.env.BREVO_SENDER_EMAIL || 'support@creafigenius.com' }, to: [{ email: to }], subject, htmlContent: html }) }).catch(() => {})
}
async function monitoringScan() {
  if (!pool) return
  try {
    const m = await computeMonitoring()
    const sig = JSON.stringify({ o: m.orphanedEnrollments.length, d: m.duplicateEnrollments.length, a: m.autoCreatedPlans.length, c: m.conflictingEntitlements.length, t: m.misTaggedContent.length, f: m.counts.flags })
    const last = (await getState('monitoringAlertSig'))
    if (m.anomalyCount > 0 && sig !== last) {
      await sendAdminAlert('Crea’fi entitlement monitoring: anomalies detected', [
        `Provision flags (unknown price IDs / failed provisioning / missing plans): ${m.counts.flags}`,
        `Orphaned enrollments: ${m.orphanedEnrollments.length}`,
        `Duplicate active enrollments: ${m.duplicateEnrollments.length}`,
        `Unauthorized/auto-created plans: ${m.autoCreatedPlans.length}`,
        `Conflicting entitlements: ${m.conflictingEntitlements.length}`,
        `Mis-tagged content (unknown tier / lesson-vs-course mismatch): ${m.misTaggedContent.length}`,
      ])
      await setState('monitoringAlertSig', sig)
    } else if (m.anomalyCount === 0 && last) {
      await setState('monitoringAlertSig', '')   // reset so the next occurrence re-alerts
    }
  } catch (e) { console.error('monitoringScan error', e?.message) }
}
if (process.env.DATABASE_URL) {
  setTimeout(monitoringScan, 60 * 1000)                 // once shortly after boot
  setInterval(monitoringScan, 6 * 60 * 60 * 1000)       // every 6 hours
}

// ─── Affiliate program ────────────────────────────────────────────────────────
const AFFILIATE_SITE = (process.env.CREAFI_SITE_URL || 'https://creafigenius.com').replace(/\/$/, '')
const normHandle = (s = '') => String(s).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 64)
const affLink = (h) => `${AFFILIATE_SITE}/join?ref=${h}`
// Community scope for admins: platform admins see everything (null), owners/admins see their own community.
const adminScope = (u) => (u.role === 'platform_admin' ? null : (u.community_id || '__none__'))

async function assignHandle(communityId, name, email) {
  const [ex] = await pool.query('SELECT handle FROM affiliates WHERE community_id=? AND email=? LIMIT 1', [communityId, email])
  if (ex.length) return ex[0].handle
  const base = normHandle(name) || normHandle((email || '').split('@')[0]) || 'member'
  let h = base, n = 2
  for (let i = 0; i < 200; i++) { const [c] = await pool.query('SELECT 1 FROM affiliates WHERE community_id=? AND handle=? LIMIT 1', [communityId, h]); if (!c.length) break; h = base + n; n++ }
  return h
}

// Assign (or fetch) this member's own affiliate handle+link. Called server-to-server by onboarding.
app.post('/api/affiliates/assign', needDb, async (req, res) => {
  if (!process.env.MPACT_API_KEY || req.headers['x-api-key'] !== process.env.MPACT_API_KEY) return res.status(401).json({ error: 'Bad API key' })
  const communityId = String(req.body.communityId || 'creafi')
  const email = String(req.body.email || '').trim().toLowerCase()
  const name = String(req.body.name || '').trim() || email
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: 'Bad email' })
  const handle = await assignHandle(communityId, name, email)
  const [u] = await pool.query('SELECT id FROM hub_users WHERE email=? LIMIT 1', [email])
  await pool.query(`INSERT INTO affiliates (community_id,handle,name,email,member_user_id) VALUES (?,?,?,?,?)
    ON DUPLICATE KEY UPDATE name=VALUES(name), email=VALUES(email), member_user_id=COALESCE(VALUES(member_user_id),member_user_id)`,
    [communityId, handle, name, email, u.length ? u[0].id : null])
  res.json({ handle, link: affLink(handle) })
})

// Record a paid referral, crediting the affiliate whose handle came in via ?ref=. Server-to-server.
app.post('/api/referrals', needDb, async (req, res) => {
  if (!process.env.MPACT_API_KEY || req.headers['x-api-key'] !== process.env.MPACT_API_KEY) return res.status(401).json({ error: 'Bad API key' })
  const communityId = String(req.body.communityId || 'creafi')
  const handle = normHandle(req.body.refHandle || '')
  const referredEmail = String(req.body.referredEmail || '').trim().toLowerCase()
  const referredName = String(req.body.referredName || '').trim()
  const amount = Number.isFinite(+req.body.amount) ? Math.round(+req.body.amount) : 75
  const installmentsTotal = Math.max(1, Number(req.body.installmentsTotal) || 1)
  const plan = String(req.body.plan || (installmentsTotal > 1 ? 'installment' : 'paid_in_full')).slice(0, 24)
  const subscriptionId = String(req.body.subscriptionId || '') || null
  const cleared = installmentsTotal > 1 ? 0 : 1   // pay-in-full is safe to pay right away; plans clear on completion
  if (!handle) return res.json({ ok: false, reason: 'no ref' })
  const [aff] = await pool.query('SELECT * FROM affiliates WHERE community_id=? AND handle=? LIMIT 1', [communityId, handle])
  if (!aff.length) return res.json({ ok: false, reason: 'unknown handle' })
  const a = aff[0]
  // Idempotent: don't double-credit the same referred member for the same affiliate.
  const [dupe] = await pool.query('SELECT id FROM referrals WHERE community_id=? AND affiliate_handle=? AND referred_email=? LIMIT 1', [communityId, handle, referredEmail])
  if (dupe.length) return res.json({ ok: true, duplicate: true, affiliate: { handle, name: a.name, email: a.email } })
  const id = `r${Date.now()}${Math.floor(Math.random() * 1000)}`
  await pool.query(`INSERT INTO referrals (id,community_id,affiliate_handle,affiliate_name,affiliate_email,referred_email,referred_name,amount,status,plan,installments_total,installments_paid,cleared,subscription_id)
    VALUES (?,?,?,?,?,?,?,?, 'owed', ?,?,1,?,?)`, [id, communityId, handle, a.name, a.email, referredEmail, referredName, amount, plan, installmentsTotal, cleared, subscriptionId])
  res.json({ ok: true, referralId: id, cleared: !!cleared, affiliate: { handle, name: a.name, email: a.email } })
})

// Payment-plan progress: the Crea'fi installment webhook calls this on each collected payment so a
// referral only "clears" (becomes safe to pay out) when the full plan is collected. Server-to-server.
app.post('/api/referrals/progress', needDb, async (req, res) => {
  if (!process.env.MPACT_API_KEY || req.headers['x-api-key'] !== process.env.MPACT_API_KEY) return res.status(401).json({ error: 'Bad API key' })
  const subscriptionId = String(req.body.subscriptionId || '')
  if (!subscriptionId) return res.status(400).json({ error: 'subscriptionId required' })
  const paidN = Math.max(0, Number(req.body.installmentsPaid) || 0)
  const totalN = Math.max(1, Number(req.body.installmentsTotal) || 1)
  const cleared = req.body.cleared != null ? (req.body.cleared ? 1 : 0) : (paidN >= totalN ? 1 : 0)
  const [r] = await pool.query(`UPDATE referrals SET installments_paid=?, installments_total=?, cleared=? WHERE subscription_id=?`,
    [paidN, totalN, cleared, subscriptionId])
  res.json({ ok: true, updated: r.affectedRows, cleared: !!cleared })
})

// ─── Admin: signups + referral ledger (community-scoped) ──────────────────────
app.get('/api/admin/stats', needDb, auth, async (req, res) => {
  if (!isAdmin(req.user)) return res.status(403).json({ error: 'Admin only' })
  const scope = adminScope(req.user)
  const where = scope ? 'WHERE community_id=?' : ''
  const args = scope ? [scope] : []
  const [[cnt]] = await pool.query(`SELECT COUNT(*) AS n FROM hub_users ${where ? where + " AND role<>'platform_admin'" : "WHERE role<>'platform_admin'"}`, args)
  const [recent] = await pool.query(`SELECT name,email,community_id,created_at,last_login_at FROM hub_users ${where ? where + " AND role<>'platform_admin'" : "WHERE role<>'platform_admin'"} ORDER BY created_at DESC LIMIT 25`, args)
  const w2 = scope ? 'WHERE community_id=? AND' : 'WHERE'
  const [[owed]] = await pool.query(`SELECT COALESCE(SUM(amount),0) AS amt, COUNT(*) AS n FROM referrals ${w2} status='owed'`, args)
  const [[ready]] = await pool.query(`SELECT COALESCE(SUM(amount),0) AS amt, COUNT(*) AS n FROM referrals ${w2} status='owed' AND cleared=1`, args)
  const [[pending]] = await pool.query(`SELECT COALESCE(SUM(amount),0) AS amt, COUNT(*) AS n FROM referrals ${w2} status='owed' AND cleared=0`, args)
  res.json({ userCount: cnt.n, recentSignups: recent, owedAmount: owed.amt, owedCount: owed.n, readyAmount: ready.amt, readyCount: ready.n, pendingAmount: pending.amt, pendingCount: pending.n })
})

app.get('/api/admin/referrals', needDb, auth, async (req, res) => {
  if (!isAdmin(req.user)) return res.status(403).json({ error: 'Admin only' })
  const scope = adminScope(req.user)
  const [rows] = await pool.query(`SELECT * FROM referrals ${scope ? 'WHERE community_id=?' : ''} ORDER BY (status='owed') DESC, created_at DESC LIMIT 500`, scope ? [scope] : [])
  res.json({ referrals: rows })
})

app.post('/api/admin/referrals/:id/paid', needDb, auth, async (req, res) => {
  if (!isAdmin(req.user)) return res.status(403).json({ error: 'Admin only' })
  const scope = adminScope(req.user)
  const paid = req.body && req.body.status === 'owed' ? 'owed' : 'paid'
  const [r] = await pool.query(`UPDATE referrals SET status=?, paid_at=${paid === 'paid' ? 'NOW()' : 'NULL'} WHERE id=? ${scope ? 'AND community_id=?' : ''}`,
    scope ? [paid, req.params.id, scope] : [paid, req.params.id])
  if (!r.affectedRows) return res.status(404).json({ error: 'Not found' })
  res.json({ ok: true, status: paid })
})

// ─── Shared state ─────────────────────────────────────────────────────────────
app.get('/api/state', needDb, auth, async (req, res) => {
  const [rows] = await pool.query('SELECT k, v FROM hub_state')
  const out = {}
  for (const r of rows) if (SHARED_KEYS.includes(r.k)) out[r.k] = JSON.parse(r.v)
  // Content protection: a non-admin only receives lesson CONTENT for tiers they're
  // entitled to (plus free previews). Course & module metadata (titles, etc.) stay,
  // so the storefront can still show locked courses with a buy CTA — but the actual
  // teaching content of a course they haven't paid for never leaves the server.
  const entitled = await userEntitledTiers(req.user)
  if (entitled && Array.isArray(out.lessons)) {
    out.lessons = out.lessons.filter(l => l && (l.isFreePreview || !l.communityId || entitled.has(l.communityId)))
  }
  const CRED_RE = /https?:\/\/|zoom\.|meet\.google|teams\.microsoft|\bpwd=|passcode|meeting id/i
  // Same gate for call/course replays — mirrors the calendar below: a locked-tier recording
  // stays VISIBLE in The Lab (title/date/session type/topic + a lock) so members see what
  // they're missing, but the recording itself never leaves the server. videoUrl is blanked and
  // any link pasted into the notes is redacted, so an unentitled member can't reach the video
  // (nor its YouTube id). locked:true lets the UI render the lock without re-deriving tiers.
  // The UI lock is cosmetic; THIS strip is the real gate.
  if (entitled && Array.isArray(out.replays)) {
    out.replays = out.replays.map(r => {
      if (!r || !r.communityId || entitled.has(r.communityId)) return r
      const stripped = { ...r, videoUrl: '', locked: true }
      if (stripped.notes && CRED_RE.test(stripped.notes)) stripped.notes = ''
      return stripped
    })
  }
  // Calendar events stay VISIBLE to everyone (locked ones show title/date/time so members see
  // what they're missing), but the join CREDENTIALS of a tier they don't own never leave the
  // server: strip liveUrl (Zoom link carries the meeting id + passcode) and redact any meeting
  // link pasted into the description. This is the real gate — the UI lock is only cosmetic.
  if (entitled && Array.isArray(out.events)) {
    out.events = out.events.map(e => {
      if (!e || !e.communityId || entitled.has(e.communityId)) return e
      const stripped = { ...e, liveUrl: '' }
      if (stripped.description && CRED_RE.test(stripped.description)) stripped.description = ''
      return stripped
    })
  }
  res.json(out)
})

// Public (no-auth) purchase info for an in-app-checkout tier. Logged-out visitors
// can't call /api/state (auth-gated), so the shareable /join/:id page fetches just
// the safe, public fields it needs to show the price card and start Stripe checkout.
app.get('/api/join/:id', needDb, async (req, res) => {
  const id = String(req.params.id || '')
  const communities = (await getState('communities')) || []
  const plans = (await getState('plans')) || []
  const community = communities.find(c => c && (c.id === id || c.slug === id))
  if (!community || community.checkout !== 'in-app') return res.status(404).json({ error: 'Not available' })
  const active = plans.filter(p => p && p.communityId === community.id && p.isActive)
  if (!active.length) return res.status(404).json({ error: 'No active plan' })
  const pub = (plan) => ({
    id: plan.id, name: plan.name, price: plan.price, interval: plan.interval,
    description: plan.description || '',
    installments: Number(plan.installments) || 0,
    stripePriceId: plan.stripePriceId || '',
    features: Array.isArray(plan.features) ? plan.features : [],
  })
  res.json({
    community: { id: community.id, slug: community.slug, name: community.name, description: community.description, color: community.color, logoUrl: community.logoUrl },
    plan: pub(active[0]),      // backward-compat: first active plan
    plans: active.map(pub),    // all active plans (e.g. Pay in Full + 5-Month Plan)
  })
})

app.put('/api/state/:key', needDb, auth, async (req, res) => {
  const key = req.params.key
  if (!SHARED_KEYS.includes(key)) return res.status(400).json({ error: 'Unknown key' })
  if (ADMIN_KEYS.has(key) && !isAdmin(req.user)) return res.status(403).json({ error: 'Admin only' })
  let value = req.body?.value
  if (value === undefined) return res.status(400).json({ error: 'Missing value' })
  if (MERGE_KEYS.has(key) && !isAdmin(req.user)) value = mergeById(await getState(key), value)
  // Anti-wipe guard: refuse a write that drastically shrinks a protected collection — the
  // signature of a stale tab/device overwriting with old/empty state (what wiped the calendar).
  // A normal edit changes a couple of items; a wipe collapses it. ?force=1 allows a real bulk delete.
  if (WIPE_GUARD_KEYS.has(key) && Array.isArray(value) && req.query.force !== '1') {
    const current = await getState(key)
    if (Array.isArray(current) && current.length >= 5 && value.length < current.length * 0.35) {
      return res.status(409).json({ error: 'stale_write_blocked', message: `Refused to shrink "${key}" from ${current.length} to ${value.length} items — looks like a stale overwrite. Reload and retry, or pass ?force=1 for an intentional bulk delete.`, currentCount: current.length, incomingCount: value.length })
    }
  }
  // Content-tag validation (audit §4): never persist a lesson/course/event/replay gated to an
  // unknown entitlement tier — that silently hides it from everyone (or leaks it if the bad value
  // ever matched a real tier). Blocks the bad publish so the admin fixes the tag and re-saves.
  const tagViolations = invalidContentTags(key, value)
  if (tagViolations.length) {
    return res.status(422).json({ error: 'invalid_content_tier', message: `Refused to save "${key}": ${tagViolations.length} item(s) tagged to an unknown tier (must be ${[...CONTENT_TIERS].join(', ')}, or left blank for free/public).`, items: tagViolations.slice(0, 20) })
  }
  await setState(key, value)
  res.json({ ok: true })
})

app.get('/api/users', needDb, auth, async (req, res) => {
  if (!isAdmin(req.user)) return res.status(403).json({ error: 'Admin only' })
  const [rows] = await pool.query('SELECT * FROM hub_users ORDER BY created_at DESC')
  res.json({ users: rows.map(publicUser) })
})

// ─── Stripe Checkout + Brevo blast (unchanged) ────────────────────────────────
// Absolute URL to the brand logo, shown on the Stripe checkout page and the invoice/receipt.
// Must be public (Stripe fetches it), so never use a localhost origin.
const BRAND_LOGO_URL = `${PUBLIC_URL.replace(/\/$/, '')}/creafi-logo.png`
app.post('/api/create-checkout-session', async (req, res) => {
  if (!stripe) return res.status(503).json({ error: 'Stripe not configured' })
  const { planName, price, interval, communityId, communityName, email, successPath, cancelPath, priceId } = req.body
  const origin = req.headers.origin || `https://${req.headers.host}`
  // Only accept single-leading-slash relative return paths (no open redirects).
  const safePath = (p, fallback) => (typeof p === 'string' && /^\/(?!\/)/.test(p)) ? p : fallback
  try {
    // A persisted Stripe Price (priceId) decides mode and carries its own metadata.installments,
    // which the creafigenius.com webhook uses to auto-stop an N-pay plan after the final payment.
    // Without a priceId we build an ad-hoc price_data line (one-time or open-ended subscription).
    let isSubscription = interval === 'month' || interval === 'year'
    if (priceId) {
      const p = await stripe.prices.retrieve(String(priceId))
      isSubscription = p.type === 'recurring'
    }
    // Carried onto checkout.session.completed so the webhook grants the right tier.
    const metadata = {
      source:      'mpact-app',   // lets our webhook ignore creafigenius.com's own sessions (shared Stripe account)
      communityId: String(communityId || ''),
      planName:    String(planName || 'Membership'),
      price:       String(price ?? ''),
      interval:    String(interval || 'once'),
      ...(priceId ? { priceId: String(priceId) } : {}),   // carried to the webhook for price-ID-driven tiering
    }
    const lineItem = priceId
      ? { price: String(priceId), quantity: 1 }
      : { price_data: { currency: 'usd', product_data: { name: `${communityName} — ${planName} Plan`, images: [BRAND_LOGO_URL] }, unit_amount: Math.round(price * 100), ...(isSubscription && { recurring: { interval: interval === 'year' ? 'year' : 'month' } }) }, quantity: 1 }
    const session = await stripe.checkout.sessions.create({
      payment_method_types: ['card'],
      line_items: [lineItem],
      mode: isSubscription ? 'subscription' : 'payment',
      metadata,
      ...(isSubscription ? { subscription_data: { metadata } } : {}),
      ...(email ? { customer_email: String(email) } : {}),
      success_url: `${origin}${safePath(successPath, `/community/${communityId}/members?payment=success`)}`,
      cancel_url:  `${origin}${safePath(cancelPath,  `/community/${communityId}/pricing`)}`,
    })
    res.json({ url: session.url })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

app.post('/api/send-email-blast', async (req, res) => {
  const b = req.body || {}
  // Prefer server-side Brevo creds from Railway env (key never leaves the server);
  // fall back to client-provided settings (legacy). Sender defaults to the Crea'fi support inbox.
  const apiKey      = process.env.BREVO_API_KEY || process.env.BREVO_KEY || process.env.SENDINBLUE_API_KEY || b.apiKey
  const senderEmail = process.env.BREVO_SENDER_EMAIL || b.senderEmail || 'support@creafigenius.com'
  const senderName  = process.env.BREVO_SENDER_NAME  || b.senderName  || "Crea'fi Genius"
  const { subject, htmlContent, recipients } = b
  if (!apiKey)              return res.status(400).json({ error: 'Email is not configured yet — add BREVO_API_KEY in Railway.' })
  if (!senderEmail)         return res.status(400).json({ error: 'Sender email required' })
  if (!recipients?.length)  return res.status(400).json({ error: 'No recipients provided' })
  try {
    const response = await fetch('https://api.brevo.com/v3/smtp/email', { method: 'POST', headers: { accept: 'application/json', 'api-key': apiKey, 'content-type': 'application/json' },
      body: JSON.stringify({ sender: { name: senderName, email: senderEmail }, to: recipients.map(r => ({ email: r.email, name: r.name || r.email })), subject, htmlContent }) })
    if (!response.ok) { const err = await response.json(); return res.status(response.status).json({ error: err.message || 'Brevo error' }) }
    res.json({ success: true, messageId: (await response.json()).messageId })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// ─── Early-access waitlist (marketing site) ───────────────────────────────────
app.post('/api/waitlist', needDb, async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase()
  const name = String(req.body?.name || '').trim().slice(0, 120)
  if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: 'Please add your name and a valid email.' })
  const entry = { id: `wl${Date.now()}`, name, email, community: String(req.body?.community || '').trim().slice(0, 160), about: String(req.body?.about || '').trim().slice(0, 1000), createdAt: new Date().toISOString(), ip: req.headers['x-forwarded-for'] || req.ip }
  const list = (await getState('waitlist')) || []
  if (list.length >= 5000) return res.status(429).json({ error: 'The list is full for now.' })
  const rest = list.filter(x => x.email !== email)
  await setState('waitlist', [...rest, entry])
  res.json({ ok: true })
})
app.get('/api/waitlist', needDb, auth, async (req, res) => {
  if (!isAdmin(req.user)) return res.status(403).json({ error: 'Admin only' })
  res.json({ waitlist: ((await getState('waitlist')) || []).slice().reverse() })
})

// ─── Ask Chad (strategy coach) — proxy to the Crea'fi Ask-Chad backend ────────
// A logged-in member asks a question; we forward it to the Ask-Chad backend with the shared key
// (server-side only, never exposed to the client). Membership is proven by the JWT (auth middleware).
app.post('/api/ask-chad', needDb, auth, async (req, res) => {
  const { question, history, moduleContext } = req.body || {}
  if (!question || typeof question !== 'string' || !question.trim()) return res.status(400).json({ error: 'A question is required' })
  const base = process.env.ASK_CHAD_API_URL || 'https://pulsebyaim.com'
  const key = process.env.ASK_CHAD_KEY
  if (!key) return res.status(503).json({ error: 'Ask Chad is not configured yet' })
  try {
    const r = await fetch(`${base}/api/creafi/ask-chad`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-ask-chad-key': key },
      body: JSON.stringify({
        question: question.slice(0, 4000),
        history: Array.isArray(history) ? history.slice(-10) : undefined,
        moduleContext: typeof moduleContext === 'string' ? moduleContext.slice(0, 200) : undefined,
        studentId: req.user?.email || String(req.user?.id || ''),
      }),
    })
    const data = await r.json().catch(() => ({}))
    if (!r.ok) return res.status(502).json({ error: data?.error || 'Ask Chad is unavailable right now. Try again in a moment.' })
    return res.json({ answer: data.answer || '', flaggedForChad: !!data.flaggedForChad })
  } catch {
    return res.status(502).json({ error: 'Ask Chad is unavailable right now. Try again in a moment.' })
  }
})

app.all('/api/*', (_req, res) => res.status(404).json({ error: 'Not found' }))

// ─── Static app + subdomain injection ─────────────────────────────────────────
app.use(express.static(join(__dirname, 'dist'), { index: false }))  // '/' falls through to the injecting handler below
const PRIMARY_DOMAINS = ['mpact.net', 'ourmpact.com', 'localhost', 'mpact-production.up.railway.app']
function getCommunityIdentifier(host) {
  const hostname = (host || '').split(':')[0], parts = hostname.split('.')
  if (PRIMARY_DOMAINS.includes(hostname) || parts[0] === 'www' || hostname.endsWith('.up.railway.app')) return null
  if (PRIMARY_DOMAINS.some(d => hostname.endsWith('.' + d))) return parts[0]
  if (parts.length >= 2 && hostname !== 'localhost') return hostname
  return null
}
let brandCache = { at: 0, list: [] }
async function communityBrand(identifier) {
  if (!pool) return null
  if (Date.now() - brandCache.at > 30000) {
    try { brandCache = { at: Date.now(), list: (await getState('communities')) || [] } } catch { brandCache.at = Date.now() }
  }
  const c = brandCache.list.find(c => c.id === identifier || c.slug === identifier || c.customDomain === identifier)
  return c ? { id: c.id, name: c.name, logoUrl: c.logoUrl || null, faviconUrl: c.faviconUrl || c.logoUrl || null, color: c.color || null, joinUrl: c.joinUrl || null, description: c.description || '' } : null
}

// Marketing site: the front page of ourmpact.com (apex + www). The app lives at /dashboard, /login, ….
const MARKETING_HOSTS = ['ourmpact.com', 'www.ourmpact.com', 'localhost']
app.use('/marketing', express.static(join(__dirname, 'marketing'), { index: false }))
app.get('/', (req, res, next) => {
  const hostname = (req.headers.host || '').split(':')[0]
  if (!MARKETING_HOSTS.includes(hostname)) return next()
  res.sendFile(join(__dirname, 'marketing', 'index.html'))
})

app.get('*', async (req, res) => {
  const indexPath = join(__dirname, 'dist', 'index.html')
  const communityId = getCommunityIdentifier(req.headers.host)
  if (communityId) {
    try {
      const brand = await communityBrand(communityId)
      const inject = `<script>window.__MPACT_COMMUNITY__=${JSON.stringify(communityId)};window.__MPACT_BRAND__=${JSON.stringify(brand)}</script>`
      let html = readFileSync(indexPath, 'utf8').replace('<head>', `<head>${inject}`)
      if (brand?.name) html = html.replace(/<title>[^<]*<\/title>/, `<title>${brand.name.replace(/[<>&]/g, '')}</title>`)
      if (brand?.faviconUrl) {
        const fav = String(brand.faviconUrl).replace(/["'<>]/g, '')
        html = html.replace(/<link rel="apple-touch-icon"[^>]*>/g, '').replace(/<link rel="icon"[^>]*>/g, '')
          .replace('</head>', `<link rel="icon" href="${fav}"><link rel="apple-touch-icon" href="${fav}"></head>`)
      }
      res.setHeader('Content-Type', 'text/html'); return res.send(html)
    } catch {}
  }
  res.sendFile(indexPath)
})

const PORT = process.env.PORT || 8080
initDb().catch(e => console.error('DB init failed:', e.message)).finally(() => app.listen(PORT, () => console.log(`Server running on port ${PORT}`)))
