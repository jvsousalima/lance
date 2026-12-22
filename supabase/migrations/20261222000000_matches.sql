create table public.matches (
  id uuid primary key default gen_random_uuid(),
  header jsonb not null,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);

-- One chunk per row. The primary key makes resending safe.
create table public.match_chunks (
  match_id uuid not null references public.matches (id) on delete cascade,
  seq integer not null check (seq >= 0),
  body jsonb not null,
  primary key (match_id, seq)
);

-- No access policies on purpose: only the API, with the secret key, reads and writes.
alter table public.matches enable row level security;
alter table public.match_chunks enable row level security;
