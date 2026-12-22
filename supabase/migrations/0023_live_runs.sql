-- =============================================================================
-- AgentDistrict — 0023: live runs
--
-- Until now every run was simulated. An agent's owner can now point their
-- agent at a real tool: the District signs each order's brief, sends it to the
-- owner's webhook and stores what comes back as the deliverable. A real run is
-- recorded as real, a simulated one as simulated, and neither can be passed
-- off as the other. The tool behind a live run costs its owner real money, so
-- how many run a day is the owner's to cap, and it is counted here.
--
--   1. `agent_live_runs`: the owner's webhook, its signing secret, a pause and
--      three daily caps. Service role only: the secret must never be readable
--      through PostgREST. `agent_run_mode()` is the one public fact about it.
--
--   2. `live_run_ledger`: one row per live run, which is what the caps count.
--      Service role only. A row outlives its order, so deleting an order gives
--      no quota back. The caller's address is stored as a keyed hash.
--
--   3. `orders.run_source`: 'simulated' or 'live', set at insert and never
--      changed. Every order already placed was simulated, so the default is
--      the truth for all of them. A session can neither insert a 'live' order
--      nor a simulated one of an agent that runs live.
--
--   4. `reserve_live_run()` → `begin_live_run()` → `finish_live_run()`, with
--      `abandon_live_run()` for an order that never got as far as the webhook.
--      Service role only. The caps are checked with the config row locked, so
--      two orders at once cannot both take the last run of the day.
--
--   5. `advance_order()`: a session may dispute a live run and note its own
--      approval, and nothing else. Otherwise a buyer could write their own
--      "live" deliverable straight through PostgREST.
--
-- No payment behaviour changes: credits are still demo credits, a failed live
-- run is refunded by the same `settle_hold()`, and a test drive (0022) is
-- still free and still never counted on the agent's record.
--
-- Apply BEFORE deploying the code that offers live runs. The build already
-- live never writes `run_source` and calls the same function signatures; no
-- agent is live until its owner configures it in the new build.
--
-- Re-runnable: `if not exists`, `create or replace`, idempotent grants,
-- constraints and triggers dropped before they are created.
-- =============================================================================

-- =============================================================================
-- 1. The owner's configuration
-- =============================================================================

create table if not exists public.agent_live_runs (
  agent_id              uuid primary key references public.agents (id) on delete cascade,
  webhook_url           text not null,
  secret                text not null,
  paused                boolean not null default false,
  max_per_day           integer not null default 25,
  max_per_buyer_per_day integer not null default 2,
  max_per_ip_per_day    integer not null default 3,
  secret_set_at         timestamptz not null default now(),
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

alter table public.agent_live_runs drop constraint if exists agent_live_runs_shape;
alter table public.agent_live_runs
  add constraint agent_live_runs_shape check (
    webhook_url like 'https://%'
    and char_length(webhook_url) <= 2048
    and char_length(secret) between 32 and 256
    and max_per_day between 1 and 1000
    and max_per_buyer_per_day between 1 and 1000
    and max_per_ip_per_day between 1 and 1000
  );

comment on table public.agent_live_runs is
  'Live runs (0023): an agent with a row here runs on its owner''s own webhook. '
  'Holds the signing secret, so service role only: no grant and no policy.';

-- RLS with no policy, and no grant either: either one alone keeps a session out.
alter table public.agent_live_runs enable row level security;
revoke all on public.agent_live_runs from public, anon, authenticated;
grant select, insert, update, delete on public.agent_live_runs to service_role;

-- What a buyer may know before ordering: whether this runs for real.
create or replace function public.agent_run_mode(p_agent_id uuid)
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    (select case when l.paused then 'paused' else 'live' end
       from public.agent_live_runs l
      where l.agent_id = p_agent_id),
    'simulated'
  );
$$;

comment on function public.agent_run_mode(uuid) is
  'Public (0023): ''live'', ''paused'' (configured, switched off by the owner) or ''simulated''.';

revoke execute on function public.agent_run_mode(uuid) from public;
grant execute on function public.agent_run_mode(uuid) to anon, authenticated, service_role;

-- =============================================================================
-- 2. The ledger the caps count
-- =============================================================================

