-- MySyde Screens: our own kiosk ad player (replaces Mandoe + Scalefusion)
-- Run once in the Supabase SQL editor (CRM project wyguubkjefkefqosguio).
-- Safe to re-run: every statement is "if not exists" / "or replace".
--
-- What it adds:
--   screens             one row per physical screen (each kiosk has Side 1 + Side 2)
--   screen_ads          the banner + takeover creatives that rotate on the screens
--   screen_play_counts  proof of play: how many times each ad played, per screen, per hour
--   screen_playlist()   what a screen should play (called by the player, no login)
--   screen_checkin()    the player's once-a-minute check-in + play counts (no login)
--   storage bucket "screen-ads" for the creative files
--
-- Security: the player page has no login. It can ONLY call the two functions
-- above, and only with its own secret screen key (in its URL). It cannot read
-- or change any CRM table directly.

-- ─────────────────────────────────────────────────────────
-- TABLES
-- ─────────────────────────────────────────────────────────

create table if not exists screens (
  id                   uuid primary key default gen_random_uuid(),
  kiosk_id             uuid references kiosks(id) on delete set null,
  side                 text not null default 'screen_1' check (side in ('screen_1','screen_2')),
  name                 text not null,
  app_url              text,                       -- what shows in the middle (our kiosk app)
  screen_key           text unique not null default encode(gen_random_bytes(16), 'hex'),
  banner_seconds       integer not null default 7  check (banner_seconds between 3 and 60),
  takeover_every_sec   integer not null default 60 check (takeover_every_sec between 15 and 3600),
  takeover_seconds     integer not null default 10 check (takeover_seconds between 3 and 60),
  last_seen_at         timestamp with time zone,
  now_playing          jsonb,
  player_version       text,
  reload_requested_at  timestamp with time zone,
  created_at           timestamp with time zone default now()
);

create table if not exists screen_ads (
  id           uuid primary key default gen_random_uuid(),
  title        text not null,
  deal_id      uuid references deals(id) on delete set null,
  kiosk_id     uuid references kiosks(id) on delete set null,  -- null = every kiosk
  zone         text not null check (zone in ('top','bottom','middle')),
  screen       text not null default 'both' check (screen in ('screen_1','screen_2','both')),
  file_url     text not null,
  file_path    text,                                           -- path inside the screen-ads bucket
  media_type   text not null default 'image' check (media_type in ('image','video')),
  seconds      integer check (seconds between 3 and 120),      -- null = the screen's default
  run_start    date,
  run_end      date,
  active       boolean not null default true,
  is_house     boolean not null default false,                 -- MySyde filler: only plays when a zone has no paid ads
  sort_order   integer not null default 0,
  created_at   timestamp with time zone default now()
);

create table if not exists screen_play_counts (
  screen_id  uuid not null references screens(id) on delete cascade,
  ad_id      uuid not null references screen_ads(id) on delete cascade,
  hour       timestamp with time zone not null,
  plays      integer not null default 0,
  primary key (screen_id, ad_id, hour)
);

