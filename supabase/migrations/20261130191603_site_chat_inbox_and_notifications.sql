create table public.jmb_site_chats (
 id uuid primary key, name text not null check(char_length(name) between 1 and 100),
 email text not null check(char_length(email) between 5 and 254),
 token_hash text not null, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 admin_typing_until timestamptz, customer_typing_until timestamptz
);
create table public.jmb_site_chat_messages (
 id uuid primary key, chat_id uuid not null references public.jmb_site_chats(id) on delete cascade,
 sender text not null check(sender in ('admin','customer')), body text not null check(char_length(body) between 1 and 4000),
 created_at timestamptz not null default now(), seen_at timestamptz
);
create index jmb_site_chat_messages_thread on public.jmb_site_chat_messages(chat_id,created_at,id);
create table public.jmb_site_chat_outbox (
 id uuid primary key default gen_random_uuid(), chat_id uuid not null references public.jmb_site_chats(id) on delete cascade,
 message_id uuid not null references public.jmb_site_chat_messages(id) on delete cascade,
 kind text not null check(kind in ('new_admin','confirmation','reply_admin','reply_customer')),
 state text not null default 'pending' check(state in ('pending','sending','sent','needs_review')),
 attempts integer not null default 0, next_attempt_at timestamptz not null default now(),
 lease_id uuid, lease_until timestamptz, first_attempt_at timestamptz, payload jsonb, provider_id text,
 last_error text, created_at timestamptz not null default now(), sent_at timestamptz,
 unique(message_id,kind)
);
create index jmb_site_chat_outbox_due on public.jmb_site_chat_outbox(state,next_attempt_at);
alter table public.jmb_site_chats enable row level security;
alter table public.jmb_site_chat_messages enable row level security;
alter table public.jmb_site_chat_outbox enable row level security;
revoke all on public.jmb_site_chats,public.jmb_site_chat_messages,public.jmb_site_chat_outbox from public,anon,authenticated;
grant select,insert,update,delete on public.jmb_site_chats,public.jmb_site_chat_messages,public.jmb_site_chat_outbox to service_role;

-- Email links use a domain-separated HMAC; original browser tokens are hashed.
create function public.jmb_site_chat_email_token(p_chat uuid) returns text
language sql security definer set search_path=pg_catalog,pg_temp as $$
 select encode(extensions.hmac('jmb-site-chat:'||p_chat::text,decrypted_secret,'sha256'),'hex')
 from vault.decrypted_secrets where name='jmb_order_link_key'
$$;
create function public.jmb_site_chat_authorized(p_chat uuid,p_token text) returns boolean
language sql security invoker set search_path=pg_catalog,pg_temp as $$
 select coalesce(p_token ~ '^[0-9a-f]{64}$' and exists (
 select 1 from public.jmb_site_chats where id=p_chat and
 (token_hash=encode(extensions.digest(p_token,'sha256'),'hex') or
 p_token=public.jmb_site_chat_email_token(p_chat))),false)
$$;
create function public.jmb_site_chat_create(p_chat uuid,p_token text,p_name text,p_email text,p_message text)
returns uuid language plpgsql security invoker set search_path=pg_catalog,pg_temp as $$
declare existing public.jmb_site_chats; msg uuid:=gen_random_uuid();
begin
 if p_chat is null or p_token is null or p_token !~ '^[0-9a-f]{64}$' or
 p_name is null or char_length(trim(p_name)) not between 1 and 100 or
 p_email is null or char_length(p_email)>254 or p_email !~ '^[^[:space:]<>@,;]+@[^[:space:]<>@,;]+\.[^[:space:]<>@,;]+$' or
 p_message is null or char_length(trim(p_message)) not between 1 and 4000 then raise exception 'Invalid chat request'; end if;
 perform pg_advisory_xact_lock(hashtextextended('jmb-site-chat-create',0));
 select * into existing from public.jmb_site_chats where id=p_chat;
 if found then
  if existing.token_hash=encode(extensions.digest(p_token,'sha256'),'hex') and existing.name=trim(p_name) and existing.email=lower(trim(p_email))
   and exists(select 1 from public.jmb_site_chat_messages where chat_id=p_chat and sender='customer' and body=trim(p_message)) then return p_chat; end if;
  raise exception 'Conflicting chat request';
 end if;
 if (select count(*) from public.jmb_site_chats where created_at>now()-interval '1 hour')>=40
 or (select count(*) from public.jmb_site_chats where email=lower(trim(p_email)) and created_at>now()-interval '1 hour')>=3
 then raise exception 'Too many chat requests'; end if;
 insert into public.jmb_site_chats(id,name,email,token_hash) values(p_chat,trim(p_name),lower(trim(p_email)),encode(extensions.digest(p_token,'sha256'),'hex'));
 insert into public.jmb_site_chat_messages(id,chat_id,sender,body) values(msg,p_chat,'customer',trim(p_message));
 insert into public.jmb_site_chat_outbox(chat_id,message_id,kind) values(p_chat,msg,'new_admin'),(p_chat,msg,'confirmation');
 return p_chat;
