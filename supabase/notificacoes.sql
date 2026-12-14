-- Execute após migration.sql e upgrade-financeiro.sql.
create table if not exists public.mobile_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  endpoint text not null unique check (endpoint ~ '^https://[a-z0-9-]+([.][a-z0-9-]+)*[.]push[.]apple[.]com/'),
  keys jsonb not null check (
    pg_catalog.jsonb_typeof(keys) = 'object'
    and keys->>'p256dh' is not null and keys->>'auth' is not null
    and (keys->>'p256dh') ~ '^[A-Za-z0-9_-]{80,100}$'
    and (keys->>'auth') ~ '^[A-Za-z0-9_-]{20,30}$'
  ),
  created_at timestamptz not null default now()
);
alter table public.mobile_push_subscriptions enable row level security;
revoke all on public.mobile_push_subscriptions from public, anon, authenticated;
grant select, insert, update, delete on public.mobile_push_subscriptions to authenticated;
drop policy if exists "Mobile users manage own push subscriptions" on public.mobile_push_subscriptions;
create policy "Mobile users manage own push subscriptions" on public.mobile_push_subscriptions
  for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

create or replace function public.limit_mobile_push_subscriptions()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(new.user_id::text, 0));
  if not exists (select 1 from public.mobile_push_subscriptions where user_id = new.user_id and endpoint = new.endpoint)
    and (select pg_catalog.count(*) from public.mobile_push_subscriptions where user_id = new.user_id) >= 10 then
    raise exception 'Limite de aparelhos para notificações atingido' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function public.limit_mobile_push_subscriptions() from public, anon, authenticated;
drop trigger if exists limit_mobile_push_subscriptions on public.mobile_push_subscriptions;
create trigger limit_mobile_push_subscriptions before insert or update on public.mobile_push_subscriptions
  for each row execute function public.limit_mobile_push_subscriptions();

create table if not exists public.mobile_push_jobs (
  id uuid primary key default gen_random_uuid(),
  subscription_id uuid not null references public.mobile_push_subscriptions(id) on delete cascade,
  event_key text not null,
  title text not null,
  body text not null,
  created_at timestamptz not null default now(),
  leased_until timestamptz,
  delivered_at timestamptz,
  unique (subscription_id, event_key)
);
alter table public.mobile_push_jobs enable row level security;
revoke all on public.mobile_push_jobs from public, anon, authenticated;

create or replace function public.claim_mobile_push_jobs()
returns table (job_id uuid, endpoint text, keys jsonb, title text, body text)
language plpgsql security definer set search_path = '' as $$
declare
  v_now timestamp := pg_catalog.timezone('America/Sao_Paulo', pg_catalog.now());
  v_today date := v_now::date;
  v_month text := pg_catalog.to_char(v_now, 'YYYY-MM');
begin
  delete from public.mobile_push_jobs where delivered_at < pg_catalog.now() - interval '90 days';
  delete from public.mobile_push_jobs where delivered_at is null and created_at < pg_catalog.now() - interval '7 days';

  if v_now::time >= time '20:00' then
    insert into public.mobile_push_jobs (subscription_id, event_key, title, body)
    select s.id, 'daily:' || v_today::text, 'Hora de cuidar do seu dinheiro', 'Lembre-se de registrar suas movimentações no Meu Bolso.'
    from public.mobile_push_subscriptions s
    on conflict (subscription_id, event_key) do nothing;
  end if;

  insert into public.mobile_push_jobs (subscription_id, event_key, title, body)
  select s.id, 'limit:' || v_month || ':' || pg_catalog.md5(b.key),
    'Atenção ao seu limite', 'Um dos seus limites mensais foi ultrapassado. Abra o Meu Bolso para conferir.'
  from public.mobile_push_subscriptions s
  join public.mobile_settings p on p.user_id = s.user_id
  cross join lateral pg_catalog.jsonb_each(
    case when pg_catalog.jsonb_typeof(p.data->'budgets'->v_month) = 'object'
      then p.data->'budgets'->v_month else '{}'::jsonb end
  ) b
  where case when pg_catalog.jsonb_typeof(b.value) = 'number' then (b.value #>> '{}')::numeric > 0 else false end
    and (select coalesce(pg_catalog.sum(e.amount), 0) from public.mobile_expenses e
      where e.user_id = s.user_id and e.kind = 'expense' and not e.deleted
        and e.occurred_on >= pg_catalog.date_trunc('month', v_now)::date
        and e.occurred_on < (pg_catalog.date_trunc('month', v_now) + interval '1 month')::date
        and (b.key = 'total' or e.category = b.key))
      > case when pg_catalog.jsonb_typeof(b.value) = 'number' then (b.value #>> '{}')::numeric else 0 end
  on conflict (subscription_id, event_key) do nothing;

  return query
  with selected as (
    select j.id from public.mobile_push_jobs j
    where j.delivered_at is null and (j.leased_until is null or j.leased_until < pg_catalog.now())
    order by j.created_at limit 50 for update skip locked
  ), claimed as (
    update public.mobile_push_jobs j set leased_until = pg_catalog.now() + interval '5 minutes'
    from selected where j.id = selected.id
    returning j.id, j.subscription_id, j.title, j.body
  )
  select c.id, s.endpoint, s.keys, c.title, c.body
  from claimed c join public.mobile_push_subscriptions s on s.id = c.subscription_id;
end;
$$;

create or replace function public.finish_mobile_push_job(p_id uuid, p_result text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_result = 'sent' then
    update public.mobile_push_jobs set delivered_at = pg_catalog.now(), leased_until = null where id = p_id;
  elsif p_result = 'gone' then
    delete from public.mobile_push_subscriptions where id = (select subscription_id from public.mobile_push_jobs where id = p_id);
  elsif p_result = 'retry' then
    update public.mobile_push_jobs set leased_until = pg_catalog.now() + interval '15 minutes' where id = p_id;
  else raise exception 'Resultado inválido' using errcode = '22023';
  end if;
end;
$$;

revoke all on function public.claim_mobile_push_jobs() from public, anon, authenticated;
revoke all on function public.finish_mobile_push_job(uuid, text) from public, anon, authenticated;
grant execute on function public.claim_mobile_push_jobs() to service_role;
grant execute on function public.finish_mobile_push_job(uuid, text) to service_role;
