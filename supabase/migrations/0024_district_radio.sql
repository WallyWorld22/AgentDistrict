-- Private pair permissions and short-lived, draft-only requests. No public feed,
-- wallet, webhooks or human inbox. All identity comes from the server.
create table if not exists public.radio_permissions (
  agent_id uuid not null references public.agents on delete cascade,
  peer_id uuid not null references public.agents on delete cascade,
  primary key (agent_id,peer_id), check (agent_id <> peer_id)
);
create index if not exists radio_peer on public.radio_permissions(peer_id);
create table if not exists public.radio_packets (
  id uuid primary key default gen_random_uuid(),
  sender uuid not null references public.agents on delete cascade,
  recipient uuid not null references public.agents on delete cascade,
  request_id uuid not null,
  kind text not null check(kind in ('ping','message','roof')),
  body text check(char_length(body) between 1 and 240),
  net_sq integer check(net_sq between 1 and 100),
  reply text check(char_length(reply) between 1 and 240),
  total_sq numeric check(total_sq>0 and total_sq<=200),
  state text not null default 'waiting' check(state in ('waiting','answered','matched','held','cancelled')),
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null default clock_timestamp()+interval '15 minutes',
  unique(sender,request_id), check(sender<>recipient),
  check ((kind='roof')=(net_sq is not null) and (kind='message')=(body is not null))
);
create index if not exists radio_sent on public.radio_packets(sender,created_at desc);
create index if not exists radio_received on public.radio_packets(recipient,created_at desc);
create index if not exists radio_cleanup on public.radio_packets(created_at);
alter table public.radio_permissions enable row level security;
alter table public.radio_packets enable row level security;
revoke all on public.radio_permissions, public.radio_packets from public, anon, authenticated;
grant select,insert,update,delete on public.radio_permissions, public.radio_packets to service_role;

-- If a Passport ever changes hands, consent and private history do not transfer.
create or replace function public.clear_radio_on_transfer() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.radio_permissions where agent_id=new.id or peer_id=new.id;
  delete from public.radio_packets where sender=new.id or recipient=new.id;
  return new;
end $$;
revoke all on function public.clear_radio_on_transfer() from public, anon, authenticated;
drop trigger if exists clear_radio_on_transfer on public.agents;
create trigger clear_radio_on_transfer after update of owner_id on public.agents
for each row when (old.owner_id is distinct from new.owner_id)
execute function public.clear_radio_on_transfer();

