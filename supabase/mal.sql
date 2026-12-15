-- Animeteca: accesso con MyAnimeList (MAL) e importazione della lista.
-- Da eseguire una volta in Supabase (SQL Editor -> New query -> Run), dopo setup.sql.
-- Si può rieseguire senza problemi. Serve anche la Edge Function "mal" (supabase/functions/mal) con i segreti
-- MAL_CLIENT_ID e MAL_CLIENT_SECRET (dall'app registrata su myanimelist.net/apiconfig).

create extension if not exists pg_cron;

-- Quale account MAL appartiene a quale account Animeteca (uno a uno).
create table if not exists public.mal_links (
  user_id uuid primary key references auth.users (id) on delete cascade,
  mal_id bigint not null unique,
  mal_name text check (char_length(mal_name) <= 100),
  linked_at timestamptz not null default now()
);

-- Accessi in corso (durano al massimo 10 minuti). Solo per la funzione del server.
create table if not exists public.mal_logins (
  id uuid primary key default gen_random_uuid(),
  poll_hash text not null,
  state text not null unique,
  verifier text not null,
  mode text not null check (mode in ('login', 'link')),
  link_user uuid references auth.users (id) on delete cascade,
  status text not null default 'waiting' check (status in ('waiting', 'done', 'error')),
  result jsonb,
  created_at timestamptz not null default now()
);

alter table public.mal_links enable row level security;
alter table public.mal_logins enable row level security;
revoke all on public.mal_links, public.mal_logins from anon, authenticated;
grant select on public.mal_links to authenticated;
grant all on public.mal_links, public.mal_logins to service_role;

drop policy if exists "MAL: vedo il mio collegamento" on public.mal_links;
create policy "MAL: vedo il mio collegamento" on public.mal_links
  for select to authenticated using ((select auth.uid()) = user_id);
-- mal_logins: nessuna regola = nessun accesso dall'app.

-- Pulizia delle richieste scadute.
select cron.schedule('mal-pulizia', '*/15 * * * *', $job$
  delete from public.mal_logins where created_at < now() - interval '10 minutes';
$job$);
