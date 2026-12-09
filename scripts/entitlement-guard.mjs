#!/usr/bin/env node
// Regression + deployment-safety guard for membership entitlements. Runs on `prebuild`, so a change
// that reverses the Lite/Full rules, lets an ambiguous/amount-based purchase grant access, or strips
// the server-side gates FAILS the build and blocks deployment. Encodes the Dec-2026 incident so it
// cannot silently recur.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { entitledTierSet, isStorefrontTier, STOREFRONT_TIERS, FULL_ACCESS_TIERS, TIER_GRANTS } from '../src/lib/entitlements.js'
import { resolveTier, hubForTier, PRICE_TIER_MAP } from '../src/lib/provisioning.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
let failures = 0
const ok = (cond, msg) => { if (!cond) { console.error('  ✗ ' + msg); failures++ } else { console.log('  ✓ ' + msg) } }

const liteMember = { currentUser: { role: 'member', memberId: 'mL' }, member: { id: 'mL', communityId: 'creafi' },
  enrollments: [{ status: 'active', memberId: 'mL', communityId: 'creafi-lite' }] }
const fullMember = { currentUser: { role: 'member', memberId: 'mF' }, member: { id: 'mF', communityId: 'creafi' },
  enrollments: [{ status: 'active', memberId: 'mF', communityId: 'creafi' }] }
const mmMember = { currentUser: { role: 'member', memberId: 'mM' }, member: { id: 'mM', communityId: 'creafi' },
  enrollments: [{ status: 'active', memberId: 'mM', communityId: 'creafi-mastermind' }] }
const noEnrollCreafi = { currentUser: { role: 'member', memberId: 'mN' }, member: { id: 'mN', communityId: 'creafi' }, enrollments: [] }
const noEnrollLite = { currentUser: { role: 'member', memberId: 'mNL' }, member: { id: 'mNL', communityId: 'creafi-lite' }, enrollments: [] }
const adminUser = { currentUser: { role: 'platform_admin' }, member: null, enrollments: [] }

console.log('Entitlement rules:')
const lite = entitledTierSet(liteMember)
ok(lite.has('creafi-lite'), 'Lite member unlocks creafi-lite')
ok(!lite.has('creafi'), 'Lite member does NOT unlock full creafi')
const full = entitledTierSet(fullMember)
ok(full.has('creafi') && full.has('creafi-lite'), 'Full member unlocks everything')
const mm = entitledTierSet(mmMember)
ok(STOREFRONT_TIERS.every(t => mm.has(t)), 'Mastermind unlocks every storefront tier')
// Group Mastermind ($3,500 / 6×$583.34) — top tier: full + Lite + the shared Mastermind community + itself.
const groupMember = { currentUser: { role: 'member', memberId: 'mG' }, member: { id: 'mG', communityId: 'creafi' },
  enrollments: [{ status: 'active', memberId: 'mG', communityId: 'creafi-group' }] }
const grp = entitledTierSet(groupMember)
ok(grp.has('creafi') && grp.has('creafi-lite') && grp.has('creafi-mastermind') && grp.has('creafi-group'),
  'Group Mastermind unlocks full course + Lite + the shared Mastermind community + itself')
ok(TIER_GRANTS['creafi-group']?.includes('creafi-mastermind'), 'Group grant map opens the Mastermind community (shared room)')
ok(!entitledTierSet(noEnrollCreafi).has('creafi'), 'No-enrollment + home creafi does NOT grant premium')
ok(entitledTierSet(noEnrollLite).has('creafi-lite'), 'No-enrollment + home creafi-lite keeps Lite (non-premium fallback)')
ok(STOREFRONT_TIERS.every(t => entitledTierSet(adminUser).has(t)), 'Admin sees all storefront tiers')
// Per-entitlement billing: a lapsed/canceled enrollment grants NOTHING for that tier (audit §5).
const lapsedLite = { currentUser: { role: 'member', memberId: 'mX' }, member: { id: 'mX', communityId: 'creafi' },
  enrollments: [{ status: 'canceled', memberId: 'mX', communityId: 'creafi-lite' }] }
ok(!entitledTierSet(lapsedLite).has('creafi-lite'), 'Canceled enrollment does NOT grant its tier (billing lapse ⇒ no paid access)')
const mixed = { currentUser: { role: 'member', memberId: 'mZ' }, member: { id: 'mZ', communityId: 'creafi' },
  enrollments: [{ status: 'active', memberId: 'mZ', communityId: 'creafi' }, { status: 'canceled', memberId: 'mZ', communityId: 'creafi-mastermind' }] }
