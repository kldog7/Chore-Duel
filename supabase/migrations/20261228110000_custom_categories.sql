-- Categories a household makes for itself. Removing one hides it from the lists
-- but keeps its name on chores already logged.

create table duel.categories (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references duel.households on delete cascade,
  name text not null check (char_length(name) between 1 and 24),
  emoji text not null check (char_length(emoji) between 1 and 12),
  removed_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index one_active_name on duel.categories (household_id, lower(name)) where removed_at is null;
alter table duel.categories enable row level security;

-- "category" stays a built-in one, so an app that hasn't been updated still works.
alter table duel.chores add column custom_id uuid references duel.categories;

create function duel.own_category(p_household uuid, p_id uuid) returns uuid
language plpgsql stable set search_path = '' as $$
begin
  if p_id is not null and not exists (
    select 1 from duel.categories where id = p_id and household_id = p_household) then
    raise exception 'BAD_CATEGORY';
  end if;
  return p_id;
end $$;

create function public.add_category(p_name text, p_emoji text) returns void
language plpgsql security definer set search_path = '' as $$
declare m duel.members := duel.me();
begin
  perform 1 from duel.households where id = m.household_id for update;
  if (select count(*) from duel.categories where household_id = m.household_id and removed_at is null) >= 20 then
    raise exception 'TOO_MANY_CATEGORIES';
  end if;
  insert into duel.categories (household_id, name, emoji) values (m.household_id, trim(p_name), trim(p_emoji));
exception when unique_violation then raise exception 'CATEGORY_EXISTS';
end $$;

create function public.remove_category(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare m duel.members := duel.me();
begin
  update duel.categories set removed_at = now()
  where id = p_id and household_id = m.household_id and removed_at is null;
end $$;

create or replace function public.log_chores(p_items jsonb, p_scoring uuid default null) returns void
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
    insert into duel.chores (week_id, member_id, title, category, custom_id, minutes, points, ai_points, reason)
    values (wid, m.id, trim(i ->> 'title'), i ->> 'category',
      duel.own_category(m.household_id, (i ->> 'custom_id')::uuid),
      (i ->> 'minutes')::int, (i ->> 'points')::int,
      (ai -> (i ->> 'ai_index')::int ->> 'points')::int,
      left(coalesce(ai -> (i ->> 'ai_index')::int ->> 'reason', ''), 200));
  end loop;
end $$;

drop function public.edit_chore(uuid, text, text, int, int);
create function public.edit_chore(p_id uuid, p_title text, p_category text, p_minutes int, p_points int, p_custom uuid default null)
returns void language plpgsql security definer set search_path = '' as $$
declare c duel.chores := duel.my_open_chore(p_id, true); m duel.members := duel.me();
begin
  if c.challenge_state is not null and p_points <> c.points then raise exception 'CHALLENGED'; end if;
  update duel.chores set title = trim(p_title), category = p_category, minutes = p_minutes, points = p_points,
    custom_id = duel.own_category(m.household_id, p_custom)
  where id = c.id;
end $$;

create or replace function public.begin_scoring(p_input text) returns jsonb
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
  return jsonb_build_object('id', sid,
    'recent', coalesce((
      select jsonb_agg(jsonb_build_object('title', t.title, 'minutes', t.minutes, 'points', t.points))
      from (select c.title, c.minutes, c.points from duel.chores c join duel.weeks w on w.id = c.week_id
            where w.household_id = m.household_id order by c.created_at desc limit 25) t), '[]'),
    'categories', coalesce((
      select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name) order by c.created_at)
      from duel.categories c where c.household_id = m.household_id and c.removed_at is null), '[]'));
end $$;

create or replace function public.get_state() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s jsonb := duel.state_v1(); m duel.members;
begin
  if s is null then return null; end if;
  m := duel.me();
  return s || jsonb_build_object(
    'alert_token', m.alert_token,
    'categories', coalesce((
      select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'emoji', c.emoji) order by c.created_at)
      from duel.categories c where c.household_id = m.household_id and c.removed_at is null), '[]'),
    'chores', coalesce((
      select jsonb_agg(x.chore || jsonb_build_object('custom',
        case when k.id is not null then jsonb_build_object('id', k.id, 'name', k.name, 'emoji', k.emoji) end) order by x.n)
      from jsonb_array_elements(s -> 'chores') with ordinality as x(chore, n)
      join duel.chores c on c.id = (x.chore ->> 'id')::uuid
      left join duel.categories k on k.id = c.custom_id), '[]'));
end $$;

revoke all on function duel.own_category(uuid, uuid) from public, anon, authenticated;
do $$
declare f text;
begin
  foreach f in array array['add_category(text, text)', 'remove_category(uuid)', 'edit_chore(uuid, text, text, int, int, uuid)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
