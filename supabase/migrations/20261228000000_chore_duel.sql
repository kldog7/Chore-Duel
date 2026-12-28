-- Chore Duel. Tables live in the private schema "duel", which the web API does
-- not expose. The app can only reach them through the functions in "public".

create schema if not exists duel;
revoke all on schema duel from public;

create table duel.config (
  id boolean primary key default true check (id),
  max_households int not null default 1,   -- the APK is public, so lock the server to one home
  daily_ai_limit int not null default 60
);
insert into duel.config default values;

-- Holds the Android signing key so every build can update the last one.
create table duel.build_secrets (key text primary key, value text not null);

create table duel.households (
  id uuid primary key default gen_random_uuid(),
  join_code text not null unique,
  ha_token uuid not null default gen_random_uuid() unique,
  tz text not null,
  reset_dow int not null default 0 check (reset_dow between 0 and 6),  -- 0 = Sunday
  reset_time time not null default '20:00',
  created_at timestamptz not null default now()
);

create table duel.members (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references duel.households on delete cascade,
  user_id uuid not null unique,
  slot text not null check (slot in ('A', 'B')),
  name text not null check (char_length(name) between 1 and 20),
  unique (household_id, slot)
);

create table duel.weeks (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references duel.households on delete cascade,
  number int not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  sealed_prize text,             -- never returned by any function while the week is open
  closed_at timestamptz,
  score_a int, score_b int,
  winner text check (winner in ('A', 'B', 'TIE')),
  prize text,                    -- revealed copy, set when the week closes
  claimed_at timestamptz,
  unique (household_id, number)
);
create unique index one_open_week on duel.weeks (household_id) where closed_at is null;

create table duel.ai_scorings (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references duel.households on delete cascade,
  member_id uuid not null references duel.members on delete cascade,
  input text not null,
  result jsonb,
  created_at timestamptz not null default now()
);
create index on duel.ai_scorings (household_id, created_at);

create table duel.chores (
  id uuid primary key default gen_random_uuid(),
  week_id uuid not null references duel.weeks on delete cascade,
  member_id uuid not null references duel.members on delete cascade,
  title text not null check (char_length(title) between 1 and 80),
  category text not null check (category in
    ('CLEANING','KITCHEN','LAUNDRY','PETS','YARD','MAINTENANCE','ERRANDS')),
  minutes int not null check (minutes between 1 and 600),
  points int not null check (points between 1 and 100),
  ai_points int,                 -- what the AI said, null when typed in by hand
  reason text not null default '',
  challenge_points int check (challenge_points between 1 and 100),
  challenge_state text check (challenge_state in ('open', 'accepted', 'split')),
  created_at timestamptz not null default now()
);
create index on duel.chores (week_id);

create table duel.prizes (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references duel.households on delete cascade,
  member_id uuid not null references duel.members on delete cascade,
  text text not null check (char_length(text) between 1 and 80),
  last_drawn_at timestamptz,
  created_at timestamptz not null default now()
);

alter table duel.config enable row level security;
alter table duel.build_secrets enable row level security;
alter table duel.households enable row level security;
alter table duel.members enable row level security;
alter table duel.weeks enable row level security;
alter table duel.ai_scorings enable row level security;
alter table duel.chores enable row level security;
alter table duel.prizes enable row level security;

-- ---------- internals ----------

create function duel.next_reset(p_after timestamptz, p_dow int, p_time time, p_tz text)
returns timestamptz language plpgsql stable set search_path = '' as $$
declare
  local_ts timestamp := p_after at time zone p_tz;
  d date := local_ts::date + ((p_dow - extract(dow from local_ts)::int + 7) % 7);
begin
  if (d + p_time) at time zone p_tz <= p_after then d := d + 7; end if;
  return (d + p_time) at time zone p_tz;
end $$;

create function duel.new_code() returns text language sql volatile set search_path = '' as $$
  select string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789',
    (get_byte(b, i) % 32) + 1, 1), '')
  from (select decode(replace(gen_random_uuid()::text, '-', ''), 'hex') as b) x,
       unnest(array[0,1,2,3,4,5,10,11]) i  -- skips the uuid version and variant bytes
