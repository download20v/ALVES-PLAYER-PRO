-- ALVES PRO: sincronização de listas particulares/compartilhadas e preferências
-- Execute no SQL Editor do projeto Supabase escolhido.
-- Não insira service_role key no navegador nem neste arquivo.

create extension if not exists pgcrypto;

create table if not exists public.alves_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create or replace function public.alves_is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.alves_admins a where a.user_id = auth.uid()
  );
$$;

revoke all on function public.alves_is_admin() from public;
grant execute on function public.alves_is_admin() to authenticated;

create table if not exists public.alves_playlists (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  source_type text not null check (source_type in ('m3u','xtream')),
  source_url text,
  server_url text,
  provider_username text,
  provider_password text,
  is_shared boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint alves_playlist_source_check check (
    (source_type = 'm3u' and source_url is not null and server_url is null)
    or
    (source_type = 'xtream' and server_url is not null and provider_username is not null and provider_password is not null)
  )
);

create table if not exists public.alves_playlist_shares (
  playlist_id uuid not null references public.alves_playlists(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (playlist_id, user_id)
);

create table if not exists public.alves_user_state (
  user_id uuid primary key references auth.users(id) on delete cascade,
  app_state jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create index if not exists alves_playlists_owner_idx on public.alves_playlists(owner_id);
create index if not exists alves_playlist_shares_user_idx on public.alves_playlist_shares(user_id);

alter table public.alves_admins enable row level security;
alter table public.alves_playlists enable row level security;
alter table public.alves_playlist_shares enable row level security;
alter table public.alves_user_state enable row level security;

drop policy if exists "alves admins read own or admin" on public.alves_admins;
create policy "alves admins read own or admin"
on public.alves_admins for select to authenticated
using (user_id = auth.uid() or public.alves_is_admin());

drop policy if exists "alves playlist read owner shared recipient admin" on public.alves_playlists;
create policy "alves playlist read owner shared recipient admin"
on public.alves_playlists for select to authenticated
using (
  owner_id = auth.uid()
  or public.alves_is_admin()
  or exists (
    select 1 from public.alves_playlist_shares s
    where s.playlist_id = id and s.user_id = auth.uid()
  )
);

drop policy if exists "alves playlist insert owner" on public.alves_playlists;
create policy "alves playlist insert owner"
on public.alves_playlists for insert to authenticated
with check (owner_id = auth.uid() or public.alves_is_admin());

drop policy if exists "alves playlist update owner admin" on public.alves_playlists;
create policy "alves playlist update owner admin"
on public.alves_playlists for update to authenticated
using (owner_id = auth.uid() or public.alves_is_admin())
with check (owner_id = auth.uid() or public.alves_is_admin());

drop policy if exists "alves playlist delete owner admin" on public.alves_playlists;
create policy "alves playlist delete owner admin"
on public.alves_playlists for delete to authenticated
using (owner_id = auth.uid() or public.alves_is_admin());

drop policy if exists "alves shares read owner recipient admin" on public.alves_playlist_shares;
create policy "alves shares read owner recipient admin"
on public.alves_playlist_shares for select to authenticated
using (
  user_id = auth.uid()
  or public.alves_is_admin()
  or exists (
    select 1 from public.alves_playlists p
    where p.id = playlist_id and p.owner_id = auth.uid()
  )
);

drop policy if exists "alves shares manage owner admin" on public.alves_playlist_shares;
create policy "alves shares manage owner admin"
on public.alves_playlist_shares for all to authenticated
using (
  public.alves_is_admin()
  or exists (
    select 1 from public.alves_playlists p
    where p.id = playlist_id and p.owner_id = auth.uid()
  )
)
with check (
  public.alves_is_admin()
  or exists (
    select 1 from public.alves_playlists p
    where p.id = playlist_id and p.owner_id = auth.uid()
  )
);

drop policy if exists "alves user state owner admin" on public.alves_user_state;
create policy "alves user state owner admin"
on public.alves_user_state for all to authenticated
using (user_id = auth.uid() or public.alves_is_admin())
with check (user_id = auth.uid() or public.alves_is_admin());

grant select, insert, update, delete on public.alves_admins to authenticated;
grant select, insert, update, delete on public.alves_playlists to authenticated;
grant select, insert, update, delete on public.alves_playlist_shares to authenticated;
grant select, insert, update, delete on public.alves_user_state to authenticated;

-- Primeiro administrador:
-- 1) Crie o usuário administrador em Authentication > Users.
-- 2) Copie o UUID desse usuário e execute, substituindo pelo UUID real:
-- insert into public.alves_admins (user_id) values ('UUID-DO-ADMIN');
