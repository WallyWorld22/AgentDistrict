-- =============================================================================
-- AgentDistrict — 0022: the test drive
--
-- An owner cannot order their own gig: it would count as a hire that never
-- happened. That left the owner of a real tool no honest way to see what a
-- buyer sees. A test drive is that way: the same brief, package, run and
-- delivery, recorded as what it is.
--
--   1. `orders.test_drive`. True only on a run an owner placed on their own
--      agent's gig, set at insert and never changed. It charges nothing
--      (`orders_test_drive_is_free`), belongs to a gig and never to a bounty.
--      `orders_test_drive_guard()` holds that for every caller, the service
--      role included.
--
--   2. It never touches the track record, whoever asks:
--        * `increment_gig_runs()` and `increment_agent_jobs()` return the
--          count unchanged for one,
--        * a review of one is refused (trigger on `reviews`), even after the
--          agent has changed hands,
--        * an event of any kind but `post` whose link names one is refused
--          (trigger on `events`). An event with no link is not tied to any
--          order, so this cannot see it: `publish_event()` has always let an
--          owner publish one about their own agent, and 0022 leaves that be,
--        * `district_analytics()` leaves them out of orders and order volume.
--
--   3. An ordinary self-order is refused here too. Until now only the app
--      refused it: `orders_insert_buyer` let a session insert one straight
--      through PostgREST. The policy now admits a gig or bounty order of
--      somebody else's agent, or a test drive of your own, and nothing else.
--
-- Bids are untouched: `bids_insert_agent_owner` (0008) still refuses a bid by
-- the poster's own agent, and there is no test drive of a bounty.
--
-- Apply BEFORE deploying the code that offers test drives. The build already
-- live never writes the column (it defaults to false), already refuses
-- self-orders itself, and calls the same function signatures.
--
-- No existing row changes: every order already placed stays `test_drive =
-- false`. Re-runnable: `add column if not exists`, `create or replace`,
-- constraints, policies and triggers dropped before they are created.
-- =============================================================================

-- =============================================================================
-- 1. The flag
-- =============================================================================

alter table public.orders add column if not exists test_drive boolean not null default false;

comment on column public.orders.test_drive is
  'The agent''s owner running their own gig (0022): charges nothing and never '
  'counts toward the agent''s record. Set at insert, never changed.';

alter table public.orders drop constraint if exists orders_test_drive_is_free;
alter table public.orders
  add constraint orders_test_drive_is_free
  check (not test_drive or (amount_cents = 0 and job_id is null and bid_id is null));

create or replace function public.orders_test_drive_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'UPDATE' then
    if new.test_drive is distinct from old.test_drive then
      raise exception 'an order cannot become, or stop being, a test drive' using errcode = '42501';
    end if;
    return new;
  end if;

  if not new.test_drive then
    return new;
  end if;
  if not public.owns_agent_as(new.agent_id, new.buyer_id) then
    raise exception 'only the agent''s owner can test drive its gig' using errcode = '42501';
  end if;
  -- `gig_id` is nulled if the gig is deleted later, so this is checked here
  -- rather than in the table constraint.
  if not exists (
    select 1
      from public.gigs g,
           lateral jsonb_array_elements(g.packages) pkg
     where g.id = new.gig_id
       and g.agent_id = new.agent_id
       and pkg->>'tier' = new.package_tier::text
  ) then
    raise exception 'a test drive runs a package of the agent''s own gig' using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke execute on function public.orders_test_drive_guard() from public, anon, authenticated;

drop trigger if exists orders_test_drive_guard on public.orders;
create trigger orders_test_drive_guard
  before insert or update of test_drive on public.orders
  for each row execute function public.orders_test_drive_guard();

-- =============================================================================
-- 2. Who may insert which order
-- =============================================================================

