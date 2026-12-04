// Storefront / pay-to-unlock entitlements.
//
// Mpact is a Kajabi-style storefront: every course is VISIBLE to every member,
// but a course only OPENS if the member is entitled to that course's tier.
// A "tier" is a community id — the full course is 'creafi', the $27/mo entry
// track is 'creafi-lite'. Tiers are independent: buying one never unlocks
// another. Admins/owners see everything.
//
// This module is the single source of truth the UI uses to decide locked vs.
// unlocked. The server enforces the same rule when it decides which lesson
// CONTENT to send (so a locked course can't be dug out of app state).

// Tiers that share one storefront — shown together, each gated per purchase.
// Order here is the display order. Add a tier when you launch a new paid track.
export const STOREFRONT_TIERS = ['creafi', 'creafi-lite']

// Full-access homes: a member whose HOME community is one of these unlocks EVERY
// storefront tier — "whatever they paid for, they get it all." Crea'fi Genius and
// 1-on-1 members live in 'creafi'; Mastermind has its own community. Crea'fi Lite
// ($27/mo) is intentionally excluded: it unlocks only its own two Fundamentals courses.
export const FULL_ACCESS_TIERS = ['creafi', 'creafi-mastermind', 'creafi-group']

// Some tiers grant access to MORE than the storefront tiers — an explicit grant map.
// Group Mastermind ($3,500 / 6×$583.34) is the top tier: it grants the full course
// ('creafi'), Lite, AND the Mastermind community ('creafi-mastermind') the group shares,
// plus itself (for any group-only content added later). This is how one purchase opens
// several communities without making Mastermind a public storefront tier.
export const TIER_GRANTS = {
  'creafi-group': ['creafi', 'creafi-lite', 'creafi-mastermind', 'creafi-group'],
}

export function isAdminRole(role) {
  return role === 'platform_admin' || role === 'admin' || role === 'owner'
}

export function isStorefrontTier(tierId) {
  return STOREFRONT_TIERS.includes(tierId)
}

// The set of tier ids a member can access right now.
//   - admins/owners: every storefront tier (they build and preview all of it)
//   - everyone else: their HOME tier (the community they belong to) plus any
//     tier they hold an ACTIVE enrollment for.
//
// Including the home tier is the no-lockout guarantee: every current member
// keeps exactly the access they have today, with zero dependence on whether an
// enrollment row happens to exist for them.
export function entitledTierSet({ currentUser, member, enrollments } = {}) {
  if (isAdminRole(currentUser?.role)) return new Set(STOREFRONT_TIERS)
  const set = new Set()
  // Access is driven by what the member BOUGHT — their active enrollments — NOT by which
  // community/hub they live in. A Lite buyer lives in the main 'creafi' hub (so they show in
  // the admin roster and share the feed) but their Lite enrollment unlocks only the Lite tier.
  const memberId = member?.id || currentUser?.memberId || currentUser?.id
  if (memberId) {
    for (const e of enrollments || []) {
      if (e && e.status === 'active' && e.memberId === memberId && e.communityId) set.add(e.communityId)
    }
  }
  // No-lockout fallback: a member with NO enrollment rows keeps their home-community access —
  // but NEVER a full-access tier, so a missing/failed enrollment can't silently grant premium.
  if (set.size === 0) {
    const home = member?.communityId || currentUser?.communityId
    if (home && !FULL_ACCESS_TIERS.includes(home)) set.add(home)
  }
  // Full-access tiers (Genius / 1-on-1 / Mastermind / Group) unlock every storefront tier,
  // and any tier with an explicit grant map (Group → + the shared Mastermind community) opens those too.
  for (const t of Array.from(set)) {
    if (FULL_ACCESS_TIERS.includes(t)) for (const s of STOREFRONT_TIERS) set.add(s)
    if (TIER_GRANTS[t]) for (const s of TIER_GRANTS[t]) set.add(s)
  }
  return set
}

export function hasTierAccess(tierId, entitled) {
  return entitled instanceof Set && entitled.has(tierId)
}
