# Accesso con MyAnimeList — piano di implementazione

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** entrare in Animeteca con MyAnimeList (nuovo account o collegato a quello esistente) e importare la lista MAL.

**Architecture:**
- La Edge Function `mal` fa l'OAuth con MAL (PKCE "plain"), legge `users/@me` e la lista, e trova o crea l'utente
  Supabase (API admin, email interna finta).
- Produce un `token_hash` monouso (`generate_link` magiclink) che l'app verifica con `/auth/v1/verify`.
- L'app apre MAL in una nuova finestra e chiede lo stato ogni 2 secondi.
- La conversione MAL → lista è una funzione pura in `mal-import.js`, condivisa tra app e test.

**Tech Stack:** Supabase (Postgres, RLS, Edge Functions Deno, Auth admin), MAL API v2, JS vanilla, Playwright, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-15-accesso-mal-design.md`

## Global Constraints

- Nessun segreto (Client Secret MAL, token MAL, chiave di servizio) nell'app, nel repository o in chat. Il Client
  Secret lo inserisce l'utente nella dashboard (`create_edge_function_secret`).
- Ritorno MAL: `https://neltgdazdgaocapgijbq.supabase.co/functions/v1/mal/callback`.
- Email interna: `mal-<id>@mal.animeteca.invalid`. Le richieste scadono dopo 10 minuti; l'app aspetta al massimo
  5 minuti, chiedendo ogni 2 secondi.
- Stati: `watching`→`watching`, `plan_to_watch`→`plan`, `completed`→`done`, `on_hold`→`watching`, `dropped`→escluso.
  Voto: `score/2` (0 = niente voto).
- Mai scrivere su MAL. App versione 19, cache `animeteca-v19`.

## Review Focus

1. Anime già in lista come `al-…` con lo stesso `malId`: non si duplica → test in Task 1.
2. Anime cancellato in Animeteca: "Importa di nuovo" non lo fa tornare → test in Task 1.
3. MAL già collegato a un altro account mentre colleghi: messaggio chiaro, nessun account toccato → verificato in Task 2.
4. Finestra MAL chiusa senza finire o attesa scaduta: il pulsante torna normale con un messaggio → test in Task 3.
5. Lista MAL con anime non presenti nel database dell'app: si importano con titolo e copertina di MAL → test in Task 1.

---

### Task 1: Conversione MAL → lista (puro)

**Files:** Create `mal-import.js` (stesso schema UMD di `sync-core.js`: `module.exports` o `window.AnimetecaMal`); Test `tests/mal-import.test.mjs`

