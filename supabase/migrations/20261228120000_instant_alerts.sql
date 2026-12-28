-- Instant alerts. Logging a chore sends the partner's phone an empty nudge through
-- Google's push service, and the phone then fetches the alert itself with partner_alerts.
-- Nothing about the chore passes through Google.

alter table duel.members add column push_token text;
alter table duel.config add column push_url text;  -- set by scripts/deploy.sh once push is set up

-- A one-time ticket lets the push function look up who to nudge, so it needs no database key.
create table duel.pushes (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references duel.members on delete cascade,
  created_at timestamptz not null default now()
);
create index on duel.pushes (member_id);
alter table duel.pushes enable row level security;

create function duel.nudge_partner() returns trigger
language plpgsql security definer set search_path = '' as $$
declare target text := (select push_url from duel.config); ticket uuid;
begin
  if target is null then return null; end if;
  delete from duel.pushes where created_at < now() - interval '1 hour';
  for ticket in
    insert into duel.pushes (member_id)
    select distinct p.id from added a
      join duel.members m on m.id = a.member_id
      join duel.members p on p.household_id = m.household_id and p.id <> m.id
    where p.push_token is not null
      -- Chores logged together share one nudge.
      and not exists (select 1 from duel.pushes q where q.member_id = p.id and q.created_at = now())
    returning id
  loop
    perform net.http_post(url => target, body => jsonb_build_object('ticket', ticket), timeout_milliseconds => 10000);
  end loop;
  return null;
exception when others then  -- a failed nudge must never lose the chore
  raise warning 'Nudge failed: %', sqlerrm;
  return null;
end $$;
create trigger nudge_partner after insert on duel.chores
  referencing new table as added for each statement execute function duel.nudge_partner();

-- The phone registers itself with its alert token, because Google can change the
-- push address while the app is closed.
create function public.set_push_token(p_token uuid, p_push text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if char_length(p_push) not between 20 and 4096 then raise exception 'BAD_INPUT'; end if;
  update duel.members set push_token = p_push where alert_token = p_token;
  if not found then raise exception 'BAD_TOKEN'; end if;
end $$;

create function public.take_push(p_ticket uuid) returns text
language sql security definer set search_path = '' as $$
  with used as (delete from duel.pushes where id = p_ticket and created_at > now() - interval '1 hour' returning member_id)
  select m.push_token from duel.members m join used on used.member_id = m.id;
$$;

-- For addresses Google says are dead. Knowing the address is the permission.
create function public.forget_push_token(p_push text) returns void
language sql security definer set search_path = '' as $$
  update duel.members set push_token = null where push_token = p_push;
$$;

-- A seat that moves to a new phone stops nudging the old one.
create or replace function duel.rotate_alert_token() returns trigger language plpgsql set search_path = '' as $$
begin new.alert_token := gen_random_uuid(); new.push_token := null; return new; end $$;

revoke all on function duel.nudge_partner() from public, anon, authenticated;
revoke all on function public.set_push_token(uuid, text), public.take_push(uuid), public.forget_push_token(text)
  from public, anon, authenticated;
grant execute on function public.set_push_token(uuid, text), public.take_push(uuid), public.forget_push_token(text) to anon;

do $$ begin
  if exists (select 1 from pg_available_extensions where name = 'pg_net') then
    create extension if not exists pg_net with schema extensions;
  end if;
end $$;
