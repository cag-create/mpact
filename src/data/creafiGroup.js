// Crea'fi Genius — Group Mastermind — the TOP tier ($3,500, communityId 'creafi-group').
//
// A new, separate entitlement ABOVE the 1-on-1 Mastermind ($1,500). It grants the full
// course ('creafi') + Lite + the shared Mastermind community ('creafi-mastermind') + itself
// (see src/lib/entitlements.js TIER_GRANTS['creafi-group']). Members land in the shared
// Mastermind room and get everything, plus any group-only content Chad adds later.
//
// Two ways to pay, both ≈ $3,500 (lifetime access):
//   1. Pay in Full   — $3,500 one-time.
//   2. 6-Month Plan  — $583.34/mo × 6 (6 × $583.34 = $3,500.04), then it stops on its own.
//
// ── CHECKOUT ROUTES OUT TO STRIPE PAYMENT LINKS, NOT the in-app checkout ──────────────
// The in-app checkout (/api/create-checkout-session) runs on the PULSE Stripe account
// (STRIPE_SECRET_KEY, acct_1TSkZc…). The Group prices live on the CREA'FI GENIUS LLC account
// (acct_1UFpoR…, product prod_VksZvMr2PsMrfG) — the account whose creafi-site webhook counts
// paid invoices and auto-cancels an installment plan after the final payment. So the Group
// MUST sell on the Crea'fi account, and the in-app card links OUT to that account's Stripe
// Payment Links instead of posting to the Pulse in-app checkout. Each plan carries a
// `checkoutUrl`; the storefront (LockScreen / PricingTab / JoinPage) opens it directly when
// present. (Per "don't touch PBA": nothing is created on the Pulse account.)
//
// The 6-Month Plan stops automatically two ways (belt + suspenders):
//   • The Payment Link itself caps the subscription at 6 payments (Stripe-native), AND
//   • price.metadata.installments = 6 → the creafi-site webhook cancels after the 6th invoice.
// Lifetime access is kept after billing stops.
//
// Live Stripe (Crea'fi Genius LLC, created 2026-12-05):
//   product  prod_VksZvMr2PsMrfG
//   $3,500 one-time   price_1UjMoVCawlfhuv6pqrC5ntGn  (plan pl_creafi_group_full)
//   $583.34/mo × 6    price_1UjMoVCawlfhuv6pCQCF4aag  (plan pl_creafi_group_6pay, installments=6)
//   Payment Links:
//     Pay in Full     https://buy.stripe.com/8x23cu30cbJF6vhbhc97G0m   (plink_1UjMxuCawlfhuv6pSsOBhVVJ)
//     6-Month Plan    https://buy.stripe.com/00weVc58kdRN3j55WS97G0n   (plink_1UjMymCawlfhuv6pmTbdwHQS, max 6 payments)

export const GROUP_PAYMENT_LINKS = {
  full: 'https://buy.stripe.com/8x23cu30cbJF6vhbhc97G0m',   // $3,500 one-time
  sixPay: 'https://buy.stripe.com/00weVc58kdRN3j55WS97G0n', // $583.34/mo × 6
}

export const CREAFI_GROUP = {
  community: {
    id: 'creafi-group',
    slug: 'creafi-group',
    name: "Crea'fi Genius — Group Mastermind",
    description: "The top tier — the full program, live group coaching, the Mastermind community, and everything Crea'fi offers. Lifetime access.",
    color: '#7c3aed', // royal purple — above the 1-on-1 Mastermind gold
    emoji: '👑',
    memberCount: 0,
    // Truthy joinUrl keeps free self-registration blocked (purchase-only). `checkout: 'external'`
    // tells the storefront this tier checks out via the plans' Stripe Payment Links (Crea'fi account),
    // NOT the in-app Pulse checkout.
    joinUrl: 'https://app.creafigenius.com/join/creafi-group',
    checkout: 'external',
    logoUrl: '/creafi-logo.png',
    category: 'Finance & Wealth',
    isLocked: false,
    lockedScreenLogo: null,
    createdAt: '2026-12-05',
  },

  // Two purchase options for the SAME tier. Both carry `checkoutUrl` (a Crea'fi-account Stripe
  // Payment Link) — the storefront opens it directly instead of the in-app checkout.
  plans: [
    {
      id: 'pl_creafi_group_full',
      communityId: 'creafi-group',
      name: 'Pay in Full',
      price: 3500,
      interval: 'once',
      description: 'One payment — full lifetime access to everything.',
      features: [
        'The complete Crea\'fi Genius program',
        'Live group coaching calls',
        'The Mastermind community',
        'Deal structuring help on your real deals',
        'Additional communities as they launch',
        'One payment of $3,500 — lifetime access',
      ],
      isActive: true,
      stripePriceId: 'price_1UjMoVCawlfhuv6pqrC5ntGn', // Crea'fi acct one-time $3,500
      checkoutUrl: GROUP_PAYMENT_LINKS.full,
    },
    {
      id: 'pl_creafi_group_6pay',
      communityId: 'creafi-group',
      name: '6-Month Plan',
      price: 583.34,
      interval: 'month',
      installments: 6, // billing stops after the 6th payment; access stays for life
      description: '6 monthly payments of $583.34 (total $3,500). Billing stops automatically after the 6th.',
      features: [
        'The complete Crea\'fi Genius program',
        'Live group coaching calls',
        'The Mastermind community',
        'Deal structuring help on your real deals',
        'Additional communities as they launch',
        '6 payments of $583.34, then it stops — lifetime access',
      ],
      isActive: true,
      stripePriceId: 'price_1UjMoVCawlfhuv6pCQCF4aag', // Crea'fi acct $583.34/mo, installments=6
      checkoutUrl: GROUP_PAYMENT_LINKS.sixPay,
    },
  ],
}