$$;

create function duel.me() returns duel.members
language plpgsql stable security definer set search_path = '' as $$
declare m duel.members;
begin
  select * into m from duel.members
  where user_id = (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid;
  if m.id is null then raise exception 'NOT_IN_HOUSEHOLD'; end if;
  return m;
end $$;

-- Picks a random prize, avoiding the most recently drawn one when there is a choice.
create function duel.draw_prize(p_household uuid) returns text
language plpgsql volatile set search_path = '' as $$
declare p duel.prizes;
begin
  select * into p from duel.prizes
  where household_id = p_household
    and (last_drawn_at is null
      or last_drawn_at < (select max(last_drawn_at) from duel.prizes where household_id = p_household)
      or (select count(*) from duel.prizes where household_id = p_household) = 1)
  order by random() limit 1;
  if p.id is null then return null; end if;
  update duel.prizes set last_drawn_at = clock_timestamp() where id = p.id;
  return p.text;
end $$;

-- Seals this week's prize once the pool is big enough to keep it a surprise.
create function duel.maybe_seal(p_household uuid) returns void
language plpgsql set search_path = '' as $$
begin
  if (select count(*) from duel.prizes where household_id = p_household) >= 3 then
    update duel.weeks set sealed_prize = duel.draw_prize(p_household)
    where household_id = p_household and closed_at is null and sealed_prize is null;
  end if;
end $$;

-- Closes a finished week exactly once. The row lock makes a second caller wait,
-- then find nothing left to close.
create function duel.settle(p_household uuid) returns void
language plpgsql set search_path = '' as $$
declare
  h duel.households; w duel.weeks; a int; b int; n int; win text; pz text;
begin
  select * into h from duel.households where id = p_household for update;
  select * into w from duel.weeks where household_id = p_household and closed_at is null;
  if w.id is null or w.ends_at > now() then return; end if;

  -- A challenge nobody answered lands in the middle.
  update duel.chores set points = round((points + challenge_points) / 2.0), challenge_state = 'split'
  where week_id = w.id and challenge_state = 'open';

  select coalesce(sum(c.points) filter (where m.slot = 'A'), 0),
         coalesce(sum(c.points) filter (where m.slot = 'B'), 0), count(*)
  into a, b, n
  from duel.chores c join duel.members m on m.id = c.member_id where c.week_id = w.id;

  if n = 0 then  -- nobody played: slide the same week forward
    update duel.weeks set starts_at = now(),
      ends_at = duel.next_reset(now(), h.reset_dow, h.reset_time, h.tz) where id = w.id;
    return;
  end if;

  win := case when a > b then 'A' when b > a then 'B' else 'TIE' end;
  if win <> 'TIE' then
    pz := coalesce(w.sealed_prize, duel.draw_prize(p_household));
  end if;
  update duel.weeks set closed_at = now(), score_a = a, score_b = b, winner = win, prize = pz
  where id = w.id;
  insert into duel.weeks (household_id, number, starts_at, ends_at, sealed_prize)
  values (p_household, w.number + 1, w.ends_at,
    duel.next_reset(now(), h.reset_dow, h.reset_time, h.tz),
    case when win = 'TIE' then w.sealed_prize end);  -- a tie carries the prize over
  perform duel.maybe_seal(p_household);
end $$;

create function duel.settle_all() returns void
language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  for r in select household_id from duel.weeks where closed_at is null and ends_at <= now() loop
    perform duel.settle(r.household_id);
  end loop;
end $$;

create function duel.my_open_chore(p_chore uuid, p_mine boolean) returns duel.chores
language plpgsql set search_path = '' as $$
declare m duel.members := duel.me(); c duel.chores;
begin
  perform duel.settle(m.household_id);
  select ch.* into c from duel.chores ch join duel.weeks w on w.id = ch.week_id
  where ch.id = p_chore and w.household_id = m.household_id and w.closed_at is null
    and (ch.member_id = m.id) = p_mine for update of ch;
  if c.id is null then raise exception 'CHORE_LOCKED'; end if;
  return c;
end $$;

-- ---------- what the app can call ----------

create function public.get_state() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare m duel.members; h duel.households; w duel.weeks;
begin
  begin m := duel.me(); exception when raise_exception then return null; end;
  perform duel.settle(m.household_id);
  select * into h from duel.households where id = m.household_id;
  select * into w from duel.weeks where household_id = h.id and closed_at is null;
  return jsonb_build_object(
    'me', m.slot,
    'now', now(),
    'household', jsonb_build_object('join_code', h.join_code, 'ha_token', h.ha_token, 'tz', h.tz,
      'reset_dow', h.reset_dow, 'reset_time', to_char(h.reset_time, 'HH24:MI')),
    'names', (select jsonb_object_agg(slot, name) from duel.members where household_id = h.id),
    'week', jsonb_build_object('number', w.number, 'starts_at', w.starts_at, 'ends_at', w.ends_at,
      'sealed', w.sealed_prize is not null),
    'chores', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'slot', cm.slot,
        'title', c.title, 'category', c.category, 'minutes', c.minutes, 'points', c.points,
        'ai_points', c.ai_points, 'reason', c.reason, 'challenge_points', c.challenge_points,
        'challenge_state', c.challenge_state, 'created_at', c.created_at) order by c.created_at desc)
      from duel.chores c join duel.members cm on cm.id = c.member_id where c.week_id = w.id), '[]'),
    'prizes', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'text', p.text, 'slot', pm.slot)
        order by p.created_at)
      from duel.prizes p join duel.members pm on pm.id = p.member_id where p.household_id = h.id), '[]'),
    'history', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'number', x.number,
        'starts_at', x.starts_at, 'closed_at', x.closed_at, 'score_a', x.score_a, 'score_b', x.score_b,
        'winner', x.winner, 'prize', x.prize, 'claimed', x.claimed_at is not null,
        'best', (select jsonb_build_object('title', c.title, 'points', c.points, 'slot', cm.slot)
          from duel.chores c join duel.members cm on cm.id = c.member_id
          where c.week_id = x.id order by c.points desc, c.created_at limit 1)) order by x.number desc)
      from (select * from duel.weeks where household_id = h.id and closed_at is not null
        order by number desc limit 52) x), '[]')
  );
