-- Animeteca: funzione chiamata due volte a settimana da .github/workflows/keep-alive.yml
-- per evitare che Supabase metta in pausa il progetto gratuito per inattività.
-- Non legge e non scrive nessun dato. Si può rieseguire.
create or replace function public.ping()
returns timestamptz
language sql
stable
set search_path = ''
as $$
  select now();
$$;

revoke all on function public.ping() from public;
grant execute on function public.ping() to anon, authenticated;
