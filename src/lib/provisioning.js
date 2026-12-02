// Provisioning tier resolution — the ONE place that decides which paid tier a purchase grants,
// and which shared hub a member's account lives in. Pure (no I/O) so it is unit-testable and is
// imported by both the Mpact server (server.js) and the regression guard/tests.
//
// CRITICAL INVARIANT (the Dec-2026 incident): a purchase must NEVER be resolved to the full
// 'creafi' tier from a bare/ambiguous input. Every buyer used to be provisioned as communityId
// 'creafi', so Lite buyers got full access. resolveTier returns null for anything it can't map
// with confidence, and the caller then flags it for admin review and grants NOTHING.

export const KNOWN_TIERS = new Set(['creafi', 'creafi-lite', 'creafi-mastermind'])

// A tier's shared hub = the HOME community its members sit in (so they show in the one admin
// roster and share the feed). Access is always the ENROLLMENT tier, never the hub.
export const HUB_OF_TIER = { 'creafi': 'creafi', 'creafi-lite': 'creafi', 'creafi-mastermind': 'creafi' }
export const hubForTier = (tier) => HUB_OF_TIER[tier] || tier

export function resolveTier({ communityId, tier, planName, amount, interval } = {}) {
  const explicit = tier || communityId
  // Trust an explicit NON-default tier; never trust a bare 'creafi' (that was the bug).
  if (explicit && KNOWN_TIERS.has(explicit) && explicit !== 'creafi') return explicit
  const n = String(planName || '').toLowerCase()
  if (/\blite\b|re ?genius/.test(n)) return 'creafi-lite'
  if (/mastermind/.test(n)) return 'creafi-mastermind'
  if (/\b(solo|pair|1-?on-?1|one[- ]?on[- ]?one|monthly|full|genius|pay ?in ?full|5-?month)\b/.test(n)) return 'creafi'
  const amt = Number(amount)
  if ((interval === 'month' || interval === 'year') && amt > 0 && amt <= 30) return 'creafi-lite'  // $17/$27 Lite
  return null  // unknown/ambiguous → caller flags for review, grants no access
}