end $$;

create function public.create_household(p_name text, p_tz text, p_reset_dow int, p_reset_time time)
returns void language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := (current_setting('request.jwt.claims', true)::jsonb ->> 'sub')::uuid;
  cfg duel.config; hid uuid;
begin
  if uid is null then raise exception 'NOT_SIGNED_IN'; end if;
  select * into cfg from duel.config for update;
  if (select count(*) from duel.households) >= cfg.max_households then raise exception 'SERVER_FULL'; end if;
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = p_tz) then
    raise exception 'BAD_TIMEZONE';
  end if;
  insert into duel.households (join_code, tz, reset_dow, reset_time)
  values (duel.new_code(), p_tz, p_reset_dow, p_reset_time) returning id into hid;
  insert into duel.members (household_id, user_id, slot, name) values (hid, uid, 'A', trim(p_name));
  insert into duel.weeks (household_id, number, starts_at, ends_at)
  values (hid, 1, now(), duel.next_reset(now(), p_reset_dow, p_reset_time, p_tz));
end $$;

create function public.peek_household(p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare hid uuid;
begin
  select id into hid from duel.households
  where join_code = upper(regexp_replace(p_code, '[^A-Za-z0-9]', '', 'g'));
  if hid is null then raise exception 'BAD_CODE'; end if;
  return (select jsonb_object_agg(slot, name) from duel.members where household_id = hid);
end $$;

-- p_seat moves an existing player to this phone (new phone, or app reinstalled).
create function public.join_household(p_code text, p_name text, p_seat text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := (current_setting('request.jwt.claims', true)::jsonb ->> 'sub')::uuid;
  hid uuid;
begin
  if uid is null then raise exception 'NOT_SIGNED_IN'; end if;
  select id into hid from duel.households
  where join_code = upper(regexp_replace(p_code, '[^A-Za-z0-9]', '', 'g')) for update;
  if hid is null then raise exception 'BAD_CODE'; end if;
  if p_seat is not null then
    update duel.members set user_id = uid where household_id = hid and slot = p_seat;
    if not found then raise exception 'BAD_CODE'; end if;
  elsif (select count(*) from duel.members where household_id = hid) >= 2 then
    raise exception 'HOUSEHOLD_FULL';
  else
    insert into duel.members (household_id, user_id, slot, name) values (hid, uid, 'B', trim(p_name));
  end if;
end $$;

create function public.log_chores(p_items jsonb, p_scoring uuid default null) returns void
language plpgsql security definer set search_path = '' as $$
declare m duel.members := duel.me(); wid uuid; i jsonb; ai jsonb;
begin
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 12 then
    raise exception 'BAD_ITEMS';
  end if;
  perform duel.settle(m.household_id);
  select id into wid from duel.weeks where household_id = m.household_id and closed_at is null;
  select result into ai from duel.ai_scorings where id = p_scoring and member_id = m.id;
  for i in select * from jsonb_array_elements(p_items) loop
    insert into duel.chores (week_id, member_id, title, category, minutes, points, ai_points, reason)
    values (wid, m.id, trim(i ->> 'title'), i ->> 'category', (i ->> 'minutes')::int, (i ->> 'points')::int,
      (ai -> (i ->> 'ai_index')::int ->> 'points')::int,
      left(coalesce(ai -> (i ->> 'ai_index')::int ->> 'reason', ''), 200));
  end loop;
end $$;

create function public.edit_chore(p_id uuid, p_title text, p_category text, p_minutes int, p_points int)
returns void language plpgsql security definer set search_path = '' as $$
declare c duel.chores := duel.my_open_chore(p_id, true);
begin
  if c.challenge_state is not null and p_points <> c.points then raise exception 'CHALLENGED'; end if;
  update duel.chores set title = trim(p_title), category = p_category, minutes = p_minutes, points = p_points
  where id = c.id;
end $$;

create function public.delete_chore(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare c duel.chores := duel.my_open_chore(p_id, true);
begin delete from duel.chores where id = c.id; end $$;

create function public.challenge_chore(p_id uuid, p_points int) returns void
language plpgsql security definer set search_path = '' as $$
declare c duel.chores := duel.my_open_chore(p_id, false);
begin
  if c.challenge_state is not null then raise exception 'CHALLENGED'; end if;
  if p_points >= c.points then raise exception 'CHALLENGE_TOO_HIGH'; end if;
  update duel.chores set challenge_points = p_points, challenge_state = 'open' where id = c.id;
end $$;

create function public.answer_challenge(p_id uuid, p_accept boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare c duel.chores := duel.my_open_chore(p_id, true);
begin
  if c.challenge_state is distinct from 'open' then raise exception 'NO_CHALLENGE'; end if;
  update duel.chores set
    points = case when p_accept then c.challenge_points else round((c.points + c.challenge_points) / 2.0) end,
    challenge_state = case when p_accept then 'accepted' else 'split' end
  where id = c.id;
end $$;

create function public.add_prize(p_text text) returns void
language plpgsql security definer set search_path = '' as $$
declare m duel.members := duel.me();
begin
  perform duel.settle(m.household_id);
  if (select count(*) from duel.prizes where household_id = m.household_id) >= 50 then
    raise exception 'TOO_MANY_PRIZES';
  end if;
  insert into duel.prizes (household_id, member_id, text) values (m.household_id, m.id, trim(p_text));
  perform duel.maybe_seal(m.household_id);
end $$;

create function public.delete_prize(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare m duel.members := duel.me();
begin delete from duel.prizes where id = p_id and household_id = m.household_id; end $$;

create function public.set_claimed(p_week uuid, p_claimed boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare m duel.members := duel.me();
begin
  update duel.weeks set claimed_at = case when p_claimed then now() end
  where id = p_week and household_id = m.household_id and closed_at is not null;
end $$;

create function public.update_settings(p_name text, p_reset_dow int, p_reset_time time) returns void
language plpgsql security definer set search_path = '' as $$
declare m duel.members := duel.me(); h duel.households;
begin
  perform duel.settle(m.household_id);
  update duel.members set name = trim(p_name) where id = m.id;
  select * into h from duel.households where id = m.household_id;
  if (h.reset_dow, h.reset_time) is distinct from (p_reset_dow, p_reset_time) then
    update duel.households set reset_dow = p_reset_dow, reset_time = p_reset_time where id = h.id;
    update duel.weeks set ends_at = duel.next_reset(now(), p_reset_dow, p_reset_time, h.tz)
    where household_id = h.id and closed_at is null;
  end if;
end $$;

-- Called by the "score" function before it spends money on the AI.
create function public.begin_scoring(p_input text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare m duel.members := duel.me(); sid uuid;
begin
  if char_length(trim(p_input)) not between 2 and 500 then raise exception 'BAD_INPUT'; end if;
  perform 1 from duel.households where id = m.household_id for update;
  if (select count(*) from duel.ai_scorings
      where household_id = m.household_id and created_at > now() - interval '1 day')
     >= (select daily_ai_limit from duel.config) then raise exception 'AI_LIMIT'; end if;
  insert into duel.ai_scorings (household_id, member_id, input)
  values (m.household_id, m.id, trim(p_input)) returning id into sid;
  return jsonb_build_object('id', sid, 'recent', coalesce((
    select jsonb_agg(jsonb_build_object('title', t.title, 'minutes', t.minutes, 'points', t.points))
    from (select c.title, c.minutes, c.points from duel.chores c join duel.weeks w on w.id = c.week_id
          where w.household_id = m.household_id order by c.created_at desc limit 25) t), '[]'));
end $$;

create function public.finish_scoring(p_id uuid, p_result jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare m duel.members := duel.me();
begin
  update duel.ai_scorings set result = p_result
  where id = p_id and member_id = m.id and result is null;
end $$;

-- Read-only scoreboard for Home Assistant, unlocked by the household's token.
create function public.ha_scoreboard(p_token uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare h duel.households; w duel.weeks; l duel.weeks; a int; b int; na text; nb text;
begin
  select * into h from duel.households where ha_token = p_token;
  if h.id is null then raise exception 'BAD_TOKEN'; end if;
  perform duel.settle(h.id);
  select * into w from duel.weeks where household_id = h.id and closed_at is null;
  select * into l from duel.weeks where household_id = h.id and closed_at is not null order by number desc limit 1;
  select name into na from duel.members where household_id = h.id and slot = 'A';
  select name into nb from duel.members where household_id = h.id and slot = 'B';
  select coalesce(sum(c.points) filter (where m.slot = 'A'), 0), coalesce(sum(c.points) filter (where m.slot = 'B'), 0)
  into a, b from duel.chores c join duel.members m on m.id = c.member_id where c.week_id = w.id;
  return jsonb_build_object('week', w.number, 'ends_at', w.ends_at,
    'player_a', na, 'player_b', nb, 'score_a', a, 'score_b', b,
    'leader', case when a > b then na when b > a then nb else 'Tied' end,
    'last_week', l.number,
    'last_winner', case l.winner when 'A' then na when 'B' then nb when 'TIE' then 'Tie' end,
    'last_prize', l.prize);
end $$;

-- ---------- permissions ----------

revoke all on all functions in schema duel from public;
grant usage on schema public to anon, authenticated;
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig, p.proname from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.proname in
    ('get_state','create_household','peek_household','join_household','log_chores','edit_chore',
     'delete_chore','challenge_chore','answer_challenge','add_prize','delete_prize','set_claimed',
     'update_settings','begin_scoring','finish_scoring','ha_scoreboard')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to authenticated', f.sig);
  end loop;
end $$;
grant execute on function public.ha_scoreboard(uuid) to anon;

-- Crown the winner on time even when nobody has the app open.
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron;
    perform cron.schedule('chore-duel-settle', '* * * * *', 'select duel.settle_all()');
  end if;
end $$;
