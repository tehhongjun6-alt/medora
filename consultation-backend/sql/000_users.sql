-- ==============================================================================
-- 000_users.sql
-- Medora: user accounts (must run before 001_conversations.sql, which references public.users)
--
-- The production table was originally created by hand in Supabase. This file
-- rebuilds it from the columns used in src/auth/userRepository.ts so the project
-- can be set up from scratch.
-- ==============================================================================

create table if not exists public.users (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  password_hash text not null,      -- scrypt$<salt hex>$<hash hex>（见 src/auth/password.ts）
  display_name text,
  created_at timestamptz not null default now(),
  last_login_at timestamptz
);

-- 登录时用 lower(email) 查找；邮箱不分大小写唯一，重复注册会触发 23505 → EmailTakenError
create unique index if not exists users_email_lower_key on public.users (lower(email));

-- 后端用 postgres 身份连接，不受 RLS 影响；开启 RLS 是为了挡住 Supabase 公开接口的未授权访问
alter table public.users enable row level security;
