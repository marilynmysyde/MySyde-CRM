-- Payments ledger hardening (2026-12-12). Run in the Supabase SQL editor
-- (one transaction). Safe to re-run.
--
-- 1. stripe_ref: the Stripe id of the payment (in_… for an invoice, cs_… for a
--    one-time checkout), unique, so the same Stripe payment can never be saved
--    twice. Before this, the webhook looked for the id inside the notes text.
--    Existing rows get it from their notes ("… Stripe: in_xxx."). Rows typed
--    in by hand keep it empty (empty values don't clash).
-- 2. Deleting a deal no longer deletes its payment history: the deal_id link
--    changes from ON DELETE CASCADE to ON DELETE RESTRICT, so a deal that has
--    payments can't be deleted (the CRM shows a message instead).
--
-- Order: run this BEFORE deploying the webhook version that writes stripe_ref.
--
-- Rollback: first redeploy the previous webhook (it doesn't use stripe_ref),
-- then run, in one transaction:
--   begin;
--   alter table payments drop constraint payments_deal_id_fkey,
--     add constraint payments_deal_id_fkey foreign key (deal_id)
--     references deals(id) on delete cascade;
--   drop index if exists payments_stripe_ref_key;
--   alter table payments drop column if exists stripe_ref;
--   commit;

begin;
set local lock_timeout = '5s';

alter table payments add column if not exists stripe_ref text;

update payments
   set stripe_ref = substring(notes from 'Stripe: ((?:in|cs)_[A-Za-z0-9_]+)')
 where stripe_ref is null
   and notes ~ 'Stripe: (in|cs)_[A-Za-z0-9_]+';

create unique index if not exists payments_stripe_ref_key on payments (stripe_ref);

alter table payments drop constraint if exists payments_deal_id_fkey;
alter table payments
  add constraint payments_deal_id_fkey foreign key (deal_id)
  references deals(id) on delete restrict;

commit;
