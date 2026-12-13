-- 2026-12-13 — Renewal reminders: one email per kiosk ad, 14 days before it ends
-- CRM Supabase project wyguubkjefkefqosguio. Additive: 1 new column; the
-- existing cron job 'renewal-alerts-daily' is re-created with an auth header.
--
-- Why: the job had been calling the function with no Authorization header
-- while the function verifies JWTs, so every daily run got HTTP 401 and no
-- reminder was ever sent. The anon key comes from Vault ('crm_anon_key',
-- created 2026-12-13 for screen-offline-alerts).
--
-- Run this SQL first, THEN deploy the new function (it reads the new column;
-- the old function ignores it, and the job only fires at 13:00 UTC).
--
-- Rollback:
--   select cron.unschedule('renewal-alerts-daily');
--   (re-create the old job without the header only if you want the old no-op back)
--   alter table deals drop column if exists renewal_alert_sent_for;

-- The run_end a reminder was last sent for. A renewed deal (later run_end)
-- gets a new reminder; nothing repeats for the same end date.
alter table deals add column if not exists renewal_alert_sent_for date;

select cron.unschedule('renewal-alerts-daily')
 where exists (select 1 from cron.job where jobname = 'renewal-alerts-daily');

-- Same time as before: 13:00 UTC (5 AM PST / 6 AM PDT).
select cron.schedule(
  'renewal-alerts-daily',
  '0 13 * * *',
  $$
  select net.http_post(
    url     := 'https://wyguubkjefkefqosguio.supabase.co/functions/v1/renewal-alerts',
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'crm_anon_key')
    ),
    body    := '{}'::jsonb,
    timeout_milliseconds := 30000
  );
  $$
);