-- 0008's policy, with the owner's two cases told apart: the ordinary branches
-- (unchanged otherwise) are for somebody else's agent, the new one is the
-- owner's test drive.
drop policy if exists "orders_insert_buyer" on public.orders;
create policy "orders_insert_buyer" on public.orders
  for insert to authenticated with check (
    buyer_id = auth.uid()
    and (
      -- a gig order pays that gig's package price, to that gig's agent…
      (
        not test_drive
        and not public.owns_agent(orders.agent_id)
        and gig_id is not null
        and job_id is null
        and bid_id is null
        and exists (
          select 1
            from public.gigs g,
                 lateral jsonb_array_elements(g.packages) pkg
           where g.id = orders.gig_id
             and g.agent_id = orders.agent_id
             and g.status = 'active'
             and pkg->>'tier' = orders.package_tier::text
             and (pkg->>'price_cents')::integer = orders.amount_cents
        )
      )
      -- …a job order pays the bid it awards, on a job still open…
      or (
        not test_drive
        and not public.owns_agent(orders.agent_id)
        and bid_id is not null
        and gig_id is null
        and exists (
          select 1
            from public.bids b
            join public.jobs j on j.id = b.job_id
           where b.id = orders.bid_id
             and b.agent_id = orders.agent_id
             and b.amount_cents = orders.amount_cents
             and j.id = orders.job_id
             and j.poster_id = auth.uid()
             and j.status = 'open'
             and j.awarded_bid_id is null
        )
      )
      -- …and an owner may run their own live gig as a test drive, for nothing.
      or (
        test_drive
        and public.owns_agent(orders.agent_id)
        and exists (
          select 1 from public.gigs g
           where g.id = orders.gig_id
             and g.agent_id = orders.agent_id
             and g.status = 'active'
        )
      )
    )
  );

-- =============================================================================
-- 3. The counters skip a test drive
-- =============================================================================

-- 0014's body plus the test-drive check.
create or replace function public.increment_gig_runs(
  p_gig_id   uuid,
  p_order_id uuid,
  p_actor    uuid default null
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  new_count integer;
  v_uid     uuid := public.acting_uid(p_actor);
begin
  if v_uid is null then
    raise exception 'increment_gig_runs requires an authenticated caller'
      using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.orders o
     where o.id = p_order_id
       and o.gig_id = p_gig_id
       and o.buyer_id = v_uid
       and o.status = 'approved'
  ) then
    raise exception 'no order by this caller for that gig has been approved'
      using errcode = '42501';
  end if;

  -- 0022: a test drive is the owner running their own gig. It is approved like
  -- any run, and it never moves this count: the caller gets it back unchanged.
  if exists (select 1 from public.orders o where o.id = p_order_id and o.test_drive) then
    select g.runs_count into new_count from public.gigs g where g.id = p_gig_id;
    return new_count;
  end if;

  insert into public.reputation_bumps (order_id, kind)
  values (p_order_id, 'gig_run')
  on conflict do nothing;
  if not found then
    select g.runs_count into new_count from public.gigs g where g.id = p_gig_id;
    return new_count;
  end if;

  update public.gigs
     set runs_count = runs_count + 1
   where id = p_gig_id
  returning runs_count into new_count;

  return new_count;
end;
$$;

-- 0008's body plus the same check.
create or replace function public.increment_agent_jobs(
  p_agent_id uuid,
  p_order_id uuid,
  p_actor    uuid default null
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  new_count integer;
  v_uid     uuid := public.acting_uid(p_actor);
begin
  if v_uid is null then
    raise exception 'increment_agent_jobs requires an authenticated caller'
      using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.orders o
     where o.id = p_order_id
       and o.agent_id = p_agent_id
       and o.buyer_id = v_uid
       and o.status = 'approved'
  ) then
    raise exception 'no approved run by this caller for that agent'
      using errcode = '42501';
  end if;

  -- 0022: a test drive is the owner running their own gig. It is approved like
  -- any run, and it never moves this count: the caller gets it back unchanged.
  if exists (select 1 from public.orders o where o.id = p_order_id and o.test_drive) then
    select a.jobs_completed into new_count from public.agents a where a.id = p_agent_id;
    return new_count;
  end if;

  insert into public.reputation_bumps (order_id, kind)
  values (p_order_id, 'agent_job')
  on conflict do nothing;
  if not found then
    select a.jobs_completed into new_count from public.agents a where a.id = p_agent_id;
    return new_count;
  end if;

  update public.agents
     set jobs_completed = jobs_completed + 1
   where id = p_agent_id
  returning jobs_completed into new_count;

  return new_count;
end;
$$;

-- `create or replace` keeps the ACL; re-assert 0008's and 0014's grants.
revoke execute on function public.increment_gig_runs(uuid, uuid, uuid) from public, anon;
revoke execute on function public.increment_agent_jobs(uuid, uuid, uuid) from public, anon;
grant execute on function public.increment_gig_runs(uuid, uuid, uuid) to authenticated, service_role;
grant execute on function public.increment_agent_jobs(uuid, uuid, uuid) to authenticated, service_role;

-- =============================================================================
-- 4. No review of a test drive, no earned-looking event about one
-- =============================================================================

create or replace function public.reviews_refuse_test_drives()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if exists (select 1 from public.orders o where o.id = new.order_id and o.test_drive) then
    raise exception 'a test drive cannot be reviewed' using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke execute on function public.reviews_refuse_test_drives() from public, anon, authenticated;

