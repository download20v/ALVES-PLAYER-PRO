-- ALVES PRO — planos, assinaturas e pagamentos
-- Execute uma única vez no Supabase SQL Editor.
-- O backend usa SUPABASE_SERVICE_ROLE_KEY apenas no servidor. Nunca coloque essa chave no HTML.

create table if not exists public.alves_subscriptions (
  user_id uuid primary key references auth.users(id) on delete cascade,
  plan text not null,
  status text not null default 'pending'
    check (status in ('pending','active','blocked','cancelled','expired')),
  starts_at timestamptz,
  expires_at timestamptz,
  mp_preapproval_id text,
  updated_at timestamptz not null default now()
);

create table if not exists public.alves_payments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  plan text not null,
  amount numeric(10,2) not null check (amount >= 0),
  currency text not null default 'BRL',
  status text not null default 'pending'
    check (status in ('pending','approved','rejected','cancelled','refunded','charged_back')),
  mp_preference_id text,
  mp_payment_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz
);

create unique index if not exists alves_payments_mp_payment_id_unique
  on public.alves_payments(mp_payment_id) where mp_payment_id is not null;
create index if not exists alves_payments_user_created_idx
  on public.alves_payments(user_id, created_at desc);
create index if not exists alves_subscriptions_status_expiry_idx
  on public.alves_subscriptions(status, expires_at);

alter table public.alves_subscriptions enable row level security;
alter table public.alves_payments enable row level security;

do $
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'alves_subscriptions'
      and policyname = 'alves customer reads own subscription'
  ) then
    create policy "alves customer reads own subscription"
      on public.alves_subscriptions for select to authenticated
      using (user_id = auth.uid());
  end if;
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'alves_payments'
      and policyname = 'alves customer reads own payments'
  ) then
    create policy "alves customer reads own payments"
      on public.alves_payments for select to authenticated
      using (user_id = auth.uid());
  end if;
end $;

revoke all on public.alves_subscriptions from anon, authenticated;
revoke all on public.alves_payments from anon, authenticated;
grant select on public.alves_subscriptions to authenticated;
grant select on public.alves_payments to authenticated;
grant all on public.alves_subscriptions to service_role;
grant all on public.alves_payments to service_role;
