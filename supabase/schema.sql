-- ============================================================================
-- SongPulse Cloud Accounts, Cross-Device Sync & PvP Ranked Database Schema
-- ============================================================================
-- Cara pakai (cuma 1 menit!):
-- 1. Buka dashboard project Supabase kamu -> menu "SQL Editor" -> "New query"
-- 2. Copy-paste seluruh isi file ini lalu klik "RUN"
-- 3. Masuk ke menu "Authentication" -> "Providers" -> "Email"
--    -> MATIKAN "Confirm email" supaya login Username + Password langsung instan!
-- 4. Ambil "Project URL" & "Publishable / anon key" dari "Project Settings -> API"
--    lalu tempel di file js/supabaseConfig.js (atau lewat menu Akun di SongPulse).
-- ============================================================================

-- 1. Tabel Profil Pemain, Ranked ELO & Cloud Save (Stats + Settings + KMode Playlists)
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null,
  username_lower text not null unique,
  avatar text not null default '🎧',
  ranked_elo integer not null default 1000,
  peak_elo integer not null default 1000,
  ranked_wins integer not null default 0,
  ranked_losses integer not null default 0,
  ranked_draws integer not null default 0,
  ranked_streak integer not null default 0,
  best_ranked_streak integer not null default 0,
  placement_played integer not null default 0,
  stats_json jsonb not null default '{}'::jsonb,
  settings_json jsonb not null default '{}'::jsonb,
  kmode_playlists_json jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_profiles_ranked_elo on public.profiles (ranked_elo desc, ranked_wins desc);
create index if not exists idx_profiles_username_lower on public.profiles (username_lower);

-- 2. Tabel Riwayat Pertandingan PvP Ranked Global
create table if not exists public.ranked_matches (
  id uuid primary key default gen_random_uuid(),
  room_code text not null,
  region text not null default 'all',
  player_a_id uuid references public.profiles(id) on delete set null,
  player_a_name text not null,
  player_a_avatar text not null default '🎧',
  player_a_score integer not null default 0,
  player_a_elo_before integer not null default 1000,
  player_a_elo_delta integer not null default 0,
  player_b_id uuid references public.profiles(id) on delete set null,
  player_b_name text not null,
  player_b_avatar text not null default '⚡',
  player_b_score integer not null default 0,
  player_b_elo_before integer not null default 1000,
  player_b_elo_delta integer not null default 0,
  winner_id uuid,
  rounds_count integer not null default 7,
  forfeit boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists idx_ranked_matches_created on public.ranked_matches (created_at desc);
create index if not exists idx_ranked_matches_player_a on public.ranked_matches (player_a_id, created_at desc);
create index if not exists idx_ranked_matches_player_b on public.ranked_matches (player_b_id, created_at desc);

-- 3. Row Level Security (RLS) — Aman untuk frontend publik!
alter table public.profiles enable row level security;
alter table public.ranked_matches enable row level security;

-- Siapa saja boleh melihat Leaderboard & profil publik
drop policy if exists "Public leaderboard profiles are readable" on public.profiles;
create policy "Public leaderboard profiles are readable"
  on public.profiles for select
  using (true);

-- Hanya pemilik akun yang boleh membuat/mengubah profil miliknya sendiri
drop policy if exists "Users can insert own profile" on public.profiles;
create policy "Users can insert own profile"
  on public.profiles for insert
  with check (auth.uid() = id);

drop policy if exists "Users can update own profile" on public.profiles;
create policy "Users can update own profile"
  on public.profiles for update
  using (auth.uid() = id)
  with check (auth.uid() = id);

-- Riwayat Ranked bisa dibaca publik, tapi hanya peserta pertandingan yang login yang bisa mencatat hasil
drop policy if exists "Ranked matches are readable" on public.ranked_matches;
create policy "Ranked matches are readable"
  on public.ranked_matches for select
  using (true);

drop policy if exists "Participants can record ranked matches" on public.ranked_matches;
create policy "Participants can record ranked matches"
  on public.ranked_matches for insert
  with check (auth.uid() = player_a_id or auth.uid() = player_b_id);

-- 4. Helper trigger updated_at otomatis
create or replace function public.touch_profile_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_profiles_updated_at on public.profiles;
create trigger trg_profiles_updated_at
  before update on public.profiles
  for each row execute function public.touch_profile_updated_at();
