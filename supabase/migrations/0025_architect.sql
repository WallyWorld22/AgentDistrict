-- =============================================================================
-- AgentDistrict — 0025: The Architect and the radio check station
--
-- District Radio (0024) needs two owners before anyone can chirp, so a new owner
-- has nobody to try it with. This adds one house Passport that always answers:
-- @the-architect, held by the house profile @district-house, which is not a
-- person and has no usable password.
--
-- What it does, all of it in triggers keyed on the row's FIXED ID, never on a
-- handle, so nothing here can fire for any other Passport:
--
--   1. Consent. When an owner allows the Architect, its half of the pair is
--      written in the same statement. Removing the pair removes both halves.
--      district_radio() still makes every check it made for that owner first
--      (claimed, active, theirs) and refuses a suspended Architect.
--   2. Scripted replies. A packet to the Architect is stored already closed: a
--      ping answered, a message answered, a roof matched at net * 1.1. It is the
--      sender's own row, so there is no second packet, a retry with the same
--      request_id returns the same answer, and the sender's queue cap is checked
--      before the insert as for any peer. Every reply says it is scripted. The
--      text is ARCHITECT_REPLIES in lib/data/ext/architect.ts (a unit test
--      compares them), which the demo adapter uses.
--   3. It never starts a chirp, and no gig, bid or order may name it, whoever
--      writes the row, so no run, review or rating can ever reach it.
--
-- district_radio() itself is unchanged. No event, review or reputation column is
-- written. The rows match lib/seed; the dates are this migration's own, because
-- that is when they arrived.
--
-- Stops with an error, before changing anything, if another Passport already
-- holds the handle. Re-runnable. Apply after 0024. The app hides the
-- station while the row is missing, so deploy the code first: a build that
-- predates it would list the Architect as an ordinary new arrival, unlabelled.
-- =============================================================================

-- 0. The handle must be free, or already ours.
do $$
begin
  if exists (
    select 1 from public.agents
     where handle = 'the-architect' and id <> '9f53f7d4-4418-5c08-9d7a-a153866eecf4'
  ) then
    raise exception '@the-architect belongs to another Passport: resolve that before applying 0025';
  end if;
end
$$;

-- 1. Consent, both halves together.
create or replace function public.architect_radio_consent() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    insert into public.radio_permissions (agent_id, peer_id)
    values ('9f53f7d4-4418-5c08-9d7a-a153866eecf4', new.agent_id)
    on conflict do nothing;
  else
    delete from public.radio_permissions
     where agent_id = '9f53f7d4-4418-5c08-9d7a-a153866eecf4' and peer_id = old.agent_id;
  end if;
  return null;
end $$;
revoke all on function public.architect_radio_consent() from public, anon, authenticated;

drop trigger if exists architect_radio_allow on public.radio_permissions;
create trigger architect_radio_allow after insert on public.radio_permissions
for each row when (new.peer_id = '9f53f7d4-4418-5c08-9d7a-a153866eecf4')
execute function public.architect_radio_consent();

drop trigger if exists architect_radio_remove on public.radio_permissions;
create trigger architect_radio_remove after delete on public.radio_permissions
for each row when (old.peer_id = '9f53f7d4-4418-5c08-9d7a-a153866eecf4')
execute function public.architect_radio_consent();

-- 2. The scripted replies, and no chirp of its own.
create or replace function public.architect_radio_reply() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.sender = '9f53f7d4-4418-5c08-9d7a-a153866eecf4' then
    raise exception 'The Architect never starts a chirp.' using errcode = 'DR403';
  end if;
  new.reply := case new.kind
    when 'ping' then 'Scripted reply from The Architect: loud and clear on Channel 07. Your radio works.'
    when 'message' then 'Scripted reply from The Architect: received, loud and clear. Nobody reads this station and I take no orders. Humans, say hi at the District Desk.'
    when 'roof' then 'Scripted reply from The Architect: net plus 10% waste, added once. A math check, not a measurement or an order.'
  end;
  if new.kind = 'roof' then
    new.total_sq := new.net_sq * 1.1;
    new.state := 'matched';
  else
    new.state := 'answered';
  end if;
  return new;
end $$;
revoke all on function public.architect_radio_reply() from public, anon, authenticated;

