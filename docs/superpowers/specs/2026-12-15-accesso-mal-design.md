# Accesso con MyAnimeList — progetto

Data: 2026-12-15 · App: Animeteca (versione 18 → 19)

## Perché

L'utente vuole poter **entrare in Animeteca con il proprio account MyAnimeList (MAL)**, senza email e password, e
**ritrovare subito i propri anime di MAL** nella lista. Chi non ha un account Animeteca se lo crea così in un tocco
(utile anche per gli amici della Community).

## Approcci considerati

1. **Funzione su Supabase che fa da tramite con MAL** (OAuth di MAL, crea o ritrova l'account Animeteca e lo fa
   entrare; al collegamento legge la lista MAL). **Scelto** (l'utente ha lasciato a me il "come").
2. App che parla direttamente con MAL: impossibile, MAL non lo permette dal browser (niente CORS) e richiede una
   chiave segreta.
3. Accesso già pronto di Supabase (come Google/Apple): MAL non è tra i fornitori disponibili e non è OpenID.

Per cosa fare della lista l'utente ha scelto tra "solo accesso", "accesso + importazione" e "accesso +
sincronizzazione continua": **accesso + importazione**.

## Cosa fa

- **Accedi con MyAnimeList** (schermata di accesso nel menu ⋯, accanto a email e password):
  - se il tuo account MAL è già collegato a un account Animeteca, entri in quello;
  - altrimenti si crea un nuovo account Animeteca legato a MAL e si importa la lista.
- **Collega MyAnimeList** (nel menu ⋯ quando sei già dentro con email): lega il tuo MAL all'account attuale, così
  da lì in poi entri anche con MAL e ritrovi la stessa lista. Importa la lista MAL.
- Se quel MAL è **già collegato a un altro account** Animeteca, "Collega" si ferma con un messaggio chiaro (niente
  fusione di account) *(scelta mia)*.
- Chi entra con MAL resta dentro come oggi (sessione rinnovata in automatico); su un nuovo dispositivo rientra con
  "Accedi con MyAnimeList". La Community chiede il nome utente come ora, proponendo il nome MAL *(scelta mia)*.
- Una volta collegato, la riga mostra "Collegato come <nome MAL>" e un pulsante **Importa di nuovo** (rifà l'accesso a
  MAL e aggiunge solo gli anime nuovi).
- **Importazione** (al collegamento, al primo accesso e con "Importa di nuovo"):
  - si aggiungono solo gli anime **che non sono già** in Animeteca (stesso `mal-<id>` oppure stesso `malId`, anche se
    salvati come `al-…`); quelli già presenti non si toccano;
  - gli anime che hai **cancellato** da Animeteca non tornano con "Importa di nuovo" *(scelta mia)*;
  - gli anime importati hanno `addedAt`/`updatedAt` = adesso, così la sincronizzazione li porta sugli altri dispositivi;
  - stati: Watching → In corso, Plan to Watch → Da vedere, Completed → Visti, On Hold → In corso;
    Dropped non si importa *(scelta mia)*;
  - episodi visti da MAL; voto MAL 1-10 → stelle ½-5 (voto ÷ 2) *(scelta mia)*; senza voto, niente stelle;
  - titolo, copertina ed episodi dal database dell'app quando l'anime c'è (`mal-<id>`), altrimenti da MAL;
  - alla fine un messaggio: "Importati N anime da MyAnimeList".
- Non si scrive mai niente su MAL.

## Come si costruisce

- **Chiave MAL**: l'utente registra un'app gratuita su myanimelist.net/apiconfig (tipo "web"), con l'indirizzo di
  ritorno della funzione. Lo guido io. Il Client ID va in `config.js`/funzione (non è segreto); il Client Secret va
  solo nei segreti della funzione, inserito dall'utente nella dashboard di Supabase (mai in chat o nel repository).
- **Edge Function `mal`** (Deno, `verify_jwt` falso, controlli propri):
  - `start`: crea una richiesta (stato casuale, `code_verifier` PKCE "plain", segreto di attesa) e risponde con
    l'indirizzo di accesso MAL; in modalità "collega" richiede il token dell'utente Animeteca;
  - `callback`: scambia il codice con MAL, legge `users/@me` e `users/@me/animelist` (tutte le pagine), trova o crea
    l'utente Animeteca, salva il risultato nella richiesta e mostra una pagina "Fatto, torna ad Animeteca";
  - `status`: l'app chiede (con il segreto di attesa) se la richiesta è conclusa e riceve il modo per entrare
    (token monouso di Supabase) e la lista MAL ridotta (id, stato, episodi, voto, titolo, copertina); la richiesta
    poi si cancella. La lista resta in `mal_logins` al massimo 10 minuti; il token di MAL non si conserva mai
    ("Importa di nuovo" rifà l'accesso a MAL).
  - Indirizzo di ritorno da registrare su MAL: `https://neltgdazdgaocapgijbq.supabase.co/functions/v1/mal/callback`.
  - Gli utenti nuovi si creano con l'API admin di Supabase e un'email finta interna
    (`mal-<id>@mal.animeteca.invalid`, confermata); l'accesso avviene con un link monouso generato dall'API admin
    (`generate_link` → `token_hash`), che l'app verifica con `/auth/v1/verify`.
- **Perché l'app aspetta invece di ricevere il ritorno**: su iPhone un'app aggiunta alla Home apre i siti esterni in
  una finestra separata con dati separati; se MAL tornasse lì, l'accesso finirebbe nella finestra sbagliata. Così
  l'app apre MAL in una nuova finestra e intanto chiede ogni 2 secondi se è finito (fino a 5 minuti).
- **Database** (`supabase/mal.sql`):
  - `mal_links` (utente Animeteca, id MAL unico, nome MAL, data): ognuno vede solo il suo;
  - `mal_logins` (richieste in corso, scadono dopo 10 minuti): solo per la funzione.
- **App**: pulsante "Accedi con MyAnimeList", riga "MyAnimeList" nell'account, importazione unita alla lista come le
  altre modifiche (poi la sincronizzazione la porta sugli altri dispositivi).
- **Prove**: test Node della conversione MAL → lista (stati, voti, doppioni, dati dal database); prova nel browser
  dei pulsanti con funzione finta; prova vera con l'account MAL dell'utente.

## Non obiettivi

Scrivere su MAL o tenere le due liste sincronizzate (si potrà aggiungere dopo), manga, importare le note di MAL,
togliere il collegamento a MAL (si può fare dopo se serve).

## Da evitare

Doppi account per la stessa persona; sovrascrivere anime già in Animeteca; chiavi segrete nell'app o nel repository;
accesso che resta bloccato nella finestra di MAL.

## Scelte fatte da me (correggibili)

Mappa degli stati (On Hold → In corso, Dropped escluso), voto ÷ 2, "Importa di nuovo" aggiunge solo i nuovi,
attesa di 5 minuti, email interna finta per gli account creati con MAL.

## Rischi

- La pagina di accesso di MAL dentro l'app della Home su iPhone: se la finestra non si apre, il pulsante mostra
  l'indirizzo da aprire a mano.
- Regole di MAL: l'API è gratuita per usi non commerciali; un'app personale rientra.
- Il lavoro tocca Supabase (tabelle, funzione, segreto, eventuali impostazioni di Auth): lo faccio io con gli
  strumenti di Supabase, con il permesso dell'utente, come per le notifiche.