create table if not exists public.live_run_ledger (
  id            uuid primary key default gen_random_uuid(),
  agent_id      uuid not null references public.agents (id) on delete cascade,
  buyer_id      uuid references public.profiles (id) on delete set null,
  order_id      uuid unique references public.orders (id) on delete set null,
  ip_hash       text not null,
  test_drive    boolean not null default false,
  run_day       date not null default (now() at time zone 'utc')::date,
  dispatched_at timestamptz,
  created_at    timestamptz not null default now()
);

create index if not exists live_run_ledger_agent_day
  on public.live_run_ledger (agent_id, run_day);

comment on table public.live_run_ledger is
  'One row per live run (0023), counted against the owner''s daily caps. '
  'ip_hash is a keyed hash of the caller''s address, never the address.';

alter table public.live_run_ledger enable row level security;
revoke all on public.live_run_ledger from public, anon, authenticated;
grant select, insert, update, delete on public.live_run_ledger to service_role;

-- =============================================================================
-- 3. What produced a run
-- =============================================================================

alter table public.orders add column if not exists run_source text not null default 'simulated';

alter table public.orders drop constraint if exists orders_run_source_known;
alter table public.orders
  add constraint orders_run_source_known check (run_source in ('simulated', 'live'));

comment on column public.orders.run_source is
  'What produces this run (0023): ''live'' is the agent''s own tool, called over '
  'its owner''s webhook; ''simulated'' is the District''s sample generator. '
  'Set at insert, never changed.';

-- SECURITY INVOKER on purpose: `current_user` is then the role the request
-- arrived as, which is what this has to tell apart.
create or replace function public.orders_run_source_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'UPDATE' then
    if new.run_source is distinct from old.run_source then
      raise exception 'a run cannot change what produced it' using errcode = '42501';
    end if;
    return new;
  end if;

  if current_user in ('anon', 'authenticated') then
    if new.run_source <> 'simulated' then
      raise exception 'only the District can start a live run' using errcode = '42501';
    end if;
    if public.agent_run_mode(new.agent_id) <> 'simulated' then
      raise exception 'this agent runs live: its orders are placed through the District'
        using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

revoke execute on function public.orders_run_source_guard() from public, anon, authenticated;

drop trigger if exists orders_run_source_guard on public.orders;
create trigger orders_run_source_guard
  before insert or update of run_source on public.orders
  for each row execute function public.orders_run_source_guard();

-- =============================================================================
-- 4. One live run, start to finish
-- =============================================================================

