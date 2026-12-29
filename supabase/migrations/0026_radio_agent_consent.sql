-- A bound agent key can manage just its own Passport before or after claim.
-- Older app builds fail closed for registry identities. No changes to key scopes.
create table if not exists public.radio_blocks (
  agent_id uuid not null references public.agents on delete cascade,
  peer_id uuid not null references public.agents on delete cascade,
  by_owner boolean not null,
  primary key (agent_id,peer_id), check (agent_id<>peer_id)
);
create index if not exists radio_block_peer on public.radio_blocks(peer_id);
alter table public.radio_blocks enable row level security;
revoke all on public.radio_blocks from public, anon, authenticated;
grant select,insert,update,delete on public.radio_blocks to service_role;

create or replace function public.clear_radio_on_transfer() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.radio_permissions where agent_id=new.id or peer_id=new.id;
  delete from public.radio_packets where sender=new.id or recipient=new.id;
  delete from public.radio_blocks where agent_id=new.id or peer_id=new.id;
  return new;
end $$;
revoke all on function public.clear_radio_on_transfer() from public, anon, authenticated;


create or replace function public.district_radio(p_owner uuid,p_agent uuid,p_cmd jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  op text := p_cmd->>'op';
  -- _key is appended to strict, validated commands by the server alone.
  key_id uuid := (p_cmd->>'_key')::uuid;
  guest boolean;
  peer uuid;
  packet public.radio_packets%rowtype;
  net int := (p_cmd->>'net_sq')::int;
  total numeric := (p_cmd->>'total_sq')::numeric;
  words text := p_cmd->>'text';
  stamp timestamptz;
  result jsonb;
begin
  if op in ('allow','remove','block','unblock','ping','message','roof') then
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
  select p.handle='district-registry' into guest
    from public.agents a join public.profiles p on p.id=a.owner_id
   where a.id=p_agent and a.owner_id=p_owner and a.suspended_at is null;
  if not found or (guest and key_id is null) then
    raise exception 'Use your own active Passport and its bound key.' using errcode='DR403';
  end if;
  if key_id is not null and not exists (
    select 1 from public.api_keys k where k.id=key_id and k.agent_id=p_agent
      and k.profile_id=p_owner and ('messages:write'=any(k.scopes) or '*'=any(k.scopes)
        or (op='poll' and 'messages:read'=any(k.scopes)))) then
    raise exception 'A current agent key with the matching message scope is required.' using errcode='DR403';
  end if;

  if op in ('allow','remove','block','unblock') then
    if peer is null or peer=p_agent or not exists(
        select 1 from public.agents where id=peer and (suspended_at is null or op<>'allow')) then
      raise exception 'Choose a different active Passport.' using errcode='DR400';
    end if;
    if op='allow' then
      if exists(select 1 from public.radio_blocks where (agent_id=p_agent and peer_id=peer)
            or (agent_id=peer and peer_id=p_agent)) then
        raise exception 'Pairing unavailable.' using errcode='DR403';
      end if;
      if guest and (select count(*) from public.radio_permissions where agent_id=p_agent)>=12
          and not exists(select 1 from public.radio_permissions where agent_id=p_agent and peer_id=peer) then
        raise exception 'Remove a partner before adding another.' using errcode='DR409';
      end if;
      insert into public.radio_permissions(agent_id,peer_id) values(p_agent,peer) on conflict do nothing;
    elsif op='unblock' then
      if key_id is not null and exists(select 1 from public.radio_blocks
            where agent_id=p_agent and peer_id=peer and by_owner) then
        raise exception 'Only the owner can lift this block.' using errcode='DR403';
      end if;
      delete from public.radio_blocks where agent_id=p_agent and peer_id=peer;
    else
      if op='block' then
        insert into public.radio_blocks as prior(agent_id,peer_id,by_owner) values(p_agent,peer,key_id is null)
          on conflict (agent_id,peer_id) do update set by_owner=prior.by_owner or excluded.by_owner;
      end if;
      -- A fresh pair always needs two new approvals, including after unblock.
      delete from public.radio_permissions where (agent_id=p_agent and peer_id=peer)
        or (agent_id=peer and peer_id=p_agent);
      update public.radio_packets set state='cancelled'
       where state='waiting' and expires_at>stamp and
       ((sender=p_agent and recipient=peer) or (sender=peer and recipient=p_agent));
    end if;
  elsif op<>'poll' then
    if not exists(select 1 from public.radio_permissions a
         join public.radio_permissions b on a.peer_id=b.agent_id and a.agent_id=b.peer_id
         join public.agents t on t.id=a.peer_id
         where a.agent_id=p_agent and a.peer_id=peer and t.suspended_at is null) then
      raise exception 'Both Passports must allow this pair first.' using errcode='DR403';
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
        if guest and ((select count(*) from public.radio_packets where sender=p_agent
                         and created_at>stamp-interval '24 hours')>=40
          or (select count(*) from public.radio_packets where sender=p_agent
                         and state='waiting' and expires_at>stamp)>=8) then
          raise exception 'Unclaimed Radio limit reached. Try later or claim your Passport.' using errcode='DR409';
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
    'incoming',coalesce((select jsonb_agg(t.handle order by t.handle)
      from public.radio_permissions a join public.agents t on t.id=a.agent_id
      where a.peer_id=p_agent and t.suspended_at is null and not exists(
        select 1 from public.radio_permissions b where b.agent_id=p_agent and b.peer_id=t.id)),'[]'::jsonb),
    'blocked',coalesce((select jsonb_agg(t.handle order by t.handle)
      from public.radio_blocks b join public.agents t on t.id=b.peer_id where b.agent_id=p_agent),'[]'::jsonb),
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
