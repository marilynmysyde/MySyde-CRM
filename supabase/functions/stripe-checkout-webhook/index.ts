// supabase/functions/stripe-checkout-webhook/index.ts
//
// Bridges self-serve Stripe checkout (the 14 kiosk package/a-la-carte
// payment links built 2026-08-24) to MySyde Connect and Mailerlite, so a
// prospect scanning a QR and paying on the spot doesn't go silent.
//
// On checkout.session.completed for one of the 14 known launch payment
// links:
//   1. Find-or-create the Partner + Contact in Supabase (business_name /
//      contact_name / email come from required custom fields added to the
//      checkout — see 2026-08-24 decision log entry)
//   2. If an open deal already exists for that partner + placement (the
//      team entered it before the client paid), update it to stage
//      'creative' and record the payment. Otherwise create the Deal at
//      stage='creative' with placement_type / package_key / pricing from
//      the catalog below
//   3. Move the Mailerlite contact into Business - Kiosk Active Advertiser
//      (+ VIP - Founding Advertiser), setting advertiser_type=paid_launch
//      and the kiosk_ad_* fields — this is what fires Funnel 5
//   4. Emails Marilyn via Resend so a closed sale is never silent
//
// Sessions from unrelated payment links (e.g. the CRM's own ad-hoc
// stripe-payment-link function) simply won't match the catalog below and
// are skipped — this endpoint only acts on the 14 known launch links.
//
// Deploy:  supabase functions deploy stripe-checkout-webhook
// Secrets (STRIPE_SECRET_KEY / MAILERLITE_API_KEY / RESEND_API_KEY /
// ALERT_EMAIL already set for other functions in this project):
//   supabase secrets set STRIPE_WEBHOOK_SECRET=whsec_...   ← after registering the endpoint in Stripe
//
// Register in Stripe: Developers → Webhooks → Add endpoint
//   URL: https://wyguubkjefkefqosguio.supabase.co/functions/v1/stripe-checkout-webhook
//   Events: checkout.session.completed  AND  invoice.paid
//   (invoice.paid added 2026-10-27 so monthly auto-charges are logged to the
//   payments ledger; without it enabled on the endpoint, only first checkouts
//   are seen.)

import Stripe from 'https://esm.sh/stripe@14.21.0?target=deno'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY') ?? '', {
  apiVersion: '2024-06-20',
  httpClient: Stripe.createFetchHttpClient(),
})

const CORS = {
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, stripe-signature',
}

// payment_link id -> catalog entry. Built from
// projects/active/morgan-hill-kiosk-launch/2026-08-24-stripe-checkout-links.md
const CATALOG: Record<string, {
  name: string
  placement_type: string
  package_key: string | null
  monthly_rate: number
  months: number
}> = {
  'plink_1U857mHOeq1BATmxvLOAgV2z': { name: 'Morgan Hill Takeover',    placement_type: 'package', package_key: 'morgan_hill_takeover', monthly_rate: 4848.00, months: 6 },
  'plink_1U857nHOeq1BATmxzy8jrjEy': { name: 'Downtown Headliner',      placement_type: 'package', package_key: 'downtown_headliner',    monthly_rate: 1788.00, months: 3 },
  'plink_1U857oHOeq1BATmxeG5dv7ZS': { name: 'Downtown Pop',            placement_type: 'package', package_key: 'downtown_pop',          monthly_rate: 748.00,  months: 3 },
  'plink_1U857pHOeq1BATmx9uDbi1kz': { name: 'Main Street Moment',      placement_type: 'package', package_key: 'main_street_moment',    monthly_rate: 263.00,  months: 3 },
  'plink_1U857qHOeq1BATmxjZlrAO7G': { name: 'Local Spark',             placement_type: 'package', package_key: 'local_spark',           monthly_rate: 140.00,  months: 3 },
  'plink_1U857rHOeq1BATmxMQTmr9Zn': { name: 'Primary Wrap — Main Face',              placement_type: 'primary_wrap',    package_key: null, monthly_rate: 1250.00, months: 6 },
  'plink_1U857sHOeq1BATmxB35cU6Zc': { name: 'Complete Middle-Screen Takeover',       placement_type: 'middle_takeover', package_key: null, monthly_rate: 1625.00, months: 3 },
  'plink_1U857tHOeq1BATmxwFYuisb0': { name: 'Welcome Featured Sponsor Box',          placement_type: 'featured_box',    package_key: null, monthly_rate: 375.00,  months: 3 },
  'plink_1U857uHOeq1BATmxN5LyuEOX': { name: 'Dynamic Top Banner',                    placement_type: 'top_banner',      package_key: null, monthly_rate: 225.00,  months: 3 },
  'plink_1U857vHOeq1BATmxwxyFsDFs': { name: 'Dynamic Bottom Banner',                 placement_type: 'bottom_banner',   package_key: null, monthly_rate: 175.00,  months: 3 },
  'plink_1U857wHOeq1BATmxOiZ3euA3': { name: 'Sponsored Search Button',               placement_type: 'search_button',   package_key: null, monthly_rate: 200.00,  months: 3 },
  'plink_1U857xHOeq1BATmxnawVqsmx': { name: 'Side Panel QR Sponsor Tile (one side)', placement_type: 'side_qr_tile',    package_key: null, monthly_rate: 225.00,  months: 6 },
  'plink_1U857yHOeq1BATmx3x7AZqXo': { name: 'Stand Out Map Bundle',                  placement_type: 'map_bundle',      package_key: null, monthly_rate: 187.50,  months: 3 },
  'plink_1U857yHOeq1BATmx1x8WYO7b': { name: 'Featured Event (weekly)',               placement_type: 'featured_event',  package_key: null, monthly_rate: 50.00,   months: 1 },
}