-- Plays per ad over the last 30 days, for the Screens page (team only:
-- security_invoker means it follows the table's login-only rule).
create or replace view screen_ad_plays_30d with (security_invoker = true) as
  select ad_id, sum(plays)::int as plays
  from screen_play_counts
  where hour >= now() - interval '30 days'
  group by ad_id;
revoke all on screen_ad_plays_30d from anon;

create index if not exists screen_ads_zone_idx on screen_ads (zone, active);
create index if not exists screen_play_counts_ad_idx on screen_play_counts (ad_id, hour desc);

alter table screens            enable row level security;
alter table screen_ads         enable row level security;
alter table screen_play_counts enable row level security;

drop policy if exists "auth_all" on screens;
drop policy if exists "auth_all" on screen_ads;
drop policy if exists "auth_all" on screen_play_counts;
create policy "auth_all" on screens            for all to authenticated using (true) with check (true);
create policy "auth_all" on screen_ads         for all to authenticated using (true) with check (true);
create policy "auth_all" on screen_play_counts for all to authenticated using (true) with check (true);


-- ─────────────────────────────────────────────────────────
-- PLAYER FUNCTIONS (callable without login, key required)
-- ─────────────────────────────────────────────────────────

-- Everything a screen needs to play right now. Returns null for an unknown key.
-- Dates use Morgan Hill time. An ad plays when it is switched on, inside its run
-- dates, meant for this screen's side and kiosk, and its deal isn't closed-lost.
-- House ads only fill a zone that has no paid ads running.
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
      'reload_requested_at', s.reload_requested_at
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

-- The player calls this about once a minute: "I'm alive, this is what's on,
-- these ads played this many times." Returns the reload flag so the CRM's
-- "Reload screen" button works. p_plays = [{"ad_id": "...", "hour": "...", "plays": 9}, ...]
create or replace function screen_checkin(
  p_key         text,
  p_now_playing jsonb default null,
  p_version     text  default null,
  p_plays       jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  s screens%rowtype;
begin
  select * into s from screens where screen_key = p_key;
  if not found then
    return null;
  end if;

  -- The heartbeat is saved first, on its own, so a bad play entry below can
  -- never make the screen look offline.
  update screens
     set last_seen_at   = now(),
         now_playing    = case when pg_column_size(p_now_playing) <= 2000 then p_now_playing end,
         player_version = left(p_version, 40)
   where id = s.id;

  -- Only ads meant for this screen (its side and kiosk), only hours from the
  -- last 7 days (a player that was offline catches up), and never more than
  -- 1200 plays per ad per hour in total: the most a 3-second banner can show.
  if jsonb_typeof(p_plays) = 'array' then
    begin
      insert into screen_play_counts (screen_id, ad_id, hour, plays)
      select s.id, a.id, date_trunc('hour', (x->>'hour')::timestamptz) as h,
             least(sum(greatest(coalesce((x->>'plays')::int, 0), 0)), 1200)
      from jsonb_array_elements(p_plays) x
      join screen_ads a on a.id::text = x->>'ad_id'
      where (a.screen = 'both' or a.screen = s.side)
        and (a.kiosk_id is null or a.kiosk_id = s.kiosk_id)
        and (x->>'hour')::timestamptz between now() - interval '7 days' and now() + interval '1 hour'
      group by a.id, h
      on conflict (screen_id, ad_id, hour)
        do update set plays = least(screen_play_counts.plays + excluded.plays, 1200);
    exception when others then
      -- Malformed entry: skip this batch of counts, keep the heartbeat.
      null;
    end;
  end if;

  return jsonb_build_object('reload_requested_at', s.reload_requested_at);
end;
$$;

revoke all on function screen_playlist(text) from public;
revoke all on function screen_checkin(text, jsonb, text, jsonb) from public;
grant execute on function screen_playlist(text) to anon, authenticated;
grant execute on function screen_checkin(text, jsonb, text, jsonb) to anon, authenticated;


-- ─────────────────────────────────────────────────────────
-- STORAGE: creative files (public read so the screens can load them)
-- ─────────────────────────────────────────────────────────

insert into storage.buckets (id, name, public)
values ('screen-ads', 'screen-ads', true)
on conflict (id) do update set public = true;

-- Only image and video files can go in (no HTML or SVG on a public URL).
update storage.buckets
   set allowed_mime_types = array['image/jpeg','image/png','image/webp','image/gif','video/mp4']
 where id = 'screen-ads';

drop policy if exists "screen_ads_team_select" on storage.objects;
drop policy if exists "screen_ads_team_insert" on storage.objects;
drop policy if exists "screen_ads_team_update" on storage.objects;
drop policy if exists "screen_ads_team_delete" on storage.objects;
-- Deleting files needs read access too, or remove() quietly does nothing.
create policy "screen_ads_team_select" on storage.objects for select to authenticated
  using (bucket_id = 'screen-ads');
create policy "screen_ads_team_insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'screen-ads');
create policy "screen_ads_team_update" on storage.objects for update to authenticated
  using (bucket_id = 'screen-ads') with check (bucket_id = 'screen-ads');
create policy "screen_ads_team_delete" on storage.objects for delete to authenticated
  using (bucket_id = 'screen-ads');


-- ─────────────────────────────────────────────────────────
-- Verify after running:
--   select screen_playlist('nope');   -- returns null (unknown key)
--   select count(*) from screens;     -- 0 until you add screens on the Screens page
-- ─────────────────────────────────────────────────────────