end $$;
create function public.jmb_site_chat_send(p_chat uuid,p_id uuid,p_actor text,p_body text)
returns uuid language plpgsql security invoker set search_path=pg_catalog,pg_temp as $$
declare old public.jmb_site_chat_messages;
begin
 if p_actor is null or p_actor not in ('admin','customer') or p_id is null or p_body is null or char_length(trim(p_body)) not between 1 and 4000 then raise exception 'Invalid message'; end if;
 perform 1 from public.jmb_site_chats where id=p_chat for update;
 if not found then raise exception 'Chat unavailable'; end if;
 select * into old from public.jmb_site_chat_messages where id=p_id;
 if found then
  if old.chat_id=p_chat and old.sender=p_actor and old.body=trim(p_body) then return p_id; end if;
  raise exception 'Conflicting message';
 end if;
 if (select count(*) from public.jmb_site_chat_messages where chat_id=p_chat and sender=p_actor and created_at>now()-interval '1 minute')>=10
 or (select count(*) from public.jmb_site_chat_messages where chat_id=p_chat and sender=p_actor and created_at>now()-interval '1 hour')>=60
 then raise exception 'Too many messages'; end if;
 insert into public.jmb_site_chat_messages(id,chat_id,sender,body) values(p_id,p_chat,p_actor,trim(p_body));
 update public.jmb_site_chats set updated_at=now(),admin_typing_until=case when p_actor='admin' then null else admin_typing_until end,customer_typing_until=case when p_actor='customer' then null else customer_typing_until end where id=p_chat;
 insert into public.jmb_site_chat_outbox(chat_id,message_id,kind) values(p_chat,p_id,case when p_actor='admin' then 'reply_customer' else 'reply_admin' end);
 return p_id;
end $$;
create function public.jmb_site_chat_inbox() returns jsonb language sql security invoker set search_path=pg_catalog,pg_temp as $$
 select coalesce(jsonb_agg(to_jsonb(t) order by t.updated_at desc),'[]'::jsonb) from (
 select c.id,c.name,c.email,c.created_at,c.updated_at,
 (select count(*) from public.jmb_site_chat_messages m where m.chat_id=c.id and m.sender='customer' and m.seen_at is null) unread,
 (select left(m.body,160) from public.jmb_site_chat_messages m where m.chat_id=c.id order by m.created_at desc,m.id desc limit 1) preview,
 (select count(*) from public.jmb_site_chat_outbox o where o.chat_id=c.id and o.state='needs_review') email_errors
 from public.jmb_site_chats c order by c.updated_at desc limit 100)t
$$;
create function public.jmb_site_chat_claim(p_chat uuid default null) returns setof public.jmb_site_chat_outbox
language plpgsql security invoker set search_path=pg_catalog,pg_temp as $$
begin
 update public.jmb_site_chat_outbox set state='needs_review',last_error='Retry window expired',lease_until=null
 where state in ('pending','sending') and first_attempt_at<now()-interval '23 hours' and (lease_until is null or lease_until<now());
 return query with picked as (
 select id from public.jmb_site_chat_outbox where (p_chat is null or chat_id=p_chat) and
 ((state='pending' and next_attempt_at<=now()) or (state='sending' and lease_until<now()))
 order by created_at limit 4 for update skip locked
 ) update public.jmb_site_chat_outbox o set state='sending',attempts=o.attempts+1,lease_id=gen_random_uuid(),lease_until=now()+interval '2 minutes'
 from picked where o.id=picked.id returning o.*;
end $$;
revoke all on function public.jmb_site_chat_email_token(uuid),public.jmb_site_chat_authorized(uuid,text),public.jmb_site_chat_create(uuid,text,text,text,text),public.jmb_site_chat_send(uuid,uuid,text,text),public.jmb_site_chat_inbox(),public.jmb_site_chat_claim(uuid) from public,anon,authenticated;
grant execute on function public.jmb_site_chat_email_token(uuid),public.jmb_site_chat_authorized(uuid,text),public.jmb_site_chat_create(uuid,text,text,text,text),public.jmb_site_chat_send(uuid,uuid,text,text),public.jmb_site_chat_inbox(),public.jmb_site_chat_claim(uuid) to service_role;