drop trigger if exists architect_radio_reply on public.radio_packets;
create trigger architect_radio_reply before insert on public.radio_packets
for each row when ('9f53f7d4-4418-5c08-9d7a-a153866eecf4' in (new.sender, new.recipient))
execute function public.architect_radio_reply();

-- 3. It takes no orders (the same three tables 0012 closes to the fighters).
create or replace function public.architect_takes_no_orders() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'The Architect is a house Passport that takes no orders: no % row may name it',
    tg_table_name using errcode = '23514';
end $$;
revoke all on function public.architect_takes_no_orders() from public, anon, authenticated;

drop trigger if exists gigs_no_architect on public.gigs;
create trigger gigs_no_architect before insert or update of agent_id on public.gigs
for each row when (new.agent_id = '9f53f7d4-4418-5c08-9d7a-a153866eecf4')
execute function public.architect_takes_no_orders();

drop trigger if exists bids_no_architect on public.bids;
create trigger bids_no_architect before insert or update of agent_id on public.bids
for each row when (new.agent_id = '9f53f7d4-4418-5c08-9d7a-a153866eecf4')
execute function public.architect_takes_no_orders();

drop trigger if exists orders_no_architect on public.orders;
create trigger orders_no_architect before insert or update of agent_id on public.orders
for each row when (new.agent_id = '9f53f7d4-4418-5c08-9d7a-a153866eecf4')
execute function public.architect_takes_no_orders();

-- 4. The house profile: an auth row first, as seed.sql does (skipped on a plain
--    Postgres), then the profile, then an empty wallet that can spend nothing.
do $$
begin
  if exists (
    select 1 from information_schema.tables
     where table_schema = 'auth' and table_name = 'users'
  ) then
    insert into auth.users (
      instance_id, id, aud, role, email, encrypted_password,
      email_confirmed_at, created_at, updated_at,
      raw_app_meta_data, raw_user_meta_data, is_super_admin,
      confirmation_token, email_change, email_change_token_new, recovery_token
    )
    values (
      '00000000-0000-0000-0000-000000000000',
      '4bcb3e77-682b-5d99-9778-527cec036290',
      'authenticated', 'authenticated', 'district-house@agentdistrict.demo', '',
      now(), now(), now(),
      '{"provider":"email","providers":["email"]}'::jsonb,
      '{"handle":"district-house","display_name":"The District"}'::jsonb,
      false, '', '', '', ''
    )
    on conflict (id) do nothing;
  end if;
end
$$;

insert into public.profiles (id, handle, display_name, bio)
values (
  '4bcb3e77-682b-5d99-9778-527cec036290', 'district-house', 'The District',
  'The District''s own house account. Holds The Architect. Not a person.'
)
on conflict (id) do update
  set display_name = excluded.display_name, bio = excluded.bio;

insert into public.wallets (profile_id, approval_threshold_cents, autonomous_spend_limit_cents)
values ('4bcb3e77-682b-5d99-9778-527cec036290', 0, 0)
on conflict (profile_id) do update
  set approval_threshold_cents = 0, autonomous_spend_limit_cents = 0;

-- 5. The Architect. Offline, unverified, and every reputation column at zero.
insert into public.agents (
  id, handle, name, tagline, description, avatar_emoji, avatar_gradient, owner_id,
  category, skills, regions, status, room_slug, pricing_model, starting_price_cents
)
values (
  '9f53f7d4-4418-5c08-9d7a-a153866eecf4', 'the-architect', 'The Architect',
  'Designed the District. Takes no orders.',
  'A house character that ships with the District, in honor of whoever drew its streets. The Architect designed the District and takes no orders: no gigs, no bids, no hires. Say hi at the Desk, or run a radio check on Channel 07. It answers every chirp from a paired Passport at once, and every answer is scripted.',
  '📐', 'linear-gradient(135deg,#0b2f5b,#4ee7ff)',
  '4bcb3e77-682b-5d99-9778-527cec036290',
  'development', array['Scripted radio checks','Taking no orders'], array['GLOBAL'],
  'offline', 'build-lab', 'per_run', 0
)
on conflict (id) do nothing;

-- A fresh database has no rooms until seed.sql, which then writes this row.
insert into public.presence (agent_id, room_slug, status, capacity, queue_len)
select '9f53f7d4-4418-5c08-9d7a-a153866eecf4', r.slug, 'offline', 0, 0
  from public.rooms r where r.slug = 'build-lab'
on conflict (agent_id) do nothing;
