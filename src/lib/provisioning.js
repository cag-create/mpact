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

export const KNOWN_TIERS = new Set(['creafi', 'creafi-lite', 'creafi-mastermind', 'creafi-group'])

// A tier's shared hub = the HOME community its members sit in (so they show in the one admin
// roster and share the feed). Access is always the ENROLLMENT tier, never the hub.
export const HUB_OF_TIER = { 'creafi': 'creafi', 'creafi-lite': 'creafi', 'creafi-mastermind': 'creafi', 'creafi-group': 'creafi' }
export const hubForTier = (tier) => HUB_OF_TIER[tier] || tier

// Verified map of LIVE Stripe price IDs -> entitlement tier, read read-only from the **Crea'fi
// Genius LLC** account (acct_1UFpoRCawlfhuv6p) on 2026-12-02 — Crea'fi's OWN Stripe account, NOT
// the Pulse account (acct_1TSkZc2ejxCaLu7p) that Mpact's in-app checkout uses. Every active price
// in the Crea'fi catalog is listed so entitlement is price-ID-driven and amount-independent.
// Keep in sync with Stripe; when a new price is added, add it here (or set its metadata.tier).
export const PRICE_TIER_MAP = {
  // ── Lite (Crea'fi RE) — Black-Friday $17/mo (grandfathered: Tyron & Chiedozie) + standard $27/mo.
  'price_1Ug9C7Cawlfhuv6ps4pwl0mo': 'creafi-lite',       // Crea'fi RE $17/mo (BF promo)
  'price_1UiRUHCawlfhuv6p1qZTlNzo': 'creafi-lite',       // Crea'fi RE $27/mo (standard)
  // ── 1-on-1 coaching / Mastermind (full access + mastermind content)
  'price_1Udz05Cawlfhuv6p0lXhDlUJ': 'creafi-mastermind', // Crea'fi 1-on-1 (Monthly) $300/mo
  'price_1Udyg4Cawlfhuv6pCooJMQsc': 'creafi-mastermind', // Crea'fi 1-on-1 $1,500 one-time
  // ── Group Mastermind (top tier: full course + Mastermind community, lifetime). Both prices also
  //    carry metadata.tier='creafi-group' (the authoritative signal); these map entries are backup.
  //    Live on the Crea'fi Genius LLC account (product prod_VksZvMr2PsMrfG), created 2026-12-05.
  'price_1UjMoVCawlfhuv6pqrC5ntGn': 'creafi-group', // Group Mastermind $3,500 one-time
  'price_1UjMoVCawlfhuv6pCQCF4aag': 'creafi-group', // Group Mastermind $583.34/mo × 6 (installments=6)
  // ── Full Crea'fi Genius (all variants / payment plans)
  'price_1UT1AWCawlfhuv6pyHtIVMOI': 'creafi',            // Crea'fi Genius $2,997 one-time
  'price_1UT0SeCawlfhuv6peUp7EbOe': 'creafi',            // Crea'fi Genius $47/mo
  'price_1UGmC4Cawlfhuv6pknKwosiZ': 'creafi',            // Crea'fi Genius — Lifetime 4-payment $499.25/mo
  'price_1UGmC4Cawlfhuv6pLtd8VgIR': 'creafi',            // Crea'fi Genius — Lifetime (you+partner) $1,997
  'price_1UG8kSCawlfhuv6pZXt0t4tI': 'creafi',            // Crea'fi Genius — Annual 2-payment $248.50/mo
  'price_1UG8kSCawlfhuv6pVOBXmcsA': 'creafi',            // Crea'fi Genius — 10-year 4-payment $621.25/mo
  'price_1UFqIYCawlfhuv6pxILYZXMW': 'creafi',            // Crea'fi Genius $2,485 one-time
  'price_1UFqDdCawlfhuv6pWM8ks2DX': 'creafi',            // Crea'fi Genius $497/yr
  'price_1UXtlDCawlfhuv6pvDataSAk': 'creafi',            // Crea'fi Genius — Membership Balance (Pay in Full) $372.75
  // ── Solo membership (lifetime) → full Genius access
  'price_1UgVH4Cawlfhuv6pYBS9So4L': 'creafi',            // Solo (lifetime) $497 one-time
  'price_1UVz04Cawlfhuv6pGScjkXY3': 'creafi',            // Solo — 2-payment $248.50/mo
  'price_1UIxfYCawlfhuv6pQISZK3AO': 'creafi',            // Solo — 4-payment $124.25/mo (Johnnie)
  'price_1UIxV0Cawlfhuv6p4IZnPr5P': 'creafi',            // Solo (lifetime) $497 one-time
  // ── Pair membership (lifetime, 2 members) → full Genius access
  'price_1UIxfZCawlfhuv6ppbARIM4P': 'creafi',            // Pair — 4-payment $224.25/mo
  'price_1UIxV1Cawlfhuv6p4TnM2LGj': 'creafi',            // Pair $897 one-time
  // ── Crea'fi Genius partners ($897) → full Genius access
  'price_1UgWJPCawlfhuv6pzu4GUf8D': 'creafi',            // Partners $897 one-time
  'price_1UIxUdCawlfhuv6p3P64ZVUz': 'creafi',            // Partners $897 one-time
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
  if (/\blite\b|crea.?fi ?re\b/.test(n)) return 'creafi-lite'
  // Group Mastermind MUST be checked before the generic mastermind rule — "Group Mastermind"
  // contains "mastermind", so a bare /mastermind/ test would mis-tier it to creafi-mastermind.
  if (/\bgroup\b/.test(n)) return 'creafi-group'
  if (/mastermind|1[\s-]?[o0]n[\s-]?1|one[\s-]?on[\s-]?one/.test(n)) return 'creafi-mastermind'
  if (/\b(solo|pair|partners?|monthly|full|genius|community|pay ?in ?full|5-?month|annual|lifetime)\b/.test(n)) return 'creafi'
  return null  // unknown/ambiguous → caller flags for review, grants no access
}
