-- End a week early, clear history, and let a phone ask in the background what
-- its owner's partner has done.

alter table duel.members add column alert_token uuid not null default gen_random_uuid() unique;

-- Splits "close this week now" out of settle() so an early finish follows the same rules.
create function duel.close_week(p_household uuid, p_week uuid, p_next_start timestamptz, p_next_end timestamptz)
returns void language plpgsql set search_path = '' as $$
declare w duel.weeks; a int; b int; win text; pz text;
begin
  -- A challenge nobody answered lands in the middle.
  update duel.chores set points = round((points + challenge_points) / 2.0), challenge_state = 'split'
  where week_id = p_week and challenge_state = 'open';

  select * into w from duel.weeks where id = p_week;
  select coalesce(sum(c.points) filter (where m.slot = 'A'), 0),
         coalesce(sum(c.points) filter (where m.slot = 'B'), 0)
  into a, b
  from duel.chores c join duel.members m on m.id = c.member_id where c.week_id = p_week;

  win := case when a > b then 'A' when b > a then 'B' else 'TIE' end;
  if win <> 'TIE' then
    pz := coalesce(w.sealed_prize, duel.draw_prize(p_household));
  end if;
  update duel.weeks set closed_at = clock_timestamp(), score_a = a, score_b = b, winner = win, prize = pz
  where id = p_week;
  insert into duel.weeks (household_id, number, starts_at, ends_at, sealed_prize)
  values (p_household, w.number + 1, p_next_start, p_next_end,
    case when win = 'TIE' then w.sealed_prize end);  -- a tie carries the prize over
  perform duel.maybe_seal(p_household);
end $$;

create or replace function duel.settle(p_household uuid) returns void
language plpgsql set search_path = '' as $$
declare h duel.households; w duel.weeks; next_end timestamptz;
begin
  -- The row lock makes a second caller wait, then find nothing left to close.
  select * into h from duel.households where id = p_household for update;
  select * into w from duel.weeks where household_id = p_household and closed_at is null;
  if w.id is null or w.ends_at > now() then return; end if;
  next_end := duel.next_reset(now(), h.reset_dow, h.reset_time, h.tz);
  if exists (select 1 from duel.chores where week_id = w.id) then
    perform duel.close_week(p_household, w.id, w.ends_at, next_end);
  else  -- nobody played: slide the same week forward
    update duel.weeks set starts_at = now(), ends_at = next_end where id = w.id;
  end if;
end $$;

-- p_week is the week the player was looking at, so two taps can't end two weeks.
create function public.end_week_early(p_week int) returns void
language plpgsql security definer set search_path = '' as $$
declare m duel.members := duel.me(); h duel.households; w duel.weeks; next_end timestamptz;
begin
  perform duel.settle(m.household_id);
  select * into h from duel.households where id = m.household_id for update;
  select * into w from duel.weeks where household_id = h.id and closed_at is null;
  if w.number <> p_week then return; end if;
  if not exists (select 1 from duel.chores where week_id = w.id) then raise exception 'EMPTY_WEEK'; end if;
  -- Finish on the usual day, but never leave a new week shorter than three days.
  next_end := duel.next_reset(now() + interval '3 days', h.reset_dow, h.reset_time, h.tz);
  perform duel.close_week(h.id, w.id, now(), next_end);
end $$;

create function public.clear_history() returns void
language plpgsql security definer set search_path = '' as $$
declare m duel.members := duel.me();
begin
  delete from duel.weeks where household_id = m.household_id and closed_at is not null;
end $$;

-- What the partner has done since p_after. The phone's background check calls this
-- with its own token, because it can't refresh a sign-in while the app is closed.
create function public.partner_alerts(p_token uuid, p_after timestamptz default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare m duel.members; asked timestamptz := now();
begin
  select * into m from duel.members where alert_token = p_token;
  if m.id is null then raise exception 'BAD_TOKEN'; end if;
  perform duel.settle(m.household_id);
  return jsonb_build_object('now', asked, 'alerts', case when p_after is null then '[]'::jsonb else coalesce((
    select jsonb_agg(jsonb_build_object('id', x.id, 'title', x.title, 'body', x.body) order by x.at)
    from (
      select * from (
        select c.id, c.created_at as at,
          p.name || ' logged a chore' as title,
          c.title || ', ' || c.points || case when c.points = 1 then ' point' else ' points' end as body
        from duel.chores c join duel.members p on p.id = c.member_id
        where p.household_id = m.household_id and p.id <> m.id and c.created_at > p_after
        union all
        select w.id, w.closed_at, 'Week ' || w.number || ' is over',
          'Open Chore Duel to see who won.'
        from duel.weeks w where w.household_id = m.household_id and w.closed_at > p_after
      ) u order by u.at desc limit 8
    ) x), '[]') end);
end $$;

-- Give the app its own alert token. The rest of get_state is unchanged.
alter function public.get_state() rename to state_v1;
alter function public.state_v1() set schema duel;
create function public.get_state() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s jsonb := duel.state_v1(); m duel.members;
begin
  if s is null then return null; end if;
  m := duel.me();
  return s || jsonb_build_object('alert_token', m.alert_token);
end $$;

-- A seat that moves to a new phone gets a new token, so the old phone goes quiet.
create function duel.rotate_alert_token() returns trigger language plpgsql set search_path = '' as $$
begin new.alert_token := gen_random_uuid(); return new; end $$;
create trigger rotate_alert_token before update of user_id on duel.members
  for each row when (old.user_id is distinct from new.user_id) execute function duel.rotate_alert_token();

revoke all on all functions in schema duel from public, anon, authenticated;
do $$
declare f text;
begin
  foreach f in array array['get_state()', 'end_week_early(int)', 'clear_history()', 'partner_alerts(uuid, timestamptz)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
grant execute on function public.partner_alerts(uuid, timestamptz) to anon;