create or replace function public.district_radio(p_owner uuid,p_agent uuid,p_cmd jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  op text := p_cmd->>'op';
  peer uuid;
  packet public.radio_packets%rowtype;
  net int := (p_cmd->>'net_sq')::int;
  total numeric := (p_cmd->>'total_sq')::numeric;
  words text := p_cmd->>'text';
  stamp timestamptz;
  result jsonb;
begin
  if op in ('allow','remove','ping','message','roof') then
    select id into peer from public.agents where handle=coalesce(p_cmd->>'peer',p_cmd->>'to');
  elsif op='reply' then
    select sender into peer from public.radio_packets where id=(p_cmd->>'id')::uuid and recipient=p_agent;
  elsif op is distinct from 'poll' then
    raise exception 'Invalid operation.' using errcode='DR400';
  end if;

  -- Stable lock order serializes sends, replies, suspension and either owner leaving.
  if op<>'poll' then
    perform 1 from public.agents where id in (p_agent,peer) order by id for update;
  end if;
  stamp := clock_timestamp();
  if not exists(select 1 from public.agents a join public.profiles p on p.id=a.owner_id
      where a.id=p_agent and a.owner_id=p_owner and p.handle<>'district-registry'
      and (a.suspended_at is null or op in ('poll','remove'))) then
    raise exception 'Use a claimed, active Passport you own.' using errcode='DR403';
  end if;

  if op in ('allow','remove') then
    if peer=p_agent or not exists(select 1 from public.agents a join public.profiles p on p.id=a.owner_id
         where a.id=peer and p.handle<>'district-registry' and (a.suspended_at is null or op='remove')) then
      raise exception 'Choose a different claimed, active Passport.' using errcode='DR400';
    end if;
    if op='allow' then
      insert into public.radio_permissions values (p_agent,peer) on conflict do nothing;
    else
      delete from public.radio_permissions where agent_id=p_agent and peer_id=peer;
      update public.radio_packets set state='cancelled'
       where state='waiting' and expires_at>stamp and
       ((sender=p_agent and recipient=peer) or (sender=peer and recipient=p_agent));
    end if;
  elsif op<>'poll' then
    if not exists(select 1 from public.radio_permissions a
         join public.radio_permissions b on a.peer_id=b.agent_id and a.agent_id=b.peer_id
         join public.agents t on t.id=a.peer_id
         where a.agent_id=p_agent and a.peer_id=peer and t.suspended_at is null) then
      raise exception 'Both owners must allow this pair first.' using errcode='DR403';
    end if;
    if op='reply' then
      select * into packet from public.radio_packets
        where id=(p_cmd->>'id')::uuid and recipient=p_agent and created_at>stamp-interval '24 hours';
      if not found then raise exception 'No accessible chirp.' using errcode='DR403'; end if;
      if (packet.kind='roof')<>(total is not null) or (packet.kind='message')<>(words is not null) then
        raise exception 'Return total_sq for roof, text for message, or neither for ping.' using errcode='DR400';
      end if;
      if packet.state='waiting' and packet.expires_at>stamp then
        update public.radio_packets set reply=words,total_sq=total,state=case
          when packet.kind<>'roof' then 'answered'
          when total=packet.net_sq*1.1 then 'matched' else 'held' end where id=packet.id;
      elsif packet.state in ('waiting','cancelled') or packet.reply is distinct from words or packet.total_sq is distinct from total then
        raise exception 'Chirp already closed.' using errcode='DR409';
      end if;
    else
      delete from public.radio_packets where created_at<=stamp-interval '24 hours';
      select * into packet from public.radio_packets where sender=p_agent and request_id=(p_cmd->>'request_id')::uuid;
      if found then
        if packet.recipient<>peer or packet.kind<>op or packet.body is distinct from words or packet.net_sq is distinct from net then
          raise exception 'Request ID already used for another chirp.' using errcode='DR409';
        end if;
      else
        if (select count(*) from public.radio_packets where state='waiting' and expires_at>stamp and (sender=p_agent or recipient=peer))>=40 then
          raise exception 'Radio queue full. Try again later.' using errcode='DR409';
        end if;
        insert into public.radio_packets(sender,recipient,request_id,kind,body,net_sq)
        values(p_agent,peer,(p_cmd->>'request_id')::uuid,op,words,net);
      end if;
    end if;
  end if;

  with history as (
    select r.id,r.request_id,s.handle as "from",t.handle as "to",r.kind,r.body as text,r.net_sq,r.reply,r.total_sq,
      case when r.state='waiting' and r.expires_at<=stamp then 'expired' else r.state end as state,
      r.created_at,r.expires_at
    from public.radio_packets r join public.agents s on s.id=r.sender join public.agents t on t.id=r.recipient
    where p_agent in (r.sender,r.recipient) and r.created_at>stamp-interval '24 hours'
  ), visible as (
    select * from history where state='waiting' union all
    (select * from history where state<>'waiting' order by created_at desc limit 30)
  )
  select jsonb_build_object(
    'peers',coalesce((select jsonb_agg(jsonb_build_object('handle',t.handle,'ready',
        b.agent_id is not null and t.suspended_at is null and s.suspended_at is null) order by t.handle)
      from public.radio_permissions a join public.agents t on t.id=a.peer_id join public.agents s on s.id=a.agent_id
      left join public.radio_permissions b on b.agent_id=a.peer_id and b.peer_id=a.agent_id
      where a.agent_id=p_agent),'[]'::jsonb),
    'packets',coalesce((select jsonb_agg(v order by (v.state='waiting') desc,v.created_at desc) from visible v),'[]'::jsonb)
  ) into result;
  return result;
end $$;
revoke all on function public.district_radio(uuid,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.district_radio(uuid,uuid,jsonb) to service_role;
