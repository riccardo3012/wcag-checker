# WCAG Checker

Web app per verificare l'accessibilità di pagine e percorsi utente secondo **WCAG 2.2 o 2.1, livelli A e AA**,
con report in italiano o inglese, gestione dei casi di test e dashboard per QA Lead e Test Manager.

## Avvio

Requisiti: Node.js 18+.

```bash
npm install
npx playwright install chromium            # obbligatorio
npx playwright install firefox webkit      # facoltativo, per i test multi-browser
npm start                                  # http://localhost:3000
```

Per provare con il **sito dimostrativo incluso** (login con errore non annunciato e modale con focus errato):

```bash
npm run demo        # avvia permettendo gli indirizzi locali, poi apri http://localhost:3000/#/flows
```

Con Docker (include Chromium, Firefox e WebKit; i dati restano nel volume):

```bash
docker build -t wcag-checker .
docker run -p 3000:3000 -v wcag-data:/app/data wcag-checker
```

Con Docker e **PostgreSQL** (app + database già configurati):

```bash
docker compose up -d
```

Test automatici: `npm test` (pagina con errori noti, test di sicurezza e di accesso; solo sicurezza: `npm run test:security`).

## Accesso e utenti

L'app richiede l'accesso con nome utente e password.

- **Primo avvio:** se non ci sono utenti, nella console del server compare un **codice di configurazione**. Apri l'app: la schermata "Configurazione iniziale" chiede il codice e crea l'account amministratore. In alternativa (es. Docker/cloud) imposta `ADMIN_USERNAME` e `ADMIN_PASSWORD`: l'amministratore viene creato all'avvio.
- **Ruoli:** *Amministratore* (tutto + gestione utenti nella pagina **Utenti**), *Editor* (scansioni, salvataggi, casi di test, user flow), *Lettore* (consulta archivio, casi di test e dashboard e può fare scansioni, ma non salva né modifica).
- Ogni utente cambia nome e password dalla pagina **Il mio account** (clic sul proprio nome in alto). Cambiando ruolo, password o disattivando un utente le sue sessioni aperte vengono chiuse.
- **Password dimenticata** dell'amministratore: dalla cartella dell'app `npm run users -- reset <nome-utente>` stampa una nuova password. Altri comandi: `npm run users -- list`, `npm run users -- add <nome-utente> [admin|editor|viewer]`.

Le scansioni salvate e i casi di test registrano chi li ha creati o modificati.

## Database

I dati (scansioni salvate, casi di test, evidenze, user flow ed esecuzioni) sono in un database.

- **SQLite** (predefinito): nessuna installazione, un solo file `DATA_DIR/wcag-checker.db`. Adatto a un singolo server o all'uso in team piccoli.
- **PostgreSQL**: basta impostare `DATABASE_URL=postgres://utente:password@host:5432/nome`. Adatto a più utenti, più istanze dell'app o hosting cloud (es. un database gestito).

Le tabelle si creano da sole all'avvio. Le evidenze (immagini, PDF, video) sono salvate nel database, quindi un backup del database contiene tutto.
Se esistono dati salvati con le versioni precedenti (file JSON in `DATA_DIR`), vengono importati automaticamente al primo avvio; dopo il controllo i vecchi file si possono cancellare.

Backup: per SQLite copiare `wcag-checker.db` (a server fermo, oppure `sqlite3 wcag-checker.db ".backup copia.db"`); per PostgreSQL `pg_dump`.

## Funzioni

