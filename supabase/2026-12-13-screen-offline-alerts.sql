-- 2026-12-13 — Kiosk screen offline alerts (replaces Scalefusion's 4-hour email)
-- CRM Supabase project wyguubkjefkefqosguio. Additive only: 1 new column, 1 cron job.
--
-- Before running: deploy the function (supabase functions deploy screen-offline-alerts)
-- and store the project's anon key in Vault once, outside this file:
--   select vault.create_secret('<anon key>', 'crm_anon_key', 'Anon key for cron calls to edge functions');
-- (The anon key is the public key the CRM website already ships; the function
-- itself uses the service role key from its own secrets.)
--
-- Rollback:
--   select cron.unschedule('screen-offline-alerts');
--   alter table screens drop column if exists offline_since;
--   delete from vault.secrets where name = 'crm_anon_key';

-- Set when the "offline" email goes out (= the screen's last check-in before
-- going quiet); cleared when the "back online" email goes out.
alter table screens add column if not exists offline_since timestamp with time zone;

-- Every minute. A screen is called offline after 10 minutes without a check-in,
-- so the email arrives about 10–11 minutes after it went quiet.
select cron.unschedule('screen-offline-alerts')
 where exists (select 1 from cron.job where jobname = 'screen-offline-alerts');

select cron.schedule(
  'screen-offline-alerts',
  '* * * * *',
  $$
  select net.http_post(
    url     := 'https://wyguubkjefkefqosguio.supabase.co/functions/v1/screen-offline-alerts',
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'crm_anon_key')
    ),
    body    := '{}'::jsonb,
    timeout_milliseconds := 15000
  );
  $$
);
