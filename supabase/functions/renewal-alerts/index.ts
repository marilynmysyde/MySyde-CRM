// supabase/functions/renewal-alerts/index.ts
// Emails Marilyn ONE reminder per kiosk ad when its run is 14 days from ending,
// so the advertiser can be asked to renew before their spot goes dark.
//
// Runs daily from pg_cron (job 'renewal-alerts-daily', 13:00 UTC = 5 AM PT
// in winter, 6 AM in summer; see supabase/2026-12-13-renewal-reminders.sql).
//
// A deal is due when: renewal_alert (= run_end - 14 days) is today or earlier
// (Pacific date), run_end is today or later, the deal is sold (creative, live
// or closed_won), and
// no reminder has gone out yet for THIS run_end. deals.renewal_alert_sent_for
// remembers the run_end each reminder was sent for, so a renewed deal (new,
// later run_end) gets a fresh reminder next time, and nothing repeats daily.
//
// Each reminder is claimed first (conditional update), so overlapping runs
// can't send it twice; if the email fails, the claim is undone and the next
// day's run tries again.
//
// Deploy:  supabase functions deploy renewal-alerts   (JWT check on; the cron
//          job sends the anon key from Vault)
// Secrets: RESEND_API_KEY, ALERT_EMAIL (already set), FROM_EMAIL (optional)

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const CRM_URL = 'https://crm.mysyde.com'

const PLACEMENT: Record<string, string> = {
  top_banner: 'Top banner', bottom_banner: 'Bottom banner', featured_box: 'Featured box',
  search_button: 'Search button', middle_takeover: 'Middle takeover', package: 'Package',
}
const SCREEN: Record<string, string> = { screen_1: 'Side 1 (front)', screen_2: 'Side 2 (back)', both: 'Both sides' }

type Deal = {
  id: string
  title: string
  run_start: string | null
  run_end: string
  renewal_alert: string
  renewal_alert_sent_for: string | null
  stage: string
  placement_type: string | null
  screen: string | null
  monthly_rate: number | null
  partners: { name: string | null } | null   // many-to-one join: one object at runtime
}

// Today's date in Pacific time, as YYYY-MM-DD (from date parts, not a locale layout).
function pacificToday(): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date())
  const get = (t: string) => parts.find(p => p.type === t)!.value
  return `${get('year')}-${get('month')}-${get('day')}`
}

// "2026-12-31" → "Thu, Dec 31, 2026" (a calendar date, no time zone shift).
function longDate(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number)
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric',
  }).format(new Date(Date.UTC(y, m - 1, d)))
}

function daysBetween(fromYmd: string, toYmd: string): number {
  const [a, b] = [fromYmd, toYmd].map(s => {
    const [y, m, d] = s.split('-').map(Number)
    return Date.UTC(y, m - 1, d)
  })
  return Math.round((b - a) / 86_400_000)
}

async function sendEmail(subject: string, text: string): Promise<boolean> {
  const resendKey  = Deno.env.get('RESEND_API_KEY')
  const alertEmail = Deno.env.get('ALERT_EMAIL')
  const fromEmail  = Deno.env.get('FROM_EMAIL') ?? 'alerts@mysyde.com'
  if (!resendKey || !alertEmail) {
    console.error('renewal-alerts: RESEND_API_KEY or ALERT_EMAIL is not set; no email sent')
    return false
  }
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method:  'POST',
      headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: `MySyde Connect <${fromEmail}>`, to: [alertEmail], subject, text }),
      // A hung request counts as failed, so the claim is undone and tomorrow's run retries.
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) console.error(`renewal-alerts: Resend ${res.status}: ${(await res.text()).slice(0, 300)}`)
    return res.ok
  } catch (err) {
    console.error('renewal-alerts: Resend request failed', err)
    return false
  }
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

Deno.serve(async () => {
  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )
  const today = pacificToday()

  const { data, error } = await supabase
    .from('deals')
    .select('id, title, run_start, run_end, renewal_alert, renewal_alert_sent_for, stage, placement_type, screen, monthly_rate, partners(name)')
    .lte('renewal_alert', today)
    .gte('run_end', today)
    // Sold deals only: not prospects/pitches/proposals (no ad yet), not lost.
    .in('stage', ['creative', 'live', 'closed_won'])
    .order('run_end', { ascending: true })
  if (error) return json({ error: error.message }, 500)

  // Not yet reminded for this run_end (null, or reminded for an older end date).
  const due = ((data ?? []) as unknown as Deal[]).filter(d => d.renewal_alert_sent_for !== d.run_end)

  const sent: string[] = []
  const failed: string[] = []

  for (const d of due) {
    // Claim: only if nobody sent this reminder in the meantime.
    let claim = supabase.from('deals').update({ renewal_alert_sent_for: d.run_end }).eq('id', d.id).eq('run_end', d.run_end)
    claim = d.renewal_alert_sent_for === null
      ? claim.is('renewal_alert_sent_for', null)
      : claim.eq('renewal_alert_sent_for', d.renewal_alert_sent_for)
    const { data: claimed, error: claimErr } = await claim.select('id')
    if (claimErr) {
      console.error(`renewal-alerts: claim failed for ${d.id}: ${claimErr.message}`)
      failed.push(d.title)
      continue
    }
    if (!claimed?.length) continue

    const left = daysBetween(today, d.run_end)
    const who  = d.partners?.name ?? 'No partner on file'
    const spot = [
      d.placement_type && (PLACEMENT[d.placement_type] ?? d.placement_type),
      d.screen && (SCREEN[d.screen] ?? d.screen),
    ].filter(Boolean).join(', ') || 'not set'
    const rate = d.monthly_rate ? `$${d.monthly_rate}/month` : 'free / no rate on file'

    const ok = await sendEmail(
      `Kiosk ad ending ${longDate(d.run_end)}: ${d.title}`,
      `${d.title} ends on ${longDate(d.run_end)}, ${left === 0 ? 'today' : `in ${left} day${left === 1 ? '' : 's'}`}.\n\n` +
      `Advertiser: ${who}\n` +
      `Placement: ${spot}\n` +
      `Rate: ${rate}\n` +
      `Run: ${d.run_start ? longDate(d.run_start) : '?'} to ${longDate(d.run_end)}\n` +
      `Stage: ${d.stage}\n\n` +
      `Next steps:\n` +
      `1. Ask them to renew (or hand to Francesca).\n` +
      `2. If they renew: update the end date on the deal AND extend the ad's end date in Screens (the ad stops on its own date). A new reminder comes 14 days before the new end.\n` +
      `3. If not: check the ad's end date in Screens matches, so it stops showing on its own.\n\n` +
      `Deal: ${CRM_URL}/deal/${d.id}\n` +
      `Screens: ${CRM_URL}/screens\n\n` +
      `You won't get another reminder for this ad unless its end date changes.\n`,
    )
    if (ok) sent.push(d.title)
    else {
      await supabase.from('deals').update({ renewal_alert_sent_for: d.renewal_alert_sent_for })
        .eq('id', d.id).eq('renewal_alert_sent_for', d.run_end)
      failed.push(d.title)
    }
  }

  return json({ today, due: due.length, sent, failed })
})
