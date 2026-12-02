#!/usr/bin/env node
// Regression guard for membership entitlements. Runs on `prebuild`, so a change that reverses
// the Lite/Full permission rules (or lets an ambiguous purchase grant full access) FAILS the
// build and blocks deployment. This encodes the Dec-2026 incident so it cannot silently recur.
import { entitledTierSet, STOREFRONT_TIERS, FULL_ACCESS_TIERS } from '../src/lib/entitlements.js'
import { resolveTier, hubForTier } from '../src/lib/provisioning.js'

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

ok(!entitledTierSet(noEnrollCreafi).has('creafi'), 'No-enrollment + home creafi does NOT grant premium')
ok(entitledTierSet(noEnrollLite).has('creafi-lite'), 'No-enrollment + home creafi-lite keeps Lite (non-premium fallback)')
ok(STOREFRONT_TIERS.every(t => entitledTierSet(adminUser).has(t)), 'Admin sees all storefront tiers')

console.log('Provisioning tier resolution:')
ok(resolveTier({ planName: "Crea'fi Lite", amount: 27, interval: 'month' }) === 'creafi-lite', 'Lite plan → creafi-lite')
ok(resolveTier({ communityId: 'creafi', planName: 'Membership' }) === null, 'Bare creafi + generic "Membership" → null (flagged, not full)')
ok(resolveTier({ communityId: 'creafi', planName: 'Solo' }) === 'creafi', 'Solo plan → creafi (full)')
ok(resolveTier({ communityId: 'creafi', planName: 'Pair' }) === 'creafi', 'Pair plan → creafi (full)')
ok(resolveTier({ planName: '1-on-1' }) === 'creafi', '1-on-1 plan → creafi (full)')
ok(resolveTier({ tier: 'creafi-lite' }) === 'creafi-lite', 'Explicit creafi-lite tier honored')
ok(resolveTier({ planName: 'Pay in Full', amount: 1500 }) === 'creafi-mastermind' || resolveTier({ planName: 'Mastermind Pay in Full' }) === 'creafi-mastermind', 'Mastermind plan → creafi-mastermind')
ok(resolveTier({ communityId: 'creafi', amount: 17, interval: 'month' }) === 'creafi-lite', '$17/mo → creafi-lite')
ok(resolveTier({ communityId: 'creafi' }) === null, 'Bare creafi, no plan → null (never auto-full)')
ok(hubForTier('creafi-lite') === 'creafi' && hubForTier('creafi-mastermind') === 'creafi', 'All Crea’fi tiers share the creafi hub')

if (failures) { console.error(`\nENTITLEMENT GUARD FAILED: ${failures} check(s). Build blocked.`); process.exit(1) }
console.log('\nEntitlement guard passed.')