const ML_GROUP_ACTIVE_ADVERTISER = '195527647292294804' // Business - Kiosk Active Advertiser
const ML_GROUP_VIP_FOUNDING      = '195527648490816538' // VIP - Founding Advertiser

async function mailerliteUpsert(email: string, fields: Record<string, string>) {
  const ML_KEY = Deno.env.get('MAILERLITE_API_KEY')
  if (!ML_KEY) return

  await fetch('https://connect.mailerlite.com/api/subscribers', {
    method: 'POST',
    headers: { Authorization: `Bearer ${ML_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email,
      fields,
      groups: [ML_GROUP_ACTIVE_ADVERTISER, ML_GROUP_VIP_FOUNDING],
    }),
  })
}

async function notifyMarilyn(subject: string, text: string) {
  const resendKey  = Deno.env.get('RESEND_API_KEY')
  const alertEmail = Deno.env.get('ALERT_EMAIL')
  const fromEmail  = Deno.env.get('FROM_EMAIL') ?? 'alerts@mysyde.com'
  if (!resendKey || !alertEmail) return

  // An email failure never breaks the sale or ledger flow.
  try {
    await fetch('https://api.resend.com/emails', {
      method:  'POST',
      headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: `MySyde Connect <${fromEmail}>`,
        to:   [alertEmail],
        subject,
        text,
      }),
    })
  } catch (_err) { /* best-effort alert */ }
}

// ── Payments ledger (added 2026-10-27) ────────────────────────────────────
// Every real payment is logged to the `payments` table so the Chamber 10%
// quarterly report (see workflows/finance/chamber-payout-sop.md) is exact.
// Additive only: never edits or deletes an existing payment. Idempotent: the
// Stripe id (in_… / cs_…) is stored in payments.stripe_ref, which is UNIQUE
// (2026-12-12-payments-hardening.sql), so a payment can never be saved twice,
// even when two Stripe events for it arrive at the same moment.
// The service-role client. Typed loosely: this function has no generated DB types.
// deno-lint-ignore no-explicit-any
type Db = any

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String((err as { message?: unknown })?.message ?? err)
}

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
}

// paid_on is the PACIFIC calendar day of the payment (fixed 2026-12-12). It
// used to be the UTC day the webhook ran, so an evening charge (e.g. Oct 31,
// 10:50 PM PT) landed on the next day, and a Dec 31 evening charge would have
// counted in the wrong quarter for the Chamber payout. `paidAtSec` is the
// Stripe unix-seconds timestamp of the payment; falls back to now.
function pacificDay(paidAtSec?: number | null): string {
  const d = typeof paidAtSec === 'number' && paidAtSec > 0 ? new Date(paidAtSec * 1000) : new Date()
  // build YYYY-MM-DD from parts (doesn't depend on a locale's date layout)
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(d)
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')}`
}

// YYYY-MM-DD + whole months, on the calendar date only (no clock, so no time
// zone can shift it). Same overflow as Date#setMonth (Jan 31 + 1 → Mar 3).
function addMonthsToDay(day: string, months: number): string {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1 + months, d)).toISOString().slice(0, 10)
}

// The one deal a self-serve checkout created or matched (its notes carry
// "Session: cs_…"). null when there isn't exactly one.
async function dealForSession(supabase: Db, sessionId: string): Promise<string | null> {
  const { data, error } = await supabase.from('deals').select('id').ilike('notes', `%${sessionId}%`)
  if (error) throw error
  return data && data.length === 1 ? data[0].id : null
}

async function alreadyLogged(supabase: Db, stripeRef: string): Promise<boolean> {
  const { data, error } = await supabase.from('payments').select('id').eq('stripe_ref', stripeRef).limit(1)
  if (error) throw error
  return !!(data && data.length)
}

async function logPayment(
  supabase: Db,
  dealId: string, amount: number, stripeRef: string, note: string,
  paidAtSec?: number | null,
): Promise<'logged' | 'duplicate'> {
  if (await alreadyLogged(supabase, stripeRef)) return 'duplicate'
  const { error } = await supabase.from('payments').insert({
    deal_id: dealId,
    amount,
    paid_on: pacificDay(paidAtSec),
    method: 'stripe',
    stripe_ref: stripeRef,
    notes: `${note} Stripe: ${stripeRef}.`,
  })
  // 23505 = unique violation: the other Stripe event for this payment won the race
  if (error && error.code === '23505') return 'duplicate'
  if (error) throw error
  await syncPaymentsMade(supabase, dealId)
  return 'logged'
}

// Keep the deal's "x of N paid" counter in step with the ledger (it used to
// change only by hand). Months paid = money received (refunds subtract) ÷
// the monthly rate, so a whole term paid at once counts as all its months;
// with no monthly rate, the number of payments. Capped at the deal's months,
// and only ever raised. Best-effort: the payment is already saved.
async function syncPaymentsMade(supabase: Db, dealId: string) {
  try {
    const { data: rows } = await supabase.from('payments').select('amount').eq('deal_id', dealId)
    const { data: d } = await supabase.from('deals').select('months, monthly_rate, payments_made').eq('id', dealId).single()
    if (!rows || !d) return
    const total = rows.reduce((s: number, r: { amount: number | string }) => s + Number(r.amount), 0)
    const rate = Number(d.monthly_rate) || 0
    const paid = rate > 0
      ? Math.floor(total / rate + 0.001)
      : rows.filter((r: { amount: number | string }) => Number(r.amount) > 0).length
    const next = d.months ? Math.min(paid, d.months) : paid
    if (next > (d.payments_made ?? 0)) {
      // conditional, so a slower concurrent run can't lower it
      await supabase.from('deals').update({ payments_made: next })
        .eq('id', dealId).or(`payments_made.is.null,payments_made.lt.${next}`)
    }
  } catch (_err) { /* counter only; never fail the webhook over it */ }
}

// Recurring monthly charges (and the first charge of a subscription) arrive as
// invoice.paid. Match to a kiosk deal by billing email -> contact -> partner,
// then by amount. If it can't be matched with confidence, log nothing and tell
// Marilyn; never guess.
async function handleInvoicePaid(invoice: Record<string, any>) {
  const amount = (invoice.amount_paid ?? 0) / 100
  if (amount <= 0) return jsonResponse({ skipped: true, reason: 'zero-amount invoice' })

  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  const email: string | null = invoice.customer_email ?? null
  const customerName: string | null = invoice.customer_name ?? null
  const lineText: string = (invoice.lines?.data ?? []).map((l: any) => l?.description ?? '').join(' ')

  // Old-app "Growth Mode" subscriptions stay out of the ledger on purpose
  // (Marilyn, 2026-12-02: the ledger is kiosk-only; Stripe is their record).
  if (/growth mode/i.test(lineText)) {
    return jsonResponse({ skipped: true, reason: 'old-app subscription (not logged by design)' })
  }

  // Already saved (e.g. the checkout handler logged a new sale's first charge).
  if (await alreadyLogged(supabase, invoice.id)) {
    return jsonResponse({ success: true, payment: 'duplicate' })
  }

  // A brand-new subscription's first charge arrives at the same moment as its
  // checkout.session.completed, which creates the contact and deal (and, when
  // the card was charged on the spot, logs this same invoice). Never match it
  // by partner + amount: that could put it on an OLDER deal (a repeat
  // customer buying a second ad). Instead find the checkout that started this
  // subscription and the deal it made (deal notes carry "Session: cs_…").
  if (invoice.billing_reason === 'subscription_create') {
    await new Promise((r) => setTimeout(r, 5000))
    if (await alreadyLogged(supabase, invoice.id)) {
      return jsonResponse({ success: true, payment: 'duplicate' })
    }
    const subId: string | null =
      (typeof invoice.subscription === 'string' ? invoice.subscription : invoice.subscription?.id)
      ?? invoice.parent?.subscription_details?.subscription ?? null
    let checkout: Record<string, any> | null = null
    if (subId) {
      // A failed lookup (Stripe outage, rate limit) throws: the outer handler
      // returns 500 and Stripe retries, so a passing error is never a miss.
      const list = await stripe.checkout.sessions.list({ subscription: subId, limit: 1 })
      checkout = (list.data?.[0] as Record<string, any> | undefined) ?? null
    }
    const sessionId: string | null = checkout?.id ?? null
    const fromCatalog = !!(checkout?.payment_link && CATALOG[checkout.payment_link as string])
    if (sessionId && fromCatalog) {
      const dealId = await dealForSession(supabase, sessionId)
      const ageSec = Date.now() / 1000 - (invoice.created ?? 0)
      if (!dealId && ageSec < 3600) {
        // The checkout step hasn't made the deal yet (slow, or it failed and
        // Stripe is retrying it). Ask Stripe to resend this event later; after
        // an hour, stop waiting and tell Marilyn (below).
        return jsonResponse({ error: 'checkout deal not created yet; retry' }, 503)
      }
    }
    const dealId = sessionId && fromCatalog ? await dealForSession(supabase, sessionId) : null
    if (dealId) {
      const paidAt: number | null = invoice.status_transitions?.paid_at ?? invoice.created ?? null
      const result = await logPayment(supabase, dealId, amount, invoice.id, 'First monthly charge, self-serve checkout (auto-logged).', paidAt)
      return jsonResponse({ success: true, payment: result, deal_id: dealId })
    }
    await notifyMarilyn(
      `⚠️ New subscription's first payment not in the CRM — $${amount.toFixed(2)}`,
      `The first $${amount.toFixed(2)} payment (${invoice.id}) of a new Stripe subscription from ${customerName ?? email ?? 'an unknown customer'}${lineText ? ` for "${lineText.slice(0, 120)}"` : ''} wasn't saved by the checkout step, so it is NOT in the payments list yet. It may still arrive on its own: check the payments list first. If it's still missing and it's a kiosk ad, tell Claude which deal it belongs to and it will add the payment.`,
    )
    return jsonResponse({ skipped: true, reason: 'first subscription charge not logged by checkout' })
  }

  let partnerId: string | null = null
  if (email) {
    const { data: c } = await supabase.from('contacts').select('partner_id').eq('email', email).limit(1)
    partnerId = c?.[0]?.partner_id ?? null
  }
  if (!partnerId && customerName) {
    const { data: p } = await supabase.from('partners').select('id').ilike('name', customerName).limit(1)
    partnerId = p?.[0]?.id ?? null
  }
  if (!partnerId) {
    // Used to be skipped silently. A real payment should never vanish: tell
    // Marilyn so it can be matched by hand.
    await notifyMarilyn(
      `⚠️ Stripe payment not in the CRM — $${amount.toFixed(2)}`,
      `A $${amount.toFixed(2)} Stripe payment (${invoice.id}) came in from ${customerName ?? email ?? 'an unknown customer'}${lineText ? ` for "${lineText.slice(0, 120)}"` : ''}, but no CRM business or contact matches that email or name, so it was NOT added to the payments list. If it's a kiosk ad, tell Claude which deal it belongs to and it will add the payment.`,
    )
    return jsonResponse({ skipped: true, reason: 'no kiosk partner matches this invoice' })
  }

  // Deals already tied to a self-serve Stripe checkout (cs_live_ in notes) for this partner.
  const { data: deals } = await supabase
    .from('deals')
    .select('id, title, monthly_rate')
    .eq('partner_id', partnerId)
    .ilike('notes', '%cs_live_%')
  const byAmount = (deals ?? []).filter((d) => Math.abs(Number(d.monthly_rate) - amount) < 0.01)

  if (byAmount.length !== 1) {
    await notifyMarilyn(
      `⚠️ Stripe payment needs matching — $${amount.toFixed(2)}`,
      `A $${amount.toFixed(2)} Stripe payment (${invoice.id}) came in from ${customerName ?? email}, but I couldn't match it to exactly one kiosk deal (${deals?.length ?? 0} Stripe deals for that partner, ${byAmount.length} at that amount). Nothing was logged. Tell Claude the deal and it will add the payment.`,
    )
    return jsonResponse({ skipped: true, reason: 'could not match to exactly one deal' })
  }

  const paidAt: number | null = invoice.status_transitions?.paid_at ?? invoice.created ?? null
  const result = await logPayment(supabase, byAmount[0].id, amount, invoice.id, 'Recurring monthly charge (auto-logged).', paidAt)
  return jsonResponse({ success: true, payment: result, deal_id: byAmount[0].id })
}

// A payment through a link generated on a CRM deal page. The deal stores the
// link's URL (deals.stripe_payment_link), the event only its id, so look the
// URL up in Stripe. Logs once (stripe_ref = the checkout session id).
async function handleDealLinkCheckout(session: Record<string, any>, paymentLinkId: string | null, createdSec: number | null) {
  const amount = (session.amount_total ?? 0) / 100
  if (amount <= 0) return jsonResponse({ skipped: true, reason: 'zero amount' })
  if (session.payment_status !== 'paid') {
    // A bank payment still clearing: checkout.session.async_payment_succeeded
    // logs it once the money arrives.
    return jsonResponse({ skipped: true, reason: 'not paid yet (logged when it clears)' })
  }
  // Subscriptions bill through invoices; invoice.paid logs those. Only
  // one-time payments are logged from here.
  if (session.mode !== 'payment') {
    return jsonResponse({ skipped: true, reason: 'subscription checkout outside the launch catalog (invoice.paid handles it)' })
  }
  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  if (await alreadyLogged(supabase, session.id)) return jsonResponse({ success: true, payment: 'duplicate' })

  let url: string | null = null
  let lookupError: string | null = null
  if (paymentLinkId) {
    try { url = (await stripe.paymentLinks.retrieve(paymentLinkId)).url ?? null } catch (err) { lookupError = errMsg(err) }
  }
  let deals: { id: string }[] = []
  if (url) {
    const { data, error } = await supabase.from('deals').select('id').eq('stripe_payment_link', url)
    if (error) throw error
    deals = data ?? []
  }
  const who = session.customer_details?.name ?? session.customer_details?.email ?? 'a customer'

  if (deals.length !== 1) {
    await notifyMarilyn(
      `⚠️ Stripe payment not in the CRM — $${amount.toFixed(2)}`,
      `A $${amount.toFixed(2)} Stripe payment (checkout ${session.id}) came in from ${who}${url ? ` through ${url}` : ''}, but ${lookupError ? `Stripe wouldn't look up the payment link (${lookupError})` : !paymentLinkId ? 'it came through no payment link' : deals.length > 1 ? 'more than one deal uses that link' : 'no CRM deal holds that payment link'}, so it was NOT added to the payments list. Tell Claude which deal it belongs to and it will add the payment.`,
    )
    return jsonResponse({ skipped: true, reason: 'payment link not tied to exactly one deal' })
  }

  const result = await logPayment(supabase, deals[0].id, amount, session.id, "Payment through the deal's CRM payment link (auto-logged).", createdSec)
  return jsonResponse({ success: true, payment: result, deal_id: deals[0].id })
}

async function handleAsyncPaid(session: Record<string, any>, createdSec: number | null) {
  const paymentLinkId = session.payment_link as string | null
  if (!(paymentLinkId && CATALOG[paymentLinkId])) {
    return await handleDealLinkCheckout(session, paymentLinkId, createdSec)
  }
  // Subscriptions: invoice.paid logs the charge. One-time catalog sales: here.
  if (session.mode !== 'payment') return jsonResponse({ skipped: true, reason: 'subscription (invoice.paid logs it)' })
  const amount = (session.amount_total ?? 0) / 100
  if (amount <= 0) return jsonResponse({ skipped: true, reason: 'zero amount' })
  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  if (await alreadyLogged(supabase, session.id)) return jsonResponse({ success: true, payment: 'duplicate' })
  const dealId = await dealForSession(supabase, session.id)
  if (!dealId) {
    await notifyMarilyn(
      `⚠️ Bank payment cleared, but not in the CRM — $${amount.toFixed(2)}`,
      `A $${amount.toFixed(2)} bank payment for ${CATALOG[paymentLinkId].name} (checkout ${session.id}) has cleared, but I couldn't find exactly one CRM deal for that checkout, so it was NOT added to the payments list. Tell Claude which deal it belongs to and it will add the payment.`,
    )
    return jsonResponse({ skipped: true, reason: 'no single deal for this checkout' })
  }
  const result = await logPayment(supabase, dealId, amount, session.id, 'One-time checkout payment, bank payment cleared (auto-logged).', createdSec)
  return jsonResponse({ success: true, payment: result, deal_id: dealId })
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  const signature = req.headers.get('stripe-signature')
  const webhookSecret = Deno.env.get('STRIPE_WEBHOOK_SECRET')
  const rawBody = await req.text()

  if (!signature || !webhookSecret) {
    return new Response(JSON.stringify({ error: 'Webhook not configured (missing signature or STRIPE_WEBHOOK_SECRET)' }), {
      status: 500, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  let event
  try {
    event = await stripe.webhooks.constructEventAsync(rawBody, signature, webhookSecret)
  } catch (err) {
    return new Response(JSON.stringify({ error: `Signature verification failed: ${errMsg(err)}` }), {
      status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  if (event.type === 'invoice.paid') {
    try {
      return await handleInvoicePaid(event.data.object)
    } catch (err) {
      return jsonResponse({ error: errMsg(err) }, 500)
    }
  }

  // A bank (ACH) payment clears days after its checkout completed unpaid.
  // Log it now: a catalog sale onto the deal its checkout made, a deal-page
  // link onto the deal holding the link. (Needs this event switched on for
  // the endpoint in Stripe.)
  if (event.type === 'checkout.session.async_payment_succeeded') {
    try {
      return await handleAsyncPaid(event.data.object, event.created ?? null)
    } catch (err) {
      return jsonResponse({ error: errMsg(err) }, 500)
    }
  }

  if (event.type !== 'checkout.session.completed') {
    return new Response(JSON.stringify({ skipped: true, reason: `ignoring event type ${event.type}` }), {
      status: 200, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const session = event.data.object
  const paymentLinkId = session.payment_link as string | null
  const catalogEntry = paymentLinkId ? CATALOG[paymentLinkId] : undefined

  if (!catalogEntry) {
    // Not one of the launch links: most likely a link made on a deal's page in
    // the CRM ("Generate payment link", stripe-payment-link). The sale flow
    // isn't ours, but the payment still belongs in the ledger: find the deal
    // that holds this link's URL and log it there. Never silent.
    try {
      return await handleDealLinkCheckout(session, paymentLinkId, event.created ?? null)
    } catch (err) {
      return jsonResponse({ error: errMsg(err) }, 500)
    }
  }

  try {
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    )

    const email = session.customer_details?.email ?? null
    const customFields: Array<{ key: string; text?: { value?: string } }> = session.custom_fields ?? []
    const businessName = customFields.find((f) => f.key === 'business_name')?.text?.value?.trim() || 'Unknown business — review needed'
    const contactName  = customFields.find((f) => f.key === 'contact_name')?.text?.value?.trim()  || 'Unknown — review needed'

    if (!email) {
      await notifyMarilyn(
        `⚠️ Kiosk sale with no email — ${catalogEntry.name}`,
        `A ${catalogEntry.name} checkout completed (session ${session.id}) but Stripe returned no customer email. Check the Stripe dashboard and enter this deal manually.`,
      )
      return new Response(JSON.stringify({ error: 'No customer email on session' }), {
        status: 200, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }

    // Idempotency — Stripe can redeliver the same event. Skip if a deal
    // for this exact session already exists.
    const { data: existing } = await supabase
      .from('deals')
      .select('id')
      .ilike('notes', `%${session.id}%`)
      .maybeSingle()

    if (existing) {
      return new Response(JSON.stringify({ skipped: true, reason: 'already processed', deal_id: existing.id }), {
        status: 200, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }

    // Find-or-create partner
    let partnerId: string
    const { data: existingPartner } = await supabase
      .from('partners')
      .select('id')
      .ilike('name', businessName)
      .maybeSingle()

    if (existingPartner) {
      partnerId = existingPartner.id
    } else {
      const { data: newPartner, error: partnerErr } = await supabase
        .from('partners')
        .insert({ name: businessName, type: 'local_business', notes: 'Auto-created from self-serve Stripe checkout.' })
        .select('id')
        .single()
      if (partnerErr) throw partnerErr
      partnerId = newPartner.id
    }

    // Find-or-create contact
    let contactId: string
    const { data: existingContact } = await supabase
      .from('contacts')
      .select('id')
      .eq('email', email)
      .maybeSingle()

    if (existingContact) {
      contactId = existingContact.id
    } else {
      const { data: newContact, error: contactErr } = await supabase
        .from('contacts')
        .insert({ name: contactName, email, partner_id: partnerId })
        .select('id')
        .single()
      if (contactErr) throw contactErr
      contactId = newContact.id
    }

    // The sale's calendar day in Pacific time (was the UTC day: an evening
    // checkout started the run, and the Mailerlite start date, a day late).
    const startDay = pacificDay(event.created ?? null)
    const paymentLinkUrl = session.url ?? `https://buy.stripe.com/${paymentLinkId}`

    // Match a deal the team already entered by hand (e.g. Rosy's at the
    // Beach, 2026-09-30 — pre-entered deal got duplicated on payment).
    // Same partner + placement, still open, not already tied to a Stripe
    // session. Oldest first so the original record wins.
    let matchQuery = supabase
      .from('deals')
      .select('id, stage, months, notes')
      .eq('partner_id', partnerId)
      .eq('placement_type', catalogEntry.placement_type)
      .in('stage', ['prospect', 'pitched', 'proposal', 'creative'])
      .or('notes.is.null,notes.not.ilike.*cs_live_*')
      .order('created_at', { ascending: true })
      .limit(1)
    matchQuery = catalogEntry.package_key
      ? matchQuery.eq('package_key', catalogEntry.package_key)
      : matchQuery.is('package_key', null)
    const { data: matches } = await matchQuery
    const matchedDeal = matches?.[0] ?? null

    let deal: { id: string }
    let months = catalogEntry.months

    if (matchedDeal) {
      // Keep the hand-entered terms (rate, months, screen, run dates) —
      // those were negotiated. Just record the payment and move it forward.
      months = matchedDeal.months ?? catalogEntry.months
      const paidNote = `Paid via self-serve Stripe checkout ${startDay}. Session: ${session.id}.`
      const { data: updated, error: updErr } = await supabase
        .from('deals')
        .update({
          stage: 'creative',
          stripe_payment_link: paymentLinkUrl,
          notes: matchedDeal.notes ? `${matchedDeal.notes} | ${paidNote}` : paidNote,
        })
        .eq('id', matchedDeal.id)
        .select('id')
        .single()
      if (updErr) throw updErr
      deal = updated
    } else {
      const runEndDay = addMonthsToDay(startDay, catalogEntry.months)

      const { data: created, error: dealErr } = await supabase
        .from('deals')
        .insert({
          title: `${businessName} — ${catalogEntry.name}`,
          contact_id: contactId,
          partner_id: partnerId,
          stage: 'creative',
          placement_type: catalogEntry.placement_type,
          package_key: catalogEntry.package_key,
          pricing_tier: 'option_2',
          launch_pricing: true,
          monthly_rate: catalogEntry.monthly_rate,
          months: catalogEntry.months,
          design_status: 'none',
          run_start: startDay,
          run_end: runEndDay,
          stripe_payment_link: paymentLinkUrl,
          notes: `Auto-created from self-serve Stripe checkout. Session: ${session.id}. Review placement_type/package_key and confirm run dates.`,
        })
        .select('id')
        .single()
      if (dealErr) throw dealErr
      deal = created
    }

    // Ledger: the sale's payment is logged here, right after the deal exists.
    // One-time checkouts use the session id. Subscription checkouts log their
    // FIRST invoice (session.invoice); invoice.paid for that same invoice then
    // finds it already saved (stripe_ref is unique), so it's never doubled and
    // never lost to the race where invoice.paid arrives before the deal exists.
    // Never blocks the sale flow, but a failure is never silent. Only money
    // that has actually arrived: a bank payment still clearing (payment_status
    // 'unpaid') is logged later by invoice.paid (subscriptions) or
    // checkout.session.async_payment_succeeded (one-time).
    const firstRef: string | null =
      session.mode === 'subscription' ? (session.invoice as string | null) : session.id
    if (session.payment_status !== 'paid') {
      // nothing to log yet
    } else if (session.amount_total && firstRef) {
      try {
        await logPayment(
          supabase, deal.id, session.amount_total / 100, firstRef,
          session.mode === 'subscription' ? 'First monthly charge, self-serve checkout (auto-logged).' : 'One-time checkout payment (auto-logged).',
          event.created ?? null,
        )
      } catch (err) {
        await notifyMarilyn(
          `⚠️ Kiosk sale paid, but not saved to the payments list — $${(session.amount_total / 100).toFixed(2)}`,
          `${businessName} paid $${(session.amount_total / 100).toFixed(2)} (Stripe ${firstRef}), and the CRM deal is set up, but saving the payment failed: ${errMsg(err)}. Tell Claude so it can add it by hand.`,
        )
      }
    } else if (session.amount_total) {
      await notifyMarilyn(
        `⚠️ Kiosk sale paid, but not saved to the payments list — $${(session.amount_total / 100).toFixed(2)}`,
        `${businessName} paid $${(session.amount_total / 100).toFixed(2)} (checkout ${session.id}), but Stripe didn't say which invoice it was, so the payment was not saved. Tell Claude so it can add it by hand.`,
      )
    }

    const adEndDay = addMonthsToDay(startDay, months)

    // Mailerlite — Funnel 5 trigger
    await mailerliteUpsert(email, {
      name: contactName,
      business_name: businessName,
      advertiser_type: 'paid_launch',
      kiosk_ad_placement: catalogEntry.name,
      kiosk_ad_start_date: startDay,
      kiosk_ad_end_date: adEndDay,
    })

    // Notify Marilyn — no closed sale should be silent
    await notifyMarilyn(
      `💰 New self-serve kiosk sale — ${catalogEntry.name}`,
      `${businessName} (${contactName}, ${email}) just paid for ${catalogEntry.name} at $${catalogEntry.monthly_rate}/mo.\n\n${matchedDeal ? 'Matched the existing CRM deal and marked it paid (stage: creative) — no duplicate created' : 'CRM deal created (stage: creative)'} — review and confirm run dates: https://crm.mysyde.com\nMailerlite: moved into Business - Kiosk Active Advertiser, Funnel 5 will start automatically.`,
    )

    return new Response(JSON.stringify({ success: true, deal_id: deal.id }), {
      status: 200, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  } catch (err) {
    return new Response(JSON.stringify({ error: errMsg(err) }), {
      status: 500, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
})
