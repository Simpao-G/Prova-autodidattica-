# Notifiche — piano di implementazione

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Notifiche Web Push brevi e varie quando l'utente non segna episodi da 3 giorni, spedite ogni sera dal suo Supabase.

**Architecture:** Una funzione pura `pickNotification` (file `.mjs` condiviso, testata in Node) decide se e cosa mandare.
La Edge Function `notifiche` (Deno) la usa: legge i dati con la chiave di servizio, spedisce con `npm:web-push`
e aggiorna `push_state`. `pg_cron` + `pg_net` la chiamano alle 19:00 UTC con un segreto preso dal Vault.
L'app si iscrive con `PushManager`, salva l'iscrizione in `push_subscriptions`, e `sw.js` mostra le notifiche.

**Tech Stack:** Supabase (Postgres, RLS, Edge Functions Deno, pg_cron, pg_net, Vault), Web Push VAPID, JS vanilla, Playwright, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-15-notifiche-design.md`

## Global Constraints

- Messaggi: titolo `Animeteca`, corpo ≤ 60 caratteri, italiano, nessuna emoji.
- Si manda solo se: nessuna attività da ≥ 3 giorni, dall'ultima notifica ≥ 2 giorni, meno di 4 notifiche di fila senza attività; massimo 1 al giorno.
- Lo stesso tipo non esce due volte di fila; frase scelta a caso tra varianti.
- Tipi: `remaining`, `almost`, `time`, `paused`, `plan`, `rec`.
- Chiave VAPID privata e segreto del cron **solo** nei segreti di Supabase o nel Vault, mai nel repository.
- Progetto Supabase `neltgdazdgaocapgijbq`; orario del cron `0 19 * * *`.
- App versione 18, cache `animeteca-v18`.

## Review Focus

1. Utente senza anime in corso, in "Da vedere" o consigli: nessuna notifica → test in Task 1.
2. Titoli lunghissimi: il corpo resta ≤ 60 caratteri (titolo accorciato con "…") → test in Task 1.
3. Iscrizione scaduta (risposta 404/410): la riga si cancella e non blocca gli altri invii → verificato in Task 2.
4. App aperta in Brave invece che dalla Home: niente pulsante rotto, compaiono le istruzioni → test in Task 3.
5. Permesso negato dall'utente: messaggio chiaro, nessun errore nella pagina → test in Task 3.

---

### Task 1: Scelta della notifica (puro)

**Files:** Create `supabase/functions/notifiche/notify-core.mjs`; Test `tests/notify-core.test.mjs`

**Interfaces — Produces:**
`pickNotification({ list, log, recs, state, now, rand }) -> { notification: {kind, title, body, animeId|null} | null, state }`
- `list`: elementi di `animeteca_data.data.list`; `log`: `[{t}]`; `recs`: `[{from: "Marco", title, animeId}]` non visti.
- `state`: `{lastSentAt: ms|null, lastKind: string|null, streak: number}`; `now`: ms; `rand`: `() => [0,1)`.
- Attività = il più recente tra `log[].t`, `updatedAt`, `addedAt` e `ratingAt` degli elementi della lista.
- Se l'attività è più recente di `lastSentAt`, `streak` torna a 0. Quando si manda: `lastSentAt = now`, `lastKind = kind` e `streak + 1`.
- Anime di riferimento: l'"In corso" con `updatedAt` più recente.

- [ ] Step 1: test `tests/notify-core.test.mjs`:
  - nessuna notifica con attività di 2 giorni fa;
  - notifica con attività di 3 giorni fa e un anime in corso;
  - nessuna se `lastSentAt` è di 1 giorno fa;
  - nessuna con `streak` 4 senza nuova attività, ma di nuovo sì dopo nuova attività;
  - `kind` diverso da `state.lastKind` su 50 estrazioni casuali;
  - `almost` solo se ne mancano 1-3, `remaining` solo se ne mancano più di 3;
  - `plan` solo senza anime in corso;
  - `rec` usa il nome dell'amico;
  - corpo ≤ 60 caratteri con un titolo di 120;
  - `null` con lista vuota e senza consigli.
- [ ] Step 2: `node --test tests/*.test.mjs` → FAIL (modulo mancante).
- [ ] Step 3: implementare (varianti di testo come nello spec).
- [ ] Step 4: test → PASS. Commit "Notifiche: scelta del messaggio".

### Task 2: Supabase — tabelle, funzione, chiavi, orario

**Files:** Create `supabase/notifiche.sql`, `supabase/functions/notifiche/index.ts`

**Interfaces:** consuma `pickNotification`. Produce:
- tabella `push_subscriptions(id, user_id default auth.uid(), endpoint unique, p256dh, auth, created_at)` con RLS (select, insert, update, delete solo propri);
- tabella `push_state(user_id pk, last_sent_at, last_kind, streak)`, solo per la funzione;
- Edge Function `POST /functions/v1/notifiche` con header `x-cron-secret`. Modalità: `?dry=1` risponde con le decisioni senza spedire; `?test=1` spedisce "Notifiche attive" a tutte le iscrizioni.

- [ ] Step 1: scrivere `notifiche.sql`: tabelle, RLS, revoke per `anon`; `create extension pg_cron, pg_net`; segreto `notifiche_cron_secret` nel Vault; `cron.schedule('notifiche-sera','0 19 * * *', net.http_post(...))` che legge il segreto da `vault.decrypted_secrets`.
- [ ] Step 2: generare le chiavi VAPID in locale (`npx web-push generate-vapid-keys`) e un segreto casuale per il cron. Salvare la privata come segreto della funzione (`VAPID_PRIVATE_KEY`), insieme a `VAPID_PUBLIC_KEY`, `VAPID_SUBJECT=mailto:...` del repo e `CRON_SECRET`. La pubblica va in `config.js` (Task 3).
- [ ] Step 3: applicare `notifiche.sql` con `apply_migration`. Verificare con `execute_sql` in una transazione annullata, come utente A: vede/inserisce solo le sue iscrizioni e non legge `push_state`.
- [ ] Step 4: `index.ts`:
  - controllo del segreto;
  - lettura via REST con `SUPABASE_SERVICE_ROLE_KEY` (iscrizioni, `animeteca_data`, `push_state`, consigli non visti con il nome del mittente);
  - `pickNotification` per ogni utente;
  - invio con `web-push`, cancellazione delle iscrizioni scadute (404/410);
  - upsert di `push_state`;
  - risposta JSON con il riepilogo.
  Deploy con `verify_jwt: false`.
- [ ] Step 5: chiamare con `?dry=1` (riepilogo atteso, nessun errore). Commit "Notifiche: server Supabase".

### Task 3: App — attivazione e ricezione

**Files:** Modify `config.js` (`vapidPublicKey`), `sw.js` (`push`, `notificationclick`, cache v18), `app.js` (riga Notifiche in `renderAccount`, apertura di `?anime=<id>`), `index.html` (versione 18), `style.css`; Test `tests/notifiche-ui.cjs`

- [ ] Step 1: test Playwright con `PushManager` e `Notification` finti e REST finto:
  - fuori dalla Home (`display-mode` non standalone) → istruzioni, nessun pulsante;
  - in standalone → "Attiva notifiche"; il tocco salva l'iscrizione (POST `push_subscriptions`) e compare "Disattiva";
  - permesso negato → testo che spiega le Impostazioni di iOS;
  - `?anime=mal-20` apre la scheda di Naruto;
  - nessun `pageerror`.
- [ ] Step 2: test → FAIL. Step 3: implementare. Step 4: test → PASS e test esistenti verdi.
- [ ] Step 5: commit "Notifiche: attivazione nell'app (versione 18)" e push.

### Task 4: Prova vera e documentazione

- [ ] README: sezione Notifiche e file `supabase/notifiche.sql`. Aggiornare `contesto.md`.
- [ ] L'utente aggiunge l'app alla Home e attiva le notifiche; io chiamo la funzione con `?test=1` e l'utente conferma che la notifica arriva. Se con Brave non arriva, si riprova aggiungendo l'app alla Home da Safari.
- [ ] Commit, push, revisione finale.
