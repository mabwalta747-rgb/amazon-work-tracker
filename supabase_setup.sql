-- Amazon Work Tracker: Supabase setup
-- Paste this entire script into Supabase Dashboard > SQL Editor > New query.
-- Each signed-in user can access only their own work weeks.

create table if not exists public.work_weeks (
  user_id uuid not null references auth.users(id) on delete cascade,
  week_start date not null,
  days jsonb not null,
  ahead jsonb not null default '{}'::jsonb,
  rate numeric not null default 400,
  updated_at timestamptz not null default now(),
  primary key (user_id, week_start)
);

alter table public.work_weeks enable row level security;

-- Explicit table permissions for authenticated users.
grant select, insert, update, delete on public.work_weeks to authenticated;

drop policy if exists "Users can read their own work weeks" on public.work_weeks;
create policy "Users can read their own work weeks"
on public.work_weeks for select to authenticated
using (auth.uid() = user_id);

drop policy if exists "Users can insert their own work weeks" on public.work_weeks;
create policy "Users can insert their own work weeks"
on public.work_weeks for insert to authenticated
with check (auth.uid() = user_id);

drop policy if exists "Users can update their own work weeks" on public.work_weeks;
create policy "Users can update their own work weeks"
on public.work_weeks for update to authenticated
using (auth.uid() = user_id)
with check (auth.uid() = user_id);

drop policy if exists "Users can delete their own work weeks" on public.work_weeks;
create policy "Users can delete their own work weeks"
on public.work_weeks for delete to authenticated
using (auth.uid() = user_id);