ok(entitledTierSet(mixed).has('creafi'), 'A lapsed Mastermind does NOT remove an active full-Genius entitlement (multi-entitlement preserved)')

// ── Calendar / Live Call credential lock (Dec-2026 "Wednesday Money Maker" incident) ──
// A storefront calendar shows EVERY tier's events, but the Zoom link is withheld from a member
// who isn't entitled to that event's tier. This mirrors CommunityView.eventLocked EXACTLY:
//   eventLocked = isStorefrontTier(calendarCommunity) && !isAdmin && !entitled.has(event.communityId)
// Incident: the Wednesday "Money Maker Sales Training" (a Genius-only, creafi-tier call) had been
// set to 'creafi-lite', so Lite members were being sent its Zoom link. These assertions lock in
// that a Lite member sees a creafi-tier call as LOCKED while their own creafi-lite calls stay open.
console.log('Calendar live-call credential lock (per-tier):')
const eventLocked = (calendarCommunity, isAdmin, entitled, eventTier) =>
  isStorefrontTier(calendarCommunity) && !isAdmin && !entitled.has(eventTier)
const liteEnt = entitledTierSet(liteMember)
ok(eventLocked('creafi', false, liteEnt, 'creafi'),
  'Lite member: a Genius-only (creafi) call — e.g. Wednesday Money Maker — is LOCKED (no Zoom link)')
ok(!eventLocked('creafi', false, liteEnt, 'creafi-lite'),
  'Lite member: their own Lite (creafi-lite) calls stay OPEN')
ok(!eventLocked('creafi', false, entitledTierSet(fullMember), 'creafi'),
  'Full Genius member: Genius-only calls are OPEN')
ok(!eventLocked('creafi', true, new Set(), 'creafi'),
  'Admin: never locked out of any calendar event')

console.log('Provisioning tier resolution (price-ID / metadata driven, NEVER amount):')
// Crea'fi Genius LLC (acct_1UFpoRCawlfhuv6p) LIVE price IDs — the CORRECT account (NOT Pulse).
const LITE17 = 'price_1Ug9C7Cawlfhuv6ps4pwl0mo'       // Crea'fi RE $17/mo (BF)
const LITE27 = 'price_1UiRUHCawlfhuv6p1qZTlNzo'       // Crea'fi Lite $27/mo (standard)
const MM_PRICE = 'price_1Udyg4Cawlfhuv6pCooJMQsc'     // 1-on-1 $1,500 Mastermind
const GENIUS_PRICE = 'price_1UT0SeCawlfhuv6peUp7EbOe' // $47/mo full Genius
ok(PRICE_TIER_MAP[LITE17] === 'creafi-lite' && PRICE_TIER_MAP[LITE27] === 'creafi-lite', 'Lite $17 + $27 price IDs map to creafi-lite')
ok(PRICE_TIER_MAP[MM_PRICE] === 'creafi-mastermind', 'Mastermind (1-on-1) price ID is mapped')
ok(PRICE_TIER_MAP[GENIUS_PRICE] === 'creafi', 'Genius $47 price ID is mapped to full creafi')
ok(resolveTier({ priceId: LITE27 }) === 'creafi-lite', '$27 standard Lite price → creafi-lite')
ok(resolveTier({ priceId: MM_PRICE }) === 'creafi-mastermind', 'Mastermind price → creafi-mastermind')
ok(resolveTier({ priceId: GENIUS_PRICE }) === 'creafi', 'Genius $47 price → creafi (full)')
ok(resolveTier({ priceTier: 'creafi-lite', priceId: GENIUS_PRICE, amount: 9999 }) === 'creafi-lite', 'Stripe price.metadata.tier wins over everything (even a full price id / huge amount)')
ok(resolveTier({ priceId: 'price_does_not_exist' }) === null, 'Unknown price ID → null (flagged, not full)')
ok(!Object.keys(PRICE_TIER_MAP).some(id => /2ejxCaLu7p/.test(id)), 'No Pulse-account (…2ejxCaLu7p) price IDs in the map — Crea’fi uses its own account')
ok(Object.keys(PRICE_TIER_MAP).every(id => /Cawlfhuv6p/.test(id)), 'Every mapped price ID belongs to the Crea’fi Genius LLC account')
ok(resolveTier({ tier: 'creafi-lite' }) === 'creafi-lite', 'Explicit creafi-lite tier honored')
ok(resolveTier({ planName: "Crea'fi Lite" }) === 'creafi-lite', 'Lite plan name → creafi-lite')
ok(resolveTier({ planName: 'Solo' }) === 'creafi' && resolveTier({ planName: 'Pair' }) === 'creafi', 'Solo/Pair plan names → creafi (full)')
ok(resolveTier({ planName: '1-on-1' }) === 'creafi-mastermind', '1-on-1 plan name → creafi-mastermind')
ok(resolveTier({ planName: 'Group Mastermind — Pay in Full' }) === 'creafi-group', 'Group Mastermind plan name → creafi-group (matched BEFORE the generic mastermind rule)')
ok(resolveTier({ planName: "Crea'fi Genius Mastermind" }) === 'creafi-mastermind', 'Plain Mastermind plan name still → creafi-mastermind (group rule did not steal it)')
ok(resolveTier({ priceTier: 'creafi-group' }) === 'creafi-group', 'Stripe price metadata.tier=creafi-group is honored (authoritative signal)')
ok(hubForTier('creafi-group') === 'creafi', 'Group Mastermind shares the creafi hub (shows in the one roster)')
ok(resolveTier({ communityId: 'creafi', planName: 'Membership' }) === null, 'Bare creafi + generic "Membership" → null (flagged, not full)')
// THE amount-based-entitlement guards — these must stay null forever.
ok(resolveTier({ amount: 17, interval: 'month' }) === null, '$17/mo with no price/plan → null (amount NEVER grants a tier)')
ok(resolveTier({ amount: 27, interval: 'month' }) === null, '$27/mo with no price/plan → null (amount NEVER grants a tier)')
ok(resolveTier({ amount: 1500 }) === null, '$1500 with no price/plan → null (amount NEVER grants a tier)')
ok(hubForTier('creafi-lite') === 'creafi' && hubForTier('creafi-mastermind') === 'creafi', 'All Crea’fi tiers share the creafi hub')

