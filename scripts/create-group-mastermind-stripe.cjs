// Create (idempotently) the Stripe Product + two Prices for the NEW Crea'fi Genius GROUP
// Mastermind tier, on the **Crea'fi Genius LLC** account (acct_1UFpoR…) — NOT the Pulse account.
//
//   Run with the Mpact service env so STRIPE_CREAFI_LIVE_KEY is injected:
//     railway run -s "crea'fi course" node scripts/create-group-mastermind-stripe.cjs
//
// Why the Crea'fi account (and not the in-app/Pulse one): the creafi-site Stripe webhook on THIS
// account counts paid invoices and auto-cancels an installment plan after the final payment
// (keyed on the price's metadata.installments). The Pulse/in-app side has no such logic, so a
// fixed-count plan must live here to stop on time and grant lifetime access.
//
// Creates / reuses:
//   • Product "Crea'fi Genius — Group Mastermind" (metadata.tier=creafi-group) with the logo image.
//   • Price A  $3,500 one-time            (metadata.plan=pl_creafi_group_full)
//   • Price B  $583.34/mo, installments=6 (metadata.plan=pl_creafi_group_6pay,
//                                          metadata.installments=6  ← webhook auto-stops after the 6th)
//     NOTE: 6 × $583.34 = $3,500.04 (4¢ over the one-time $3,500), per the chosen monthly figure.
//
// Prints the two price IDs. Put them into src/data/creafiGroup.js (stripePriceId) + the live
// hub_state `plans` rows. Re-running is safe: it reuses anything already created.

const Stripe = require('stripe')
const key = process.env.STRIPE_CREAFI_LIVE_KEY
if (!key || /yourstripekey/i.test(key)) {
  console.error('STRIPE_CREAFI_LIVE_KEY missing or placeholder. Set the real Crea\'fi Genius LLC key on the service first.')
  process.exit(1)
}
const stripe = new Stripe(key)
const LOGO = (process.env.PUBLIC_URL || 'https://ourmpact.com').replace(/\/$/, '') + '/creafi-logo.png'
const TIER = 'creafi-group'

async function findProduct() {
  try {
    const r = await stripe.products.search({ query: `active:'true' AND metadata['tier']:'${TIER}'`, limit: 1 })
    if (r.data[0]) return r.data[0]
  } catch { /* search may be disabled on a restricted key; fall through */ }
  for await (const p of stripe.products.list({ active: true, limit: 100 })) {
    if (p.metadata && p.metadata.tier === TIER) return p
  }
  return null
}
async function findPrice(productId, planKey) {
  for await (const pr of stripe.prices.list({ product: productId, active: true, limit: 100 })) {
    if (pr.metadata && pr.metadata.plan === planKey) return pr
  }
  return null
}

;(async () => {
  let product = await findProduct()
  if (!product) {
    product = await stripe.products.create({
      name: "Crea'fi Genius — Group Mastermind",
      description: 'Group Mastermind — full program access, live group coaching, and the Mastermind community. Lifetime access.',
      images: [LOGO],
      metadata: { tier: TIER, app: 'mpact' },
    })
    console.log('created product', product.id)
  } else {
    product = await stripe.products.update(product.id, {
      name: "Crea'fi Genius — Group Mastermind",
      images: [LOGO],
      metadata: { ...product.metadata, tier: TIER, app: 'mpact' },
    })
    console.log('reusing product', product.id)
  }

  let full = await findPrice(product.id, 'pl_creafi_group_full')
  if (!full) {
    full = await stripe.prices.create({
      product: product.id, currency: 'usd', unit_amount: 350000,
      metadata: { plan: 'pl_creafi_group_full', tier: TIER },
      nickname: 'Group Mastermind — Pay in Full ($3,500 one-time)',
    })
    console.log('created one-time price', full.id)
  } else console.log('reusing one-time price', full.id)

  let six = await findPrice(product.id, 'pl_creafi_group_6pay')
  if (!six) {
    six = await stripe.prices.create({
      product: product.id, currency: 'usd', unit_amount: 58334,
      recurring: { interval: 'month' },
      metadata: { plan: 'pl_creafi_group_6pay', tier: TIER, installments: '6' },
      nickname: 'Group Mastermind — 6-Month Plan ($583.34/mo × 6)',
    })
    console.log('created 6-pay price', six.id)
  } else console.log('reusing 6-pay price', six.id)

  console.log('\n=== PRICE IDS ===')
  console.log('pl_creafi_group_full =', full.id)
  console.log('pl_creafi_group_6pay =', six.id)
  console.log('product =', product.id)
})().catch(e => { console.error('ERROR:', e.message); process.exit(1) })