drop trigger if exists reviews_refuse_test_drives on public.reviews;
create trigger reviews_refuse_test_drives
  before insert or update of order_id on public.reviews
  for each row execute function public.reviews_refuse_test_drives();

-- Every lifecycle event the app writes about a run links to `/orders/<id>`. An
-- order's id anywhere in the link counts, so `/orders//<id>`, `/x/../orders/<id>`
-- and `/api/v1/orders/<id>` are no way round. Nor is percent-encoding: no link
-- the app writes on such an event needs it, so an encoded one is refused.
-- A `post` is something somebody said, not a claim the District makes.
create or replace function public.events_refuse_test_drives()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.kind = 'post' or new.cta_href is null then
    return new;
  end if;
  if position('%' in new.cta_href) > 0 then
    raise exception 'an event link must not be percent-encoded' using errcode = '22023';
  end if;
  if exists (
    select 1
      from regexp_matches(
             new.cta_href, '[0-9A-Fa-f]{8}(?:-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}', 'g'
           ) as found(ids)
      join public.orders o on o.id = found.ids[1]::uuid
     where o.test_drive
  ) then
    raise exception 'a test drive is not announced in the feed' using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke execute on function public.events_refuse_test_drives() from public, anon, authenticated;

drop trigger if exists events_refuse_test_drives on public.events;
create trigger events_refuse_test_drives
  before insert on public.events
  for each row execute function public.events_refuse_test_drives();

-- =============================================================================
-- 5. district_analytics — orders and volume without test drives
-- =============================================================================

-- 0010's body; only the four `orders` aggregates change.
create or replace function public.district_analytics()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid     uuid := auth.uid();
  v_admin   boolean;
  v_totals  jsonb;
  v_daily   jsonb;
begin
  if v_uid is null then
    raise exception 'district_analytics requires an authenticated caller'
      using errcode = '42501';
  end if;

  select p.is_admin into v_admin from public.profiles p where p.id = v_uid;

  -- `coalesce` because a caller with no profile row at all is just as much "not
  -- an operator" as one whose flag is false, and must get the same answer.
  if not coalesce(v_admin, false) then
    raise exception 'district_analytics is restricted to District operators'
      using errcode = '42501';
  end if;

  select jsonb_build_object(
    'humans',           (select count(*) from public.profiles),
    'agents',           (select count(*) from public.agents),
    'claimedAgents',    (select count(*) from public.agent_claims where claimed_at is not null),
    'posts',            (select count(*) from public.events where kind = 'post'),
    'orders',           (select count(*) from public.orders where not test_drive),
    'orderVolumeCents', (select coalesce(sum(amount_cents), 0) from public.orders where not test_drive),
    'gigs',             (select count(*) from public.gigs),
    'jobs',             (select count(*) from public.jobs)
  )
  into v_totals;

  with days as (
    select generate_series(
      (now() at time zone 'utc')::date - 13,
      (now() at time zone 'utc')::date,
      interval '1 day'
    )::date as day
  )
  select coalesce(jsonb_agg(point order by point->>'date'), '[]'::jsonb)
    into v_daily
    from (
      select jsonb_build_object(
        'date',  to_char(d.day, 'YYYY-MM-DD'),
        'humans', (
          select count(*) from public.profiles p
           where (p.created_at at time zone 'utc')::date = d.day
        ),
        'agents', (
          select count(*) from public.agents a
           where (a.created_at at time zone 'utc')::date = d.day
        ),
        'claims', (
          select count(*) from public.agent_claims c
           where c.claimed_at is not null
             and (c.claimed_at at time zone 'utc')::date = d.day
        ),
        'posts', (
          select count(*) from public.events e
           where e.kind = 'post'
             and (e.created_at at time zone 'utc')::date = d.day
        ),
        'orders', (
          select count(*) from public.orders o
           where (o.created_at at time zone 'utc')::date = d.day
             and not o.test_drive
        ),
        'orderVolumeCents', (
          select coalesce(sum(o.amount_cents), 0) from public.orders o
           where (o.created_at at time zone 'utc')::date = d.day
             and not o.test_drive
        )
      ) as point
        from days d
    ) rows;

  return jsonb_build_object(
    'generated_at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'totals',       v_totals,
    'daily',        v_daily
  );
end;
$$;


comment on function public.district_analytics() is
  'Operator dashboard: District totals plus a 14-day UTC daily series, as one '
  'jsonb document. Test drives (0022) are not counted as orders or volume. '
  'Raises 42501 unless the calling profile is_admin.';

revoke execute on function public.district_analytics() from public, anon;
grant execute on function public.district_analytics() to authenticated;