| Sezione | Cosa fa |
|---|---|
| **Scansione** | Analisi di un URL con axe-core: report per criterio, gravità o principio, grafici, ticket (Jira CSV, GitHub, Markdown), export PDF/JSON/CSV. |
| **Codice sorgente** | Per ogni elemento segnalato indica **file, riga e componente** da correggere (opzione "Risali al codice sorgente" della scansione): riga nell'HTML inviato dal server; per gli elementi creati da JavaScript lo stack che li ha creati riportato al file originale con le **source map** pubblicate; informazioni di sviluppo di React, Vue, Svelte e Angular; attributi dei plugin di build (code-inspector-plugin, vite-plugin-vue-inspector, react-dev-inspector, Sentry). In produzione con source map si ottiene almeno il file e la riga del componente. Con l'indirizzo dei file del repository i percorsi diventano link (Code Inspector, ticket, CSV). |
| **Livelli A / AA / AAA** | Sotto il campo dell'indirizzo tre caselle (Singola A, Doppia AA, Tripla AAA) scelgono i livelli da verificare; predefiniti A e AA, almeno uno obbligatorio. Con AAA: contrasto 7:1, link uguali con stessa destinazione, nessun aggiornamento automatico (axe-core), bersagli di almeno 44×44 px (2.5.5) e focus coperto anche solo in parte (2.4.12); gli altri criteri AAA sono nella verifica guidata. Le regole AAA sono contrassegnate nel report e i livelli compaiono nello standard del report e nel CSV. |
| **WCAG 2.2** | Standard selezionabile nella scansione (2.2 predefinito, 2.1 per EN 301 549 / linee guida AgID). Con la 2.2: dimensione dei bersagli 2.5.8 (axe-core), focus coperto da elementi fissi 2.4.11 (lo strumento porta il focus su ogni elemento), campi di accesso che bloccano l'incolla, password con autocomplete="off" e CAPTCHA nel login 3.3.8, elementi trascinabili da verificare 2.5.7. I criteri 3.2.6 e 3.3.7 sono nella verifica guidata. |
| **Documenti collegati** | I PDF linkati dalla pagina (fino a 10, max 20 MB) vengono scaricati e controllati: tag di struttura, lingua, titolo e sua visualizzazione, testo reale o solo immagini (scansioni), permessi per le tecnologie assistive. I problemi compaiono come regole sui link; Word, Excel, PowerPoint e OpenDocument sono segnalati da verificare a mano. |
| **Verifica guidata** | Scheda del report: i criteri dello standard uno alla volta, con passi da seguire, risultato automatico sulla pagina, esito (conforme / non conforme / non applicabile) e note. Gli esiti si salvano con la scansione nell'archivio, si esportano in CSV e nel PDF; un criterio non conforme diventa con un clic un caso di test fallito (e quindi un ticket). |
| **Code Inspector** | Per ogni elemento: selettore CSS, XPath, attributi ARIA, nome e ruolo accessibili calcolati, codice attuale e **codice corretto generato**, motivazione tecnica, link a W3C Understanding, How to Meet e Tecniche. |
| **Archivio** | Salvataggio delle scansioni (con progetto, release e note) sul server. |
| **Confronto** | Pre-fix / post-fix della **stessa pagina**: regole risolte, migliorate, peggiorate, nuove; elementi corretti e nuovi problemi. Ogni scansione salva il suo profilo (versione, livelli, opzioni, regole eseguite): si confrontano solo i controlli eseguiti in entrambe, gli altri risultano "Non verificata". |
| **Casi di test** | ID univoco (TC-0001…), criterio WCAG, precondizioni, step, risultato atteso ed effettivo, evidenze (file e note), ambiente, tester, data di esecuzione, gravità, difetto collegato, storico esecuzioni. Generazione automatica dai 50 criteri con step guidati. Export CSV. |
| **User flow** | Registratore su browser remoto: click (sull'immagine o per selettore), testo, tasti, scroll, navigazione e **checkpoint di scansione**. A ogni checkpoint oltre alle regole WCAG controlla: focus fuori dalla modale aperta (2.4.3), messaggi comparsi e non annunciati agli screen reader (4.1.3 / 3.3.1), scorrimento orizzontale a 320px (1.4.10). Flussi salvabili e rieseguibili. |
| **Multi-ambiente** | Chromium / Firefox / WebKit × desktop / smartphone / tablet, più zoom 200% e 400%, orizzontale/verticale, tema scuro, contrasto forzato, movimento ridotto. Confronto con l'ambiente di riferimento. |
| **Contrasto** | Verifica AA/AAA (4.5, 3, 7, 4.5) e 1.4.11, colore accessibile più vicino all'originale (testo o sfondo, calcolato in OKLCH), correzioni per i problemi dell'ultima scansione, export variabili CSS. |
| **Dashboard** | Per progetto e release: avanzamento esecuzione test, tasso di superamento, difetti aperti e critici, andamento difetti, confronto release, copertura dei 50 criteri, pagine con variazioni, regole più violate, test falliti, user flow. Dati dimostrativi caricabili e rimovibili. |

Interfaccia in italiano e inglese (pulsanti IT/EN), utilizzabile da smartphone.

## Configurazione (variabili d'ambiente)

| Variabile | Predefinito | Significato |
|---|---|---|
| `PORT` | 3000 | Porta HTTP |
| `DATA_DIR` | `./data` | Cartella del database SQLite (e dei vecchi file JSON da importare) |
| `DATABASE_URL` | – | Se impostata con `postgres://…` usa PostgreSQL invece di SQLite |
| `SQLITE_FILE` | `DATA_DIR/wcag-checker.db` | Percorso alternativo del file SQLite |
| `PGSSL` | 0 | `1` forza la connessione cifrata a PostgreSQL (anche `?sslmode=require` nell'URL) |
| `PG_POOL_SIZE` | 10 | Connessioni massime verso PostgreSQL |
| `MAX_CONCURRENT_SCANS` | 2 | Analisi contemporanee (le altre in coda) |
| `MAX_RECORDER_SESSIONS` | 3 | Registrazioni di user flow aperte contemporaneamente |
| `SCAN_TIMEOUT_MS` | 45000 | Tempo massimo di caricamento pagina |
| `ALLOW_PRIVATE_HOSTS` | 0 | `1` permette localhost e reti interne (sviluppo, intranet, sito demo) |
| `ENABLE_DEMO_SITE` | 1 | `0` disattiva il sito dimostrativo su `/demo-site/` |
| `SCAN_PROXY` | – | Proxy in uscita per i browser (usa anche `HTTPS_PROXY`) |
| `MAX_LINKED_DOCS` | 10 | PDF collegati analizzati per scansione (gli altri sono segnalati da verificare) |
| `MAX_LINKED_DOC_MB` | 20 | Dimensione massima di un PDF collegato da analizzare (il download si interrompe appena la supera) |
| `MAX_PDF_TEXT_PAGES` | 50 | Pagine di ogni PDF in cui si cerca testo estraibile (oltre: lettura parziale, nessun giudizio sull'intero documento) |
| `ADMIN_USERNAME`, `ADMIN_PASSWORD` | – | Se non ci sono utenti, crea all'avvio questo amministratore (invece del codice di configurazione) |
| `SETUP_CODE` | casuale | Codice di configurazione fisso per il primo avvio |
| `SESSION_DAYS` | 7 | Durata della sessione senza attività (giorni) |
| `TRUST_PROXY` | – | Dietro un proxy HTTPS (hosting cloud): `1` per riconoscere https e l'IP reale del client |
| `COOKIE_SECURE` | auto | `1` forza il cookie di sessione solo su HTTPS (automatico con `TRUST_PROXY` e https) |
| `LOGIN_MAX_ATTEMPTS` | 10 | Tentativi di accesso falliti in 15 minuti (per IP e per utente) prima del blocco temporaneo |

## Sicurezza

- **Accesso:** password salvate con scrypt; sessione in un cookie `HttpOnly`, `SameSite=Strict` (nel database solo l'impronta del token); richieste di modifica accettate solo dalla stessa origine; blocco temporaneo dopo troppi tentativi falliti. Per l'uso in rete pubblicare l'app dietro HTTPS.

- **Rete (SSRF):** con `ALLOW_PRIVATE_HOSTS=0` (predefinito) tutto il traffico dei browser passa da un proxy di controllo interno: per ogni connessione (pagina, redirect, immagini, script, fetch, WebSocket) il nome viene risolto e sono ammessi solo indirizzi pubblici; la connessione va all'indirizzo verificato. WebRTC fuori dal proxy è disattivato. Con un proxy aziendale (`SCAN_PROXY`) il nome verificato viene passato al proxy, che risolve di nuovo: la rete del proxy va protetta a sua volta.
- **Report salvati:** i report inviati all'archivio vengono ricostruiti con tipi e formati rigidi (anche in lettura), quindi non possono introdurre HTML nell'interfaccia.
- **Verifiche anti-bot:** la scansione si ferma se il sito mostra una schermata di verifica o un errore HTTP; un CAPTCHA dentro una pagina normale (es. modulo contatti) non blocca la scansione.

## Note e limiti

- I test automatici trovano circa il 30–40% dei problemi: per la conformità servono i casi di test manuali e la verifica guidata.
- Ogni scansione riguarda una sola pagina (scelta voluta: niente scansione di interi siti). I criteri che dipendono da più pagine (es. 3.2.3, 3.2.4, 3.2.6) sono nella verifica guidata.
- WCAG 2.4.11: vengono considerati gli elementi fissi o appiccicosi che coprono del tutto l'elemento con il focus; banner dei cookie e finestre non modali sono segnalati "da verificare".
- PDF: i controlli riguardano la struttura del file (tag, lingua, titolo, testo, permessi); la qualità dei tag e dei testi alternativi va verificata con PAC o Acrobat.
- I controlli sugli stati dinamici sono euristici: un messaggio senza parole tipiche di errore/stato può sfuggire, e i casi incerti sono segnalati come "da verificare".
- Reflow (1.4.10): lo scorrimento orizzontale è una violazione solo a 320px CSS (usa zoom 400% nel multi-ambiente); a larghezze maggiori, come lo smartphone a 390px, è segnalato come "da verificare".
- Il codice corretto è una proposta: i testi tra parentesi quadre sono segnaposto.
- Codice sorgente: senza source map raggiungibili e senza build di sviluppo, per gli elementi generati da JavaScript si ottiene solo il bundle compilato (o nessuna posizione). Per i risultati migliori scansionare l'ambiente di test/sviluppo o pubblicare le source map in quell'ambiente. Le source map vengono scaricate dal browser della scansione, con gli stessi controlli di rete delle pagine.
- Tutti gli utenti vedono gli stessi progetti: i ruoli limitano cosa si può modificare, non quali progetti si vedono.
- I valori digitati nei flussi (comprese le password) sono salvati in chiaro nel database: usare credenziali di test.
- I ticket non vengono creati via API: si esportano o si aprono già compilati su GitHub.
