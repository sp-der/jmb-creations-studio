-- Ephemeral typing state; never stores message drafts.
create table public.jmb_order_presence (
  order_id uuid not null references public.jmb_orders(id) on delete cascade,
  actor text not null check (actor in ('admin','customer')),
  session_id uuid not null,
  expires_at timestamptz not null,
  primary key (order_id, actor)
);
alter table public.jmb_order_presence enable row level security;
revoke all on public.jmb_order_presence from public, anon, authenticated;
grant select, insert, update, delete on public.jmb_order_presence to service_role;

create function public.jmb_order_presence_tick(p_order_id uuid, p_actor text, p_session uuid, p_typing boolean)
returns jsonb language plpgsql security invoker set search_path = pg_catalog, pg_temp as $$
declare
  v_now timestamptz := clock_timestamp();
  v_typing boolean;
  v_revision text;
begin
  if p_actor is null or p_actor not in ('admin','customer') or p_session is null then
    raise exception 'Invalid presence actor';
  end if;
  if not exists (select 1 from public.jmb_orders where id=p_order_id and deleted_at is null) then
    raise exception 'Order unavailable';
  end if;
  if p_typing is true then
    insert into public.jmb_order_presence(order_id,actor,session_id,expires_at)
      values(p_order_id,p_actor,p_session,v_now+interval '5 seconds')
      on conflict(order_id,actor) do update set session_id=excluded.session_id,expires_at=excluded.expires_at
      where jmb_order_presence.session_id is distinct from excluded.session_id
        or jmb_order_presence.expires_at < v_now+interval '4 seconds';
  elsif p_typing is false then
    delete from public.jmb_order_presence
      where order_id=p_order_id and actor=p_actor and session_id=p_session;
  end if;
  select exists(select 1 from public.jmb_order_presence
    where order_id=p_order_id and actor<>p_actor and expires_at>v_now) into v_typing;
  select concat(count(*),'|',max(created_at),'|',max(admin_seen_at),'|',max(customer_seen_at))
    into v_revision from public.jmb_order_messages where order_id=p_order_id;
  return jsonb_build_object('typing',v_typing,'revision',v_revision);
end;
$$;
revoke all on function public.jmb_order_presence_tick(uuid,text,uuid,boolean) from public, anon, authenticated;
grant execute on function public.jmb_order_presence_tick(uuid,text,uuid,boolean) to service_role;
