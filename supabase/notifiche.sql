-- Animeteca: notifiche (promemoria la sera se non segni episodi da qualche giorno).
-- Da eseguire una volta in Supabase (SQL Editor -> New query -> Run), dopo setup.sql e community.sql.
-- Si può rieseguire senza problemi. Serve anche la Edge Function "notifiche" (supabase/functions/notifiche).
--
-- Chiavi: le chiavi VAPID le crea la funzione al primo avvio e le salva nel Vault; il segreto per l'orario
-- lo crea questo file nel Vault. Nessuna chiave segreta sta nel repository o nell'app.

create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

-- ---------------------------------------------------------------- tabelle

-- Un'iscrizione per ogni dispositivo che ha attivato le notifiche.
create table if not exists public.push_subscriptions (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  endpoint text not null unique check (char_length(endpoint) <= 1000 and endpoint ~ '^https://'),
  p256dh text not null check (char_length(p256dh) <= 200),
  auth text not null check (char_length(auth) <= 100),
  created_at timestamptz not null default now()
);
create index if not exists push_subscriptions_user_idx on public.push_subscriptions (user_id);
-- Solo i server di notifica di Apple, Google, Mozilla e Microsoft: il server non deve mandare richieste altrove.
alter table public.push_subscriptions drop constraint if exists push_subscriptions_endpoint_check;
alter table public.push_subscriptions drop constraint if exists push_subscriptions_endpoint_host;
alter table public.push_subscriptions add constraint push_subscriptions_endpoint_host check (
  char_length(endpoint) <= 1000
  and endpoint ~ '^https://(web\.push\.apple\.com|fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9.-]+\.notify\.windows\.com)/'
);

-- Per utente: ultima notifica, tipo usato, quante di fila. Solo per la funzione del server.
create table if not exists public.push_state (
  user_id uuid primary key references auth.users (id) on delete cascade,
  last_sent_at timestamptz,
  last_kind text,
  streak integer not null default 0
);

-- ---------------------------------------------------------------- sicurezza

alter table public.push_subscriptions enable row level security;
alter table public.push_state enable row level security;

revoke all on public.push_subscriptions from anon, authenticated;
revoke all on public.push_state from anon, authenticated;
grant select, delete on public.push_subscriptions to authenticated;
grant all on public.push_subscriptions, public.push_state to service_role;

drop policy if exists "Notifiche: vedo le mie iscrizioni" on public.push_subscriptions;
create policy "Notifiche: vedo le mie iscrizioni" on public.push_subscriptions
  for select to authenticated using ((select auth.uid()) = user_id);
drop policy if exists "Notifiche: tolgo le mie iscrizioni" on public.push_subscriptions;
create policy "Notifiche: tolgo le mie iscrizioni" on public.push_subscriptions
  for delete to authenticated using ((select auth.uid()) = user_id);
-- push_state: nessuna regola = nessun accesso dall'app.

-- Salva l'iscrizione di questo dispositivo. Se il dispositivo era di un altro account (cambio utente),
-- passa a quello attuale. Al massimo 10 dispositivi per account: oltre, si tolgono i più vecchi.
create or replace function public.save_push_subscription(p_endpoint text, p_p256dh text, p_auth text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then
    raise exception 'Serve l''accesso';
  end if;
  insert into public.push_subscriptions (user_id, endpoint, p256dh, auth)
  values (auth.uid(), p_endpoint, p_p256dh, p_auth)
  on conflict (endpoint) do update
    set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, created_at = now();
  delete from public.push_subscriptions
  where user_id = auth.uid()
    and id not in (select id from public.push_subscriptions where user_id = auth.uid() order by created_at desc, id desc limit 10);
end $$;
revoke all on function public.save_push_subscription(text, text, text) from public, anon;
grant execute on function public.save_push_subscription(text, text, text) to authenticated;

-- ---------------------------------------------------------------- per la funzione del server

-- Chiavi dal Vault (null se mancano).
create or replace function public.notifiche_config()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'public', (select decrypted_secret from vault.decrypted_secrets where name = 'notifiche_vapid_public'),
    'private', (select decrypted_secret from vault.decrypted_secrets where name = 'notifiche_vapid_private'),
    'cron', (select decrypted_secret from vault.decrypted_secrets where name = 'notifiche_cron_secret'));
$$;

-- Salva le chiavi VAPID solo se non ci sono già.
create or replace function public.notifiche_set_vapid(p_public text, p_private text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from vault.secrets where name = 'notifiche_vapid_private') then
    perform vault.create_secret(p_private, 'notifiche_vapid_private');
    perform vault.create_secret(p_public, 'notifiche_vapid_public');
  end if;
end $$;

-- Per ogni utente con notifiche attive: iscrizioni, lista ridotta, ultimo episodio segnato,
-- consigli non visti (con il nome dell'amico) e stato delle notifiche.
create or replace function public.notifiche_input()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'user_id', u.user_id,
    'subs', (select jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth))
             from public.push_subscriptions s where s.user_id = u.user_id),
    'list', (select coalesce(jsonb_agg(jsonb_build_object(
               'id', e->'id', 'title', e->'title', 'status', e->'status', 'ep', e->'ep', 'episodes', e->'episodes',
               'duration', e->'duration', 'updatedAt', e->'updatedAt', 'addedAt', e->'addedAt', 'ratingAt', e->'ratingAt')), '[]')
             from jsonb_array_elements(case when jsonb_typeof(d.data->'list') = 'array' then d.data->'list' else '[]' end) e),
    'lastLog', (select max((e->>'t')::numeric)
                from jsonb_array_elements(case when jsonb_typeof(d.data->'log') = 'array' then d.data->'log' else '[]' end) e
                where jsonb_typeof(e->'t') = 'number'),
    'recs', (select coalesce(jsonb_agg(jsonb_build_object(
               'from', coalesce(nullif(p.display_name, ''), p.username), 'title', r.title, 'animeId', r.anime_id)
               order by r.created_at desc), '[]')
             from public.recommendations r join public.profiles p on p.id = r.from_user
             where r.to_user = u.user_id and r.seen_at is null),
    'state', (select to_jsonb(st) from public.push_state st where st.user_id = u.user_id))), '[]')
  from (select distinct user_id from public.push_subscriptions) u
  left join public.animeteca_data d on d.user_id = u.user_id;
$$;

revoke all on function public.notifiche_config() from public, anon, authenticated;
revoke all on function public.notifiche_set_vapid(text, text) from public, anon, authenticated;
revoke all on function public.notifiche_input() from public, anon, authenticated;
grant execute on function public.notifiche_config() to service_role;
grant execute on function public.notifiche_set_vapid(text, text) to service_role;
grant execute on function public.notifiche_input() to service_role;

-- ---------------------------------------------------------------- orario

-- Segreto che solo l'orario conosce: la funzione risponde solo a chi lo manda.
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'notifiche_cron_secret') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(24), 'hex'), 'notifiche_cron_secret');
  end if;
end $$;

-- Ogni giorno alle 19:00 UTC (le 20 in inverno, le 21 in estate, ora italiana).
select cron.schedule('notifiche-sera', '0 19 * * *', $job$
  select net.http_post(
    url := 'https://neltgdazdgaocapgijbq.supabase.co/functions/v1/notifiche',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'notifiche_cron_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000);
$job$);

-- Nota: le tabelle di pg_net (net.http_request_queue, net._http_response) contengono per poco il segreto e le
-- risposte. Sono di supabase_admin (non si possono restringere da qui) e lo schema "net" non è esposto dalle API
-- di Supabase, quindi l'app non le raggiunge. Non aggiungere "net" agli schemi esposti.