console.log('Deployment safety (backend gates + webhook signature must be present in server.js):')
let server = ''
try { server = readFileSync(join(ROOT, 'server.js'), 'utf8') } catch { /* fail below */ }
ok(/async function auth\s*\(/.test(server), 'Backend auth middleware present')
ok(/userEntitledTiers/.test(server), 'Server-side entitlement filter (userEntitledTiers) present')
ok(/out\.lessons\s*=\s*out\.lessons\.filter/.test(server), 'Lessons gate present in /api/state')
ok(/out\.replays\s*=\s*out\.replays\.map/.test(server) && /\{ \.\.\.r, videoUrl: '', locked: true \}/.test(server), 'Replays gate present in /api/state (locked-tier recordings stay VISIBLE but videoUrl is stripped — never dropped-then-leaked)')
ok(/out\.events\s*=\s*out\.events\.map/.test(server) && /entitled\.has\(e\.communityId\)\)\s*return e/.test(server) && /liveUrl:\s*''/.test(server),
  'Events gate strips liveUrl for events whose tier the member is NOT entitled to (a Lite member never receives a Genius-only Zoom link — Wednesday Money Maker incident)')
ok(/stripe\.webhooks\.constructEvent/.test(server), 'Stripe webhook signature verification present')
ok(/processedStripeEvents/.test(server), 'Webhook event-id idempotency present')
ok(/processedSessions/.test(server), 'Business-level (session-id) idempotency present')
ok(/resolveTier\(/.test(server) && !/amount\s*<=\s*30/.test(server) && !/amt\s*<=\s*30/.test(server), 'No amount-band tier logic left in server.js')
ok(/function findApprovedPlan/.test(server) && !/async function getOrCreatePlan/.test(server), 'Provisioning references approved plans only (no auto-create)')
ok(/function computeMonitoring/.test(server) && /setInterval\(monitoringScan/.test(server), 'Automated monitoring scan + alert wired')
ok(/assertEnvSeparation/.test(server) && /staging must use a TEST Stripe key/.test(server), 'Env-separation safeguard present (staging can’t use live Stripe / prod DB)')
ok(/invalidContentTags\(/.test(server) && /invalid_content_tier/.test(server), 'Content-tag write guard present (rejects content tagged to an unknown tier)')
ok(/misTaggedContent/.test(server), 'Monitoring scans for mis-tagged content (unknown tier / lesson-vs-course mismatch)')
ok(!/status === 'revoked'\) return res\.status\(40[13]\)/.test(server), 'No account-wide login block on a billing lapse (entitlement is per-tier)')

if (failures) { console.error(`\nENTITLEMENT GUARD FAILED: ${failures} check(s). Build blocked.`); process.exit(1) }
console.log('\nEntitlement guard passed.')
