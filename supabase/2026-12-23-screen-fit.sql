-- 2026-12-23: per-screen picture margins (fixes a panel that cuts off the edges)
-- CRM Supabase project wyguubkjefkefqosguio.
--
-- Run this BEFORE releasing the matching CRM build. It is safe with the current
-- player: the new "fit" value is extra data that older players ignore, and every
-- margin starts at 0, so nothing on the screens changes.
--
-- What it does: 4 new columns on screens, and screen_playlist() also returns them.
-- No rows are deleted. screen_playlist() is otherwise the same as in
-- 2026-12-11-screens.sql.
--
-- Before running, check nobody changed the live function by hand (this replaces it):
--   select pg_get_functiondef('public.screen_playlist(text)'::regprocedure);
--
-- Rollback, in this order (refresh any open Screens page after; saved margins are lost):
--   re-run ONLY the screen_playlist() block from 2026-12-11-screens.sql, then
--   alter table screens drop column if exists fit_top, drop column if exists fit_right,
--     drop column if exists fit_bottom, drop column if exists fit_left;

begin;
set local lock_timeout = '2s';

-- Percent of the screen to pull each edge in by.
alter table screens
  add column if not exists fit_top    numeric(4,2) not null default 0 check (fit_top    between 0 and 10),
  add column if not exists fit_right  numeric(4,2) not null default 0 check (fit_right  between 0 and 10),
  add column if not exists fit_bottom numeric(4,2) not null default 0 check (fit_bottom between 0 and 10),
  add column if not exists fit_left   numeric(4,2) not null default 0 check (fit_left   between 0 and 10);

create or replace function screen_playlist(p_key text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  s      screens%rowtype;
  today  date := (now() at time zone 'America/Los_Angeles')::date;
  result jsonb;
begin
  select * into s from screens where screen_key = p_key;
  if not found then
    return null;
  end if;

  with eligible as (
    select a.*
    from screen_ads a
    left join deals d on d.id = a.deal_id
    where a.active
      and (a.screen = 'both' or a.screen = s.side)
      and (a.kiosk_id is null or a.kiosk_id = s.kiosk_id)
      and (a.run_start is null or a.run_start <= today)
      and (a.run_end   is null or a.run_end   >= today)
      and (d.id is null or d.stage <> 'closed_lost')
  ),
  paid_zones as (
    select distinct zone from eligible where not is_house
  ),
  playing as (
    select e.* from eligible e
    where not e.is_house
       or e.zone not in (select zone from paid_zones)
  )
  select jsonb_build_object(
    'screen', jsonb_build_object(
      'name',                s.name,
      'side',                s.side,
      'app_url',             s.app_url,
      'banner_seconds',      s.banner_seconds,
      'takeover_every_sec',  s.takeover_every_sec,
      'takeover_seconds',    s.takeover_seconds,
      'reload_requested_at', s.reload_requested_at,
      'fit', jsonb_build_object(
        'top',    s.fit_top,
        'right',  s.fit_right,
        'bottom', s.fit_bottom,
        'left',   s.fit_left
      )
    ),
    'ads', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id',         p.id,
        'zone',       p.zone,
        'media_type', p.media_type,
        'file_url',   p.file_url,
        'seconds',    p.seconds
      ) order by p.zone, p.sort_order, p.created_at)
      from playing p
    ), '[]'::jsonb)
  ) into result;

  return result;
end;
$$;

notify pgrst, 'reload schema';
commit;

-- Verify after running:
--   select name, fit_top, fit_right, fit_bottom, fit_left from screens;  -- all 0
--   select screen_playlist('nope');                                     -- null
--   select screen_playlist(screen_key)->'screen'->'fit' from screens;    -- four zeros per screen
--   select has_function_privilege('anon','public.screen_playlist(text)','execute');  -- true
