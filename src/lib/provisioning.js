// Provisioning tier resolution — the ONE place that decides which paid tier a purchase grants,
// and which shared hub a member's account lives in. Pure (no I/O) so it is unit-testable and is
// imported by both the Mpact server (server.js) and the regression guard/tests.
//
// CRITICAL INVARIANT (the Dec-2026 incident): a purchase must NEVER be resolved to the full
// 'creafi' tier from a bare/ambiguous input, and the PAYMENT AMOUNT must NEVER determine the
// tier. Every buyer used to be provisioned as communityId 'creafi', so Lite buyers got full
// access. resolveTier returns null for anything it can't map with confidence, and the caller
// then flags it for admin review and grants NOTHING.
//
// Entitlement is decided, in strict priority order, by:
//   1. The Stripe Price's own metadata.tier  (the authoritative, discount-proof signal)
//   2. A verified Stripe price-ID -> tier map (PRICE_TIER_MAP, below)
//   3. An explicit non-default `tier` field from the caller (creafi-site derives this from the
//      plan name; Lite/Solo/Pair/1-on-1 have no persisted Stripe Price, so this is their path)
//   4. The plan NAME (keyword match)
// Payment amount is deliberately NOT a factor: a Black-Friday-discounted Full membership stays
// Full, and a regular-price Lite stays Lite.

export const KNOWN_TIERS = new Set(['creafi', 'creafi-lite', 'creafi-mastermind'])

// A tier's shared hub = the HOME community its members sit in (so they show in the one admin
// roster and share the feed). Access is always the ENROLLMENT tier, never the hub.
export const HUB_OF_TIER = { 'creafi': 'creafi', 'creafi-lite': 'creafi', 'creafi-mastermind': 'creafi' }
export const hubForTier = (tier) => HUB_OF_TIER[tier] || tier

// Verified map of LIVE Stripe price IDs -> entitlement tier (audited 2026-12-02 against the live
// account). Keep this in sync with Stripe. Lite ($17 promo / $27 regular), Solo, Pair and 1-on-1
// are sold without a persisted Price object, so they are NOT here — they arrive via the explicit
// `tier` field / plan name. To make EVERY tier price-ID-driven, add a persisted Stripe Price with
// metadata.tier for each of those (see audit report) and list it here.
export const PRICE_TIER_MAP = {
  // Crea'fi Genius Mastermind (also carries metadata.tier=creafi-mastermind on Stripe)
  'price_1UbMJy2ejxCaLu7pol66IoNI': 'creafi-mastermind', // $300/mo x5
  'price_1UbMJy2ejxCaLu7pR9fJiUsZ': 'creafi-mastermind', // $1,500 one-time
  // Full Crea'fi Genius
  'price_1UT0Pt2ejxCaLu7pfsj3091R': 'creafi',            // $47/mo Crea'fi Genius (Monthly)
  'price_1UFkSg2ejxCaLu7pWmE2wNpX': 'creafi',            // $497/yr Crea'fi Community
  'price_1UFmEc2ejxCaLu7pqX3Mp4LZ': 'creafi',            // $497/yr Crea'fi
}

const normTier = (t) => (t && KNOWN_TIERS.has(t) ? t : null)

export function resolveTier({ priceId, priceTier, communityId, tier, planName } = {}) {
  // 1. Stripe Price metadata.tier — authoritative and discount-proof.
  const metaTier = normTier(priceTier)
  if (metaTier) return metaTier
  // 2. Verified price-ID map.
  if (priceId && PRICE_TIER_MAP[priceId]) return PRICE_TIER_MAP[priceId]
  // 3. Explicit non-default tier field (never trust a bare 'creafi' — that was the bug).
  const explicit = tier || communityId
  if (explicit && KNOWN_TIERS.has(explicit) && explicit !== 'creafi') return explicit
  // 4. Plan NAME keywords (amount is intentionally NOT consulted).
  const n = String(planName || '').toLowerCase()
  if (/\blite\b|re ?genius/.test(n)) return 'creafi-lite'
  if (/mastermind/.test(n)) return 'creafi-mastermind'
  if (/\b(solo|pair|1-?on-?1|one[- ]?on[- ]?one|monthly|full|genius|pay ?in ?full|5-?month)\b/.test(n)) return 'creafi'
  return null  // unknown/ambiguous → caller flags for review, grants no access
}
