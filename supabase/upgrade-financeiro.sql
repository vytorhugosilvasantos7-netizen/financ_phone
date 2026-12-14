-- Execute após migration.sql. Alterações existentes são preservadas.
alter table public.mobile_expenses
  add column if not exists kind text not null default 'expense',
  add column if not exists updated_at timestamptz not null default now(),
  add column if not exists deleted boolean not null default false;

alter table public.mobile_expenses drop constraint if exists mobile_expenses_category_check;
alter table public.mobile_expenses add constraint mobile_expenses_category_check
  check (char_length(btrim(category)) between 1 and 80);
alter table public.mobile_expenses drop constraint if exists mobile_expenses_kind_check;
alter table public.mobile_expenses add constraint mobile_expenses_kind_check
  check (kind in ('expense', 'income'));

create table if not exists public.mobile_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  data jsonb not null default '{"categories":[],"budgets":{}}',
  updated_at timestamptz not null default now()
);
alter table public.mobile_settings enable row level security;
revoke all on public.mobile_settings from public, anon, authenticated;
grant select on public.mobile_settings to authenticated;
drop policy if exists "Mobile users read own settings" on public.mobile_settings;
create policy "Mobile users read own settings" on public.mobile_settings
  for select to authenticated using (user_id = (select auth.uid()));

drop function if exists public.save_mobile_transaction(jsonb);
create function public.save_mobile_transaction(p_record jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_user uuid := auth.uid(); v_result public.mobile_expenses; v_id uuid;
begin
  if v_user is null then raise exception 'Autenticação necessária' using errcode = '42501'; end if;
  v_id := (p_record->>'id')::uuid;
  if v_id is null or p_record->>'updated_at' is null or p_record->>'created_at' is null
    or p_record->>'deleted' is null then
    raise exception 'Registro incompleto' using errcode = '22023';
  end if;
  insert into public.mobile_expenses (id, user_id, description, amount, category, occurred_on, created_at, updated_at, kind, deleted)
  values (v_id, v_user, p_record->>'description', (p_record->>'amount')::numeric,
    p_record->>'category', (p_record->>'occurred_on')::date, (p_record->>'created_at')::timestamptz,
    (p_record->>'updated_at')::timestamptz, p_record->>'kind', (p_record->>'deleted')::boolean)
  on conflict (id) do update set description = excluded.description, amount = excluded.amount,
    category = excluded.category, occurred_on = excluded.occurred_on, updated_at = excluded.updated_at,
    kind = excluded.kind, deleted = excluded.deleted
  where mobile_expenses.user_id = v_user and mobile_expenses.updated_at < excluded.updated_at
  returning * into v_result;
  if v_result.id is null then
    select * into v_result from public.mobile_expenses where id = v_id and user_id = v_user;
  end if;
  if v_result.id is null then raise exception 'Registro não pertence a esta conta' using errcode = '42501'; end if;
  return pg_catalog.to_jsonb(v_result);
end;
$$;

drop function if exists public.save_mobile_settings(jsonb, timestamptz);
create function public.save_mobile_settings(p_data jsonb, p_updated_at timestamptz)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_user uuid := auth.uid(); v_result public.mobile_settings;
begin
  if v_user is null then raise exception 'Autenticação necessária' using errcode = '42501'; end if;
  if pg_catalog.jsonb_typeof(p_data) is distinct from 'object' or pg_catalog.jsonb_typeof(p_data->'categories') is distinct from 'array'
    or pg_catalog.jsonb_typeof(p_data->'budgets') is distinct from 'object' or p_updated_at is null
    or pg_catalog.length(p_data::text) > 50000 then
    raise exception 'Configurações inválidas' using errcode = '22023';
  end if;
  insert into public.mobile_settings (user_id, data, updated_at) values (v_user, p_data, p_updated_at)
  on conflict (user_id) do update set data = excluded.data, updated_at = excluded.updated_at
    where mobile_settings.updated_at < excluded.updated_at
  returning * into v_result;
  if v_result.user_id is null then select * into v_result from public.mobile_settings where user_id = v_user; end if;
  return pg_catalog.to_jsonb(v_result);
end;
$$;

revoke all on function public.save_mobile_transaction(jsonb) from public, anon, authenticated;
revoke all on function public.save_mobile_settings(jsonb, timestamptz) from public, anon, authenticated;
grant execute on function public.save_mobile_transaction(jsonb) to authenticated;
grant execute on function public.save_mobile_settings(jsonb, timestamptz) to authenticated;