**Interfaces — Produces:**
`importMal({ mal, list, deleted, dbById, now }) -> { added: Item[], skipped: number }`
- `mal`: `[{ malId, title, image, episodes, status, watched, score }]` (forma ridotta che manda la funzione);
- `list`: lista attuale;
- `deleted`: `deleted.anime` (mappa id → data);
- `dbById(id) -> dbItem|null`;
- `Item`: come quelli di `setStatus`, cioè i dati del database dell'app, più `status`, `ep`, `addedAt = updatedAt = now`,
  `rating` e `ratingAt = now` (solo se il voto c'è).

- [ ] Step 1: test:
  - mappa degli stati, `dropped` escluso;
  - `ep` = `watched`, limitato a `episodes`; `completed` → `ep = episodes`;
  - voto 7 → 3.5, voto 0 → nessun `rating`;
  - nessun doppione per `mal-<id>` già in lista, né per un `al-…` con lo stesso `malId`;
  - nessun ritorno per un id in `deleted`;
  - con `dbById` usa i dati del database (titolo, `alId`, durata), altrimenti titolo e immagine di MAL con
    `id = mal-<id>` e `malId`;
  - `skipped` conta esclusi e doppioni.
- [ ] Step 2: `node --test tests/*.test.mjs` → FAIL. Step 3: implementare. Step 4: PASS. Commit "MAL: conversione della lista".

### Task 2: Supabase — tabelle, funzione `mal`, chiave MAL

**Files:** Create `supabase/mal.sql`, `supabase/functions/mal/index.ts`

**Interfaces — Produces:**
- `POST /functions/v1/mal/start` con body `{mode: "login"|"link"}` e header `Authorization: Bearer <token utente>`
  solo per `link`. Risposta: `{id, poll, url}`.
- `GET /mal/callback?code&state` → pagina HTML "Fatto, torna ad Animeteca" oppure un errore in italiano.
- `POST /mal/status` con `{id, poll}`. Risposte:
  - `{status:"waiting"}`;
  - `{status:"done", tokenHash|null, malName, mal:[…forma del Task 1]}`;
  - `{status:"error", message}`.
  Dopo `done` o `error` la richiesta si cancella.
- RPC per l'app: nessuna. L'app legge `mal_links` via REST (select del proprio record) per mostrare "Collegato come".

- [ ] Step 1: guidare l'utente nella registrazione dell'app su myanimelist.net/apiconfig (tipo web, ritorno come sopra). Client ID in chat va bene; il Client Secret si inserisce con `create_edge_function_secret` (`MAL_CLIENT_ID`, `MAL_CLIENT_SECRET`).
- [ ] Step 2: `supabase/mal.sql`:
  - `mal_links(user_id pk → auth.users, mal_id bigint unique, mal_name text, linked_at)`, con RLS di sola lettura
    del proprio record;
  - `mal_logins(id uuid pk, poll_hash text, state text unique, verifier text, mode text, link_user uuid,
    status text default 'waiting', result jsonb, created_at)`, solo `service_role`;
  - cron ogni 15 minuti che cancella le richieste più vecchie di 10 minuti.
  Applicare con `apply_migration`; verificare RLS in una transazione annullata.
- [ ] Step 3: `index.ts`. In `start` il segreto di attesa è casuale e se ne salva l'hash SHA-256. Dalla `callback`:
  - scambio del codice (`client_id`, `client_secret`, `code`, `code_verifier`, `redirect_uri`);
  - `users/@me`;
  - `users/@me/animelist?fields=list_status,num_episodes&limit=1000&nsfw=true`, seguendo `paging.next`;
  - se `mode=link`:
    - il MAL è già legato a un altro utente → errore "Questo MyAnimeList è già collegato a un altro account";
    - altrimenti si inserisce il collegamento; `tokenHash` = null;
  - se `mode=login`:
    - il collegamento esiste → `generate_link` per l'email di quell'utente;
    - altrimenti si crea l'utente (`email_confirm: true`, `user_metadata.mal_name`), poi il collegamento, poi
      `generate_link`;
  - il token MAL si scarta.
  Deploy con `verify_jwt: false`.
- [ ] Step 4: verifiche con `pg_net`:
  - `start` (login) → 200 con un `url` MAL che contiene `code_challenge_method=plain`;
  - `status` con un `poll` sbagliato → 404;
  - `link` senza token → 401.
  Commit "MAL: funzione e tabelle".

### Task 3: App — pulsanti, attesa, importazione

**Files:**
- Modify `sync-core.js`: `signInWithTokenHash(tokenHash)` → `POST /auth/v1/verify {type:"magiclink", token_hash}`, poi
  `setSession`.
- Modify `app.js`: "Accedi con MyAnimeList" nel modulo di accesso; riga MyAnimeList nell'account con
  Collega / "Collegato come X" e Importa di nuovo; attesa; `importMal` + `save()` + toast "Importati N anime da
  MyAnimeList".
- Modify `index.html` (script `mal-import.js`, versione 19), `sw.js` (`mal-import.js` in SHELL, v19), `style.css`.
- Test `tests/mal-ui.cjs` (funzione e Auth finte).

- [ ] Step 1: test Playwright:
  - "Accedi con MyAnimeList" apre una finestra con l'url di `start`; quando `status` dà `done` con `tokenHash`
    → verify → accesso fatto (email interna nascosta: si mostra il nome MAL) e gli anime importati in lista;
  - da loggato, "Collega" → `status done` senza `tokenHash` → "Collegato come Simo" e anime importati, senza doppioni;
  - `status error` → messaggio in italiano e pulsante di nuovo attivo;
  - attesa scaduta (orologio finto) → messaggio e pulsante attivo;
  - nessun `pageerror`.
- [ ] Step 2: FAIL. Step 3: implementare. Step 4: PASS, con gli altri test verdi. Commit "MAL: accesso e importazione nell'app (versione 19)" e push.

### Task 4: Prova vera, documentazione, revisione

- [ ] L'utente:
  - entra con il suo account email e tocca "Collega MyAnimeList" → la lista MAL viene importata;
  - poi, da un altro dispositivo o dopo essere uscito, prova "Accedi con MyAnimeList" → stesso account.
- [ ] README (sezione Accesso con MyAnimeList) e `contesto.md`. Commit, push, revisione finale.
