create table if not exists public.mobile_expenses (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  description text not null check (char_length(btrim(description)) between 1 and 120 and char_length(description) <= 120),
  amount numeric(12, 2) not null check (amount > 0),
  category text not null check (category in ('food', 'transport', 'home', 'health', 'leisure', 'bills', 'other')),
  occurred_on date not null check (occurred_on between date '0001-01-01' and date '9999-12-31'),
  created_at timestamptz not null default now()
);

create index if not exists mobile_expenses_user_date_idx
  on public.mobile_expenses (user_id, occurred_on desc, created_at desc);
alter table public.mobile_expenses enable row level security;
revoke all on public.mobile_expenses from public, anon, authenticated;
grant select, insert on public.mobile_expenses to authenticated;

drop policy if exists "Mobile users read own expenses" on public.mobile_expenses;
create policy "Mobile users read own expenses" on public.mobile_expenses
  for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists "Mobile users insert own expenses" on public.mobile_expenses;
create policy "Mobile users insert own expenses" on public.mobile_expenses
  for insert to authenticated with check (user_id = (select auth.uid()));

create table if not exists public.mobile_shortcut_keys (
  user_id uuid primary key references auth.users(id) on delete cascade,
  key_hash text not null unique
);
alter table public.mobile_shortcut_keys enable row level security;
revoke all on public.mobile_shortcut_keys from public, anon, authenticated;

create or replace function public.set_mobile_shortcut_key(p_key text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_user_id uuid := auth.uid();
begin
  if v_user_id is null then raise exception 'Autenticação necessária' using errcode = '42501'; end if;
  if p_key is null or p_key !~ '^[0-9a-f]{64}$' then raise exception 'Chave inválida' using errcode = '22023'; end if;
  insert into public.mobile_shortcut_keys (user_id, key_hash)
  values (v_user_id, pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_key, 'UTF8')), 'hex'))
  on conflict (user_id) do update set key_hash = excluded.key_hash;
end;
$$;

create or replace function public.revoke_mobile_shortcut_key()
returns void language plpgsql security definer set search_path = '' as $$
declare v_user_id uuid := auth.uid();
begin
  if v_user_id is null then raise exception 'Autenticação necessária' using errcode = '42501'; end if;
  delete from public.mobile_shortcut_keys where user_id = v_user_id;
end;
$$;

create or replace function public.add_mobile_shortcut_expense(
  p_key text, p_description text, p_amount numeric, p_category text, p_date date
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_user_id uuid; v_category text;
begin
  if p_key is null or p_key !~ '^[0-9a-f]{64}$' then
    raise exception 'Chave do atalho inválida ou revogada' using errcode = '42501';
  end if;
  select user_id into v_user_id from public.mobile_shortcut_keys
    where key_hash = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_key, 'UTF8')), 'hex');
  if v_user_id is null then raise exception 'Chave do atalho inválida ou revogada' using errcode = '42501'; end if;
  v_category := case p_category
    when 'Alimentação' then 'food' when 'Transporte' then 'transport' when 'Casa' then 'home'
    when 'Saúde' then 'health' when 'Lazer' then 'leisure' when 'Contas' then 'bills'
    when 'Outros' then 'other' else null end;
  if p_description is null or pg_catalog.char_length(pg_catalog.btrim(p_description)) not between 1 and 120
    or pg_catalog.char_length(p_description) > 120 or p_amount is null or p_amount <= 0
    or p_amount > 9999999999.99 or p_amount <> pg_catalog.round(p_amount, 2)
    or v_category is null or p_date is null or p_date not between date '0001-01-01' and date '9999-12-31' then
    raise exception 'Confira descrição, valor, categoria e data' using errcode = '22023';
  end if;
  insert into public.mobile_expenses (user_id, description, amount, category, occurred_on)
    values (v_user_id, pg_catalog.btrim(p_description), p_amount, v_category, p_date);
  return pg_catalog.jsonb_build_object('saved', true);
end;
$$;

revoke all on function public.set_mobile_shortcut_key(text) from public, anon, authenticated;
revoke all on function public.revoke_mobile_shortcut_key() from public, anon, authenticated;
revoke all on function public.add_mobile_shortcut_expense(text, text, numeric, text, date) from public, anon, authenticated;
grant execute on function public.set_mobile_shortcut_key(text) to authenticated;
grant execute on function public.revoke_mobile_shortcut_key() to authenticated;
grant execute on function public.add_mobile_shortcut_expense(text, text, numeric, text, date) to anon, authenticated;
