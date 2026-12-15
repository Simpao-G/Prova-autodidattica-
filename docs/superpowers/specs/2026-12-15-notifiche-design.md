# Notifiche — progetto

Data: 2026-12-15 · App: Animeteca (versione 17 → 18)

## Perché

Quando l'utente non apre l'app per qualche giorno (non segna episodi), vuole ricevere sul telefono un
promemoria **breve e sempre diverso**, per esempio "ti mancano X episodi per finire questo anime".
L'avviso deve arrivare ad app chiusa, quindi servono notifiche vere (Web Push), non un elenco dentro l'app.

## Approcci considerati

1. **Notifiche Web Push** spedite ogni sera dal Supabase dell'utente. **Scelto dall'utente.**
2. Promemoria via email: si notano meno e serve un servizio di invio esterno. Scartato.
3. Promemoria fisso nel calendario: suona anche quando non serve. Scartato.

## Cosa fa

- **Ogni sera verso le 20 (ora italiana)** Supabase controlla gli utenti che hanno attivato le notifiche.
- Manda una notifica solo se:
  - non hai segnato un episodio da **almeno 3 giorni**;
  - dall'ultima notifica sono passati **almeno 2 giorni**;
  - non ne ha già mandate **4 di fila** senza che tu segnassi niente (non insiste: riparte quando segni un episodio).
- Mai più di una notifica al giorno.
- **Messaggi brevi**: titolo "Animeteca" e una riga di al massimo ~60 caratteri. Il tipo e la formulazione **cambiano
  ogni volta**: lo stesso tipo non esce due volte di fila e le frasi si scelgono a caso tra varianti. Esempi:
  - episodi mancanti: "Death Note: mancano 24 episodi" / "Sei all'ep. 13 di Death Note, ne restano 24";
  - quasi finito (≤3): "Ancora 2 episodi e Monster è finito";
  - tempo: "23 minuti e sei all'ep. 14 di Death Note";
  - pausa: "Death Note è fermo all'ep. 13 da 5 giorni";
  - nessun anime in corso ma lista "Da vedere": "Stasera inizi Frieren?";
  - consiglio di un amico non ancora visto: "Marco ti ha consigliato Frieren".
- Toccando la notifica si apre l'app sulla scheda di quell'anime.

## Nell'app

- Nel menu ⋯, sotto l'account: riga **Notifiche** con **Attiva**/**Disattiva** (solo con l'account).
- Se l'app non è aperta dalla schermata Home, al posto del pulsante compaiono le istruzioni:
  Condividi → Aggiungi alla schermata Home → apri da lì → Attiva notifiche.
- Se il permesso è negato, la riga spiega come riattivarlo nelle Impostazioni di iOS.

## Come si costruisce

- **Database** (`supabase/notifiche.sql`):
  - tabella `push_subscriptions` (utente, endpoint unico, chiavi, data);
  - tabella `push_state` (per utente: ultima notifica, tipo usato, quante di fila);
  - RLS: ognuno gestisce solo le sue iscrizioni; `push_state` la legge e scrive solo la funzione del server.
- **Edge Function** `notifiche` (Deno) su Supabase:
  - legge le iscrizioni e i dati in `animeteca_data` (registro episodi, lista) con la chiave di servizio interna;
  - sceglie il messaggio con una funzione pura condivisa (`notify-core.js`, testabile in Node);
  - spedisce con Web Push e chiavi VAPID, la cui chiave privata è salvata solo come segreto di Supabase;
  - toglie le iscrizioni scadute (risposte 404/410);
  - si può chiamare solo con un segreto interno.
- **Orario**: `pg_cron` + `pg_net` chiamano la funzione ogni giorno alle 19:00 UTC (le 20 d'inverno, le 21 d'estate).
  Questo tiene anche sveglio Supabase.
- **App**:
  - chiave VAPID pubblica in `config.js`;
  - iscrizione con `PushManager.subscribe` dopo un tocco;
  - `sw.js` gestisce `push` (mostra la notifica) e `notificationclick` (apre `./?anime=<id>`);
  - `app.js` apre la scheda indicata.
- **Prove**:
  - test Node delle regole e della varietà dei messaggi (`notify-core.js`);
  - prova nel browser della riga Notifiche con `PushManager` finto;
  - prova vera sull'iPhone/iPad dell'utente con un invio manuale.

## Non obiettivi

Notifiche per nuove stagioni o episodi in uscita, orari scelti dall'utente, notifiche su computer o Android
(funzionerebbero, ma non sono provate), messaggi di marketing.

## Da evitare

Notifiche ripetitive o insistenti; testi lunghi; chiavi segrete nell'app o nel repository; notifiche a chi non le
ha attivate.

## Scelte fatte da me (correggibili)

Soglia di 3 giorni, pausa di 2 giorni, stop dopo 4 notifiche di fila, ora delle 20, i 6 tipi di messaggio,
attivazione nel menu ⋯.

## Rischi

- Brave su iOS: Apple consente le notifiche alle app aggiunte alla Home anche dai browser diversi da Safari, ma non è
  confermato per Brave. Se non funziona, l'alternativa è aggiungere l'app alla Home da Safari: le notifiche
  arrivano lo stesso e la lista resta sincronizzata con l'account.
- Il lavoro tocca il Supabase dell'utente (tabelle, funzione, segreti, orario): lo faccio io con il suo permesso.