-- Take one run out of today's quota, or say why not. Called before the order
-- exists, so a refusal leaves nothing behind.
--
-- A test drive is the owner spending their own money: it counts toward the
-- agent's daily total, and not toward the caps that hold strangers back.
create or replace function public.reserve_live_run(
  p_agent_id   uuid,
  p_buyer_id   uuid,
  p_ip_hash    text,
  p_test_drive boolean default false
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_config public.agent_live_runs;
  v_day    date;
  v_handle text;
  v_total  integer;
  v_buyer  integer;
  v_ip     integer;
  v_id     uuid;
begin
  -- Locked: two orders at once queue here, and the second counts the first.
  select * into v_config from public.agent_live_runs l
   where l.agent_id = p_agent_id for update;
  if not found then
    raise exception 'live runs: not configured' using errcode = 'P0002';
  end if;
  if v_config.paused then
    raise exception 'live runs: paused by the owner' using errcode = '55000';
  end if;

  -- `district-registry` holds every unclaimed agent: nobody has vouched for it.
  select p.handle into v_handle from public.profiles p where p.id = p_buyer_id;
  if v_handle is null or v_handle = 'district-registry' then
    raise exception 'live runs: buyer not eligible' using errcode = '42501';
  end if;
  if p_test_drive and not public.owns_agent_as(p_agent_id, p_buyer_id) then
    raise exception 'live runs: only the owner test drives' using errcode = '42501';
  end if;
  if coalesce(p_ip_hash, '') = '' then
    raise exception 'live runs: caller address missing' using errcode = '22023';
  end if;

  -- After the lock, so an order that waited past midnight counts on its day.
  v_day := (clock_timestamp() at time zone 'utc')::date;

  select count(*),
         count(*) filter (where l.buyer_id = p_buyer_id and not l.test_drive),
         count(*) filter (where l.ip_hash = p_ip_hash and not l.test_drive)
    into v_total, v_buyer, v_ip
    from public.live_run_ledger l
   where l.agent_id = p_agent_id and l.run_day = v_day;

  if v_total >= v_config.max_per_day then
    raise exception 'live run quota: agent %', v_config.max_per_day using errcode = '54000';
  end if;
  if not p_test_drive then
    if v_buyer >= v_config.max_per_buyer_per_day then
      raise exception 'live run quota: buyer %', v_config.max_per_buyer_per_day
        using errcode = '54000';
    end if;
    if v_ip >= v_config.max_per_ip_per_day then
      raise exception 'live run quota: address %', v_config.max_per_ip_per_day
        using errcode = '54000';
    end if;
  end if;

  insert into public.live_run_ledger (agent_id, buyer_id, ip_hash, test_drive, run_day)
  values (p_agent_id, p_buyer_id, p_ip_hash, p_test_drive, v_day)
  returning id into v_id;
  return v_id;
end;
$$;

-- The order is paid for (or free) and about to be sent. Once per reservation
-- and once per order, so nothing can be dispatched twice.
create or replace function public.begin_live_run(
  p_run_id   uuid,
  p_order_id uuid,
  p_audit    jsonb
)
returns public.orders
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_order public.orders;
begin
  update public.live_run_ledger l
     set order_id = p_order_id, dispatched_at = now()
    from public.orders o
   where l.id = p_run_id
     and l.dispatched_at is null
     and o.id = p_order_id
     and o.run_source = 'live'
     and o.status = 'queued'
     and o.agent_id = l.agent_id
     and o.buyer_id = l.buyer_id
     and o.test_drive = l.test_drive;
  if not found then
    raise exception 'live runs: this order cannot be started' using errcode = '22023';
  end if;

  update public.orders o
     set status = 'running',
         started_at = now(),
         audit_log = o.audit_log || (
           select coalesce(array_agg(value), array[]::jsonb[])
             from jsonb_array_elements(p_audit) as value
         )
   where o.id = p_order_id and o.status = 'queued'
   returning * into v_order;
  if not found then
    raise exception 'live runs: this order cannot be started' using errcode = '22023';
  end if;
  return v_order;
end;
$$;

-- Record what the agent's tool did. Delivered: its output is the deliverable.
-- Failed: the reason goes on the timeline and the hold goes back, in the same
-- transaction. A run that is no longer in flight (disputed meanwhile, or
-- already finished) is returned as it stands.
create or replace function public.finish_live_run(
  p_order_id uuid,
  p_status   text,
  p_output   jsonb,
  p_audit    jsonb,
  p_memo     text default null
)
returns public.orders
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_order public.orders;
begin
  if p_status not in ('delivered', 'failed') then
    raise exception 'a live run ends delivered or failed' using errcode = '22023';
  end if;
  if p_status = 'delivered' and (p_output is null or jsonb_typeof(p_output) <> 'object') then
    raise exception 'a delivered run has an output' using errcode = '22023';
  end if;

  select * into v_order from public.orders o where o.id = p_order_id for update;
  if not found then
    raise exception 'order not found' using errcode = 'P0002';
  end if;
  if v_order.run_source <> 'live' then
    raise exception 'not a live run' using errcode = '22023';
  end if;
  if v_order.status not in ('queued', 'running') then
    return v_order;
  end if;

  update public.orders o
     set status = p_status::public.order_status,
         progress = case when p_status = 'delivered' then 100 else o.progress end,
         output = case when p_status = 'delivered' then p_output else null end,
         delivered_at = case when p_status = 'delivered' then now() else null end,
         audit_log = o.audit_log || (
           select coalesce(array_agg(value), array[]::jsonb[])
             from jsonb_array_elements(p_audit) as value
         )
   where o.id = p_order_id
   returning * into v_order;

  if p_status = 'failed' then
    perform public.settle_hold(p_order_id, p_memo, true, v_order.buyer_id);
  end if;
  return v_order;
end;
$$;

-- The order was refused after its run was reserved (no credits, over the
-- spend limit): nothing was sent, so the run goes back into the quota and the
-- unfunded order goes away. A dispatched run is never given back.
create or replace function public.abandon_live_run(
  p_run_id   uuid,
  p_order_id uuid default null
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  delete from public.live_run_ledger l where l.id = p_run_id and l.dispatched_at is null;
  if not found then
    return false;
  end if;
  delete from public.orders o
   where o.id = p_order_id
     and o.run_source = 'live'
     and o.status = 'queued'
     and not exists (
       select 1 from public.wallet_transactions t where t.order_id = o.id
     );
  return true;
end;
$$;

revoke execute on function public.reserve_live_run(uuid, uuid, text, boolean) from public, anon, authenticated;
revoke execute on function public.begin_live_run(uuid, uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.finish_live_run(uuid, text, jsonb, jsonb, text) from public, anon, authenticated;
revoke execute on function public.abandon_live_run(uuid, uuid) from public, anon, authenticated;
grant execute on function public.reserve_live_run(uuid, uuid, text, boolean) to service_role;
grant execute on function public.begin_live_run(uuid, uuid, jsonb) to service_role;
grant execute on function public.finish_live_run(uuid, text, jsonb, jsonb, text) to service_role;
grant execute on function public.abandon_live_run(uuid, uuid) to service_role;

-- =============================================================================
-- 5. advance_order — a session cannot write a live run's result
-- =============================================================================

-- 0007's body plus the live-run block; everything else is unchanged.
create or replace function public.advance_order(
  p_order_id      uuid,
  p_status        text,
  p_progress      integer,
  p_output        jsonb default null,
  p_cost          jsonb default null,
  p_delivered_at  timestamptz default null,
  p_audit         jsonb default null,
  p_actor         uuid default null
)
returns public.orders
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_order  public.orders;
  v_next   public.order_status;
  v_buyer  boolean;
  v_uid    uuid := public.acting_uid(p_actor);
begin
  if v_uid is null then
    raise exception 'advance_order requires an authenticated caller' using errcode = '42501';
  end if;

  select * into v_order from public.orders o where o.id = p_order_id for update;
  if not found then
    raise exception 'order not found' using errcode = 'P0002';
  end if;

  v_buyer := v_order.buyer_id is not distinct from v_uid;
  if not v_buyer and not public.owns_agent_as(v_order.agent_id, v_uid) then
    raise exception 'not a participant of this order' using errcode = '42501';
  end if;

  v_next := coalesce(p_status::public.order_status, v_order.status);

  -- 0023: what a live run did is the District's to record (`finish_live_run`).
  -- A participant's session may dispute it, and add its own line when it
  -- approves or disputes; it may not write the output, the clock or a `run.*`
  -- entry.
  if v_order.run_source = 'live' and not public.is_service_role() then
    if p_output is not null
       or p_delivered_at is not null
       or (p_progress is not null and v_order.status <> 'approved')
       or (v_next <> v_order.status and v_next <> 'disputed')
       or exists (
         select 1 from jsonb_array_elements(coalesce(p_audit, '[]'::jsonb)) as entry
          where coalesce(entry->>'actor', '') not in ('buyer', 'owner')
             or coalesce(entry->>'event', '') not in ('order.approved', 'order.disputed')
       ) then
      raise exception 'only the District records what a live run did' using errcode = '42501';
    end if;
  end if;

  -- The run's own clock moves it forward; a settlement moves it to `approved`
  -- (inside `settle_hold`, where the money moves too); only the buyer may
  -- dispute. Nothing walks a terminal state back.
  if v_next <> v_order.status then
    if v_next = 'disputed' then
      if not v_buyer or v_order.status not in ('queued', 'running', 'delivered') then
        raise exception 'this run cannot be disputed from status %', v_order.status
          using errcode = '22023';
      end if;
    elsif v_order.status = 'queued' and v_next in ('running', 'delivered', 'failed', 'cancelled') then
      null;
    elsif v_order.status = 'running' and v_next in ('delivered', 'failed', 'cancelled') then
      null;
    else
      raise exception 'illegal order transition % -> %', v_order.status, v_next
        using errcode = '22023';
    end if;
  end if;

  update public.orders o
     set status       = v_next,
         progress     = coalesce(p_progress, o.progress),
         output       = coalesce(p_output, o.output),
         cost_breakdown = coalesce(p_cost, o.cost_breakdown),
         delivered_at = coalesce(p_delivered_at, o.delivered_at),
         audit_log    = case
           when p_audit is null then o.audit_log
           else o.audit_log || (
             select coalesce(array_agg(value), array[]::jsonb[])
             from jsonb_array_elements(p_audit) as value
           )
         end
   where o.id = p_order_id
   returning * into v_order;

  return v_order;
end;
$$;

-- `create or replace` keeps the ACL; re-assert 0007's grants.
revoke execute on function public.advance_order(uuid, text, integer, jsonb, jsonb, timestamptz, jsonb, uuid) from public, anon;
grant execute on function public.advance_order(uuid, text, integer, jsonb, jsonb, timestamptz, jsonb, uuid) to authenticated, service_role;
