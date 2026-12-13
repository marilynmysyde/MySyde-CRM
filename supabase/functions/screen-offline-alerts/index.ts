// supabase/functions/screen-offline-alerts/index.ts
// Emails Marilyn when a kiosk screen stops checking in, and again when it's back.
// Replaces Scalefusion's "inactive device" email (up to 4 hours late).
//
// Each player checks in about once a minute (screen_checkin sets
// screens.last_seen_at). This runs every minute from pg_cron
// (supabase/2026-12-13-screen-offline-alerts.sql):
//   • a screen silent for OFFLINE_AFTER_MIN → one "offline" email,
//     screens.offline_since = its last check-in
//   • that screen checking in again → one "back online" email,
//     screens.offline_since = null
// Screens that have never checked in (last_seen_at is null) are skipped, so a
// screen added in the CRM but not yet on a kiosk never alerts.
//
// Each email is claimed with a conditional update first, so two overlapping
// runs can't send it twice; if the email fails, the claim is undone and the
// next run tries again.
//
// Deploy:  supabase functions deploy screen-offline-alerts   (JWT check on;
//          the cron job sends the anon key)
// Secrets: RESEND_API_KEY, ALERT_EMAIL (already set), FROM_EMAIL (optional)

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const OFFLINE_AFTER_MIN = 10
const SCREENS_URL = 'https://crm.mysyde.com/screens'

type Screen = {
  id: string
  name: string
  last_seen_at: string | null
  offline_since: string | null
}

function pacific(iso: string): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    weekday: 'short', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit',
  }).format(new Date(iso)) + ' PT'
}

function duration(fromIso: string, toMs: number): string {
  const min = Math.max(1, Math.round((toMs - new Date(fromIso).getTime()) / 60_000))
  if (min < 60) return `${min} minute${min === 1 ? '' : 's'}`
  const h = Math.floor(min / 60), m = min % 60
  return `${h} hour${h === 1 ? '' : 's'}${m ? ` ${m} min` : ''}`
}

async function sendEmail(subject: string, text: string): Promise<boolean> {
  const resendKey  = Deno.env.get('RESEND_API_KEY')
  const alertEmail = Deno.env.get('ALERT_EMAIL')
  const fromEmail  = Deno.env.get('FROM_EMAIL') ?? 'alerts@mysyde.com'
  if (!resendKey || !alertEmail) {
    console.error('screen-offline-alerts: RESEND_API_KEY or ALERT_EMAIL is not set; no email sent')
    return false
  }
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method:  'POST',
      headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: `MySyde Kiosk <${fromEmail}>`, to: [alertEmail], subject, text }),
      // A hung request counts as failed, so the claim is undone and the next run retries.
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) console.error(`screen-offline-alerts: Resend ${res.status}: ${(await res.text()).slice(0, 300)}`)
    return res.ok
  } catch (err) {
    console.error('screen-offline-alerts: Resend request failed', err)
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

  const nowMs  = Date.now()
  const cutoff = new Date(nowMs - OFFLINE_AFTER_MIN * 60_000).toISOString()

  const { data: screens, error } = await supabase
    .from('screens')
    .select('id, name, last_seen_at, offline_since')
    .not('last_seen_at', 'is', null)
  if (error) return json({ error: error.message }, 500)

  const sent: string[] = []
  const failed: string[] = []

  for (const s of (screens ?? []) as Screen[]) {
    // Compare as times, not strings (Postgres and JS format them differently).
    const isOffline = new Date(s.last_seen_at!).getTime() < nowMs - OFFLINE_AFTER_MIN * 60_000

    if (isOffline && !s.offline_since) {
      // Claim: only if still unalerted and still silent.
      const { data: claimed } = await supabase
        .from('screens')
        .update({ offline_since: s.last_seen_at })
        .eq('id', s.id)
        .is('offline_since', null)
        .lt('last_seen_at', cutoff)
        .select('id')
      if (!claimed?.length) continue

      const ok = await sendEmail(
        `Kiosk screen OFFLINE: ${s.name}`,
        `${s.name} stopped checking in. Last check-in: ${pacific(s.last_seen_at!)} ` +
        `(${duration(s.last_seen_at!, nowMs)} ago).\n\n` +
        `What to check:\n` +
        `1. Screens tab: is it still Offline? ${SCREENS_URL}\n` +
        `2. Starlink app: is the internet down at the kiosk?\n` +
        `3. Chrome Remote Desktop: is the PC on? https://remotedesktop.google.com/access\n` +
        `4. If you can't reach it, ask someone to look at the screen in person.\n\n` +
        `You'll get another email when it's back online.\n`,
      )
      if (ok) sent.push(`offline:${s.name}`)
      else {
        await supabase.from('screens').update({ offline_since: null })
          .eq('id', s.id).eq('offline_since', s.last_seen_at!)
        failed.push(`offline:${s.name}`)
      }
    } else if (!isOffline && s.offline_since) {
      const { data: claimed } = await supabase
        .from('screens')
        .update({ offline_since: null })
        .eq('id', s.id)
        .eq('offline_since', s.offline_since)
        .select('id')
      if (!claimed?.length) continue

      const ok = await sendEmail(
        `Kiosk screen back online: ${s.name}`,
        `${s.name} is checking in again.\n\n` +
        `It was offline for about ${duration(s.offline_since, nowMs)} ` +
        `(last check-in before the outage: ${pacific(s.offline_since)}).\n\n` +
        `Screens tab: ${SCREENS_URL}\n`,
      )
      if (ok) sent.push(`online:${s.name}`)
      else {
        await supabase.from('screens').update({ offline_since: s.offline_since })
          .eq('id', s.id).is('offline_since', null)
        failed.push(`online:${s.name}`)
      }
    }
  }

  return json({ checked: screens?.length ?? 0, sent, failed })
})
