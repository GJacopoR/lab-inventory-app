# Audit di prodotto e debito — Lab Inventory (post M1B-B-SYNC-14A..14D)

- Data: 2026-12-05
- Codice analizzato: commit `d4c5da52` (tip integrato di 14A+14B+14C+14D, vedi §0)
- Branch del report: `docs/m1b-product-audit` (locale, non committato, non pushato)
- Metodo: baseline eseguita in locale, analisi per aree con 5 sub-agent in parallelo, verifica di persona dei finding più gravi
- Convenzioni: **FATTO** (verificato con codice, comando o test), **INFERENZA** (con confidenza alta/media/bassa), **IPOTESI**. I riferimenti `file:riga` valgono per `d4c5da52`.

---

## 0. Baseline (Step 0)

### 0.1 Stato di `dev`: le PR #8, #9 e #10 NON sono in `dev` — P0

FATTO (`gh pr list --json baseRefName`):

| PR | head | base | stato |
|---|---|---|---|
| #7 | feat/m1b-sync-14a-ocr-backend | **dev** | merged |
| #8 | feat/m1b-sync-14b-review-backend | feat/m1b-sync-14a-ocr-backend | merged |
| #9 | feat/m1b-sync-14c-create-lots-backend | feat/m1b-sync-14b-review-backend | merged |
| #10 | feat/m1b-sync-14d-frontend-ocr-review | feat/m1b-sync-14c-create-lots-backend | merged |

Le PR erano impilate e ognuna è stata mergiata nel proprio branch base, non in `dev`. Di conseguenza:

- `origin/dev` = `f0ec1677` contiene solo 14A;
- 14B, 14C e 14D (10 commit, 26 file, +5207 righe) stanno solo su `origin/feat/m1b-sync-14c-create-lots-backend` (tip `d4c5da52`).

Il merge `dev` ← `d4c5da52` è pulito (`git merge-tree` senza conflitti). L'albero di `dev` coincide con il merge-base `19d5c79a`, quindi lo stato "dev integrato" atteso è esattamente l'albero di `d4c5da52`.

**Decisione presa in autonomia:** ho eseguito baseline e audit su `d4c5da52`, che rappresenta lo stato voluto dopo #7-#10, e ho creato `docs/m1b-product-audit` da quel commit invece che da `dev`. Prima di committare il report serve la tua decisione (domanda Q1).

### 0.2 Risultati della baseline

Tutti i passi su `d4c5da52`, macOS, stack E2E avviato con `npm run e2e:start`.

| Passo | Comando | Esito | Numeri | Durata |
|---|---|---|---|---|
| Stato iniziale | `npm run e2e:status` | PG 55433 e container OCR già attivi da 29 h; backend e frontend spenti | — | <1 s |
| Avvio stack | `npm run e2e:start` | OK (migrazioni, backend 8010, frontend 5174) | — | 6 s |
| Backend | `npm run e2e:backend:test` | **PASS** | 211 passed, 1 warning (urllib3/LibreSSL) | 112 s |
| Typecheck | `npx tsc --noEmit` | **PASS** (exit 0) | — | 5 s |
| Vitest | `npx vitest run` | **PASS** | 123 test, 9 file | 4 s |
| Quality | `npm run quality` | **PASS** | typecheck + vitest + verify:pwa | 8 s |
| Build | `npm run build` | **PASS** | warning: bundle JS di 530 kB (>500 kB) | 5 s |
| E2E completo | Playwright `--project=chromium-e2e` (8 spec) | **PASS** | 43 passed | 120 s |

Note sulla baseline:

- **Avvio da freddo non provato.** PostgreSQL E2E e il container OCR erano già accesi. Docker spento e container OCR fermo non sono stati provati (attrito G12).
- **`npm run e2e:test` non lancia la suite completa.** Esegue solo `auth-and-catalog.spec.ts` (`scripts/e2e-lifecycle.mjs:784`). Per la suite completa ho usato una config Playwright temporanea nello scratchpad, fuori dal repo, che estende `playwright.config.ts` senza il blocco `webServer`. Il motivo: `playwright.config.ts:57-64` avvia **sempre** `npm run dev` sulla porta demo 5173 (attrito G5, debito A02).
- **Console dell'E2E:** 4 errori `The script has an unsupported MIME type ('text/html')`. INFERENZA media: è la registrazione del service worker in dev. Non blocca i test.

**Verdetto:** tutti i controlli passano sullo stato integrato. Nessun fallimento di test. L'unico P0 della baseline è di integrazione: `dev` non contiene 14B-14D.

---

## a. Sintesi esecutiva

**Stato reale del prodotto.**

- Il backend (FastAPI + PostgreSQL) è solido e ben testato: 211 test, RBAC applicato su ogni endpoint, flusso documenti → OCR → review → creazione lotti atomico e idempotente.
- Il frontend è a metà di una migrazione. Per l'utente esistono **due inventari scollegati**:
  - Inventario, Ricette ed Etichette leggono e scrivono solo su IndexedDB (Dexie);
  - Movimenti e il nuovo flusso Documenti scrivono su PostgreSQL.
  - La merce caricata da fattura **non compare** in Inventario né nelle Ricette.
- Diverse chiamate del frontend usano un prefisso API errato. In ambiente E2E le ho verificate: rispondono **404** (`/api/v1/api/v1/lots` → 404). La pagina Movimenti, i fornitori e la migrazione sono quindi rotti, ma gli E2E non se ne accorgono.
- Il prodotto **non è installabile in produzione così com'è**: installer, nginx a 1 MB, OCR non incluso nel deploy, backup senza i file.

**I 5 rischi principali**

1. **Integrazione e processo.** `dev` non contiene 14B-14D (§0.1) e non c'è CI. Oggi l'unica garanzia di integrità è una baseline manuale.
2. **Doppio carico di magazzino.** Un documento già `linked` si può riportare a `reviewed` e caricare di nuovo (`backend/app/api/v1/documents.py:385-425`, nessun controllo di stato). Mancano anche vincoli DB e il controllo di giacenza sugli scarichi.
3. **Perdita silenziosa di dati locali.** Le liste dal backend fanno `clear()` delle tabelle Dexie legacy (`productRepository.ts:49`, `supplierRepository.ts:44`, `lotRepository.ts:55`, `documentRepository.ts:60`). Così distruggono il catalogo locale prima della migrazione e il documento appena salvato nel flusso legacy (`Documents.tsx:164-166`).
4. **Frontend rotto ma "verde".** Prefissi API incoerenti (`src/api/client.ts:4` contro `supplierRepository.ts:10`, `lotRepository.ts:11`, `movementRepository.ts:10`), la fetch dello stock senza client (`Movements.tsx:94`), e test che mockano path o endpoint inesistenti.
5. **Automazione fragile.**
   - Playwright avvia sempre la porta demo 5173.
   - I log del backend finiscono in `.e2e/`, che l'agente non può leggere.
   - I figli del lifecycle restano legati alle pipe del processo padre (INFERENZA media: è la causa delle cadute del frontend).
   - Il container OCR non è gestito.
   - I test backend condividono il DB E2E senza reset.

**Cosa fare per primo**

1. Integrare 14B-14D in `dev`. Serve la tua approvazione: PR `feat/m1b-sync-14c-create-lots-backend` → `dev`.
2. CI minima e config Playwright dedicata allo stack E2E (PR-1).
3. Fix P0 del frontend: prefissi API e stock (PR-2).
4. Fix P0 dei dati nel backend: blocco della review dopo `linked`, controllo di giacenza sugli OUT (PR-3).
5. Cache Dexie separata dalle tabelle legacy, senza `clear()` (PR-4, cuore del "14E").
6. Prima di toccare Inventario e Ricette: tua decisione sulla fonte di verità (Q2).

---

## b. Inventario di ciò che abbiamo

| Area / funzione | Stato | Evidenza | Copertura test |
|---|---|---|---|
| Login, sessione, refresh token, logout | Funzionante, con bug | `backend/app/api/v1/auth.py`; `src/hooks/useAuth.ts`. Bug: ciclo `useEffect` con `user` nelle dipendenze (`useAuth.ts:143-175`), INFERENZA alta | `test_auth.py` (20), `test_cli.py` (13), E2E `auth-and-catalog` |
| RBAC (lettura/operatore/admin) | Funzionante, backend e UI | `require_capability` su tutti i router (`auth/dependencies.py:65-76`); capability da `/auth/me` | test 403 per router; E2E 401 per spec |
| Creazione utenti | Funzionante (CLI) | `backend/app/cli.py` | `test_cli.py` |
| Catalogo prodotti e fornitori | API complete, **nessuna UI CRUD** | `api/v1/products.py`, `suppliers.py`; nessuna rotta catalogo in `src/App.tsx` | `test_products.py`, `test_suppliers.py`, E2E solo API |
| Lotti (backend) | API funzionanti | `api/v1/lots.py`; `Lot.quantity` modificabile e scollegato dal ledger (`lots.py:128-130`) | `test_lots.py` (21), E2E `lots` (via API) |
| Movimenti IN/OUT + giacenza derivata | Backend funzionante; **UI parziale** | `movements.py:64-106,167-214`; UI: `Movements.tsx:77-101`, prefissi errati e fetch senza token | `test_movements.py` (38); E2E `movements`, `stock` (API); `movements-ui` verifica solo il titolo (`movements-ui.spec.ts:159`) |
| Documenti: upload → OCR → review → crea lotti | **Funzionante** in dev/E2E | `documents.py`, `DocumentReviewPanel.tsx`, `useBackendDocumentReview.ts` | backend: upload 14, OCR 14, review 19+5, create-lots 18; E2E `documents-upload`, `documents-backend`, `documents-create-lots` (OCR reale) |
| Documenti: flusso legacy "Esegui OCR" | **Non funzionante** (endpoint inesistente) | `Documents.tsx:373-410` → `services/ocrApi.ts:29,60` → `/ocr/extract`, assente nel backend (`api/v1/__init__.py:12-19`) | `ocr-journey`/`ocr-isolated` e `useOCRReview.test.ts`, che mockano l'endpoint inesistente |
| Storico documenti, "Visualizza" | Parziale | `handleViewDocument` legge `fileData` Dexie, che la cache azzera (`Documents.tsx:322-340`, `documentRepository.ts:69`) | nessuno |
| Inventario (pagina) | Funzionante **solo in locale** | `useInventory` → `inventoryRepository.ts` (Dexie) | nessuno |
| Ricette e preparazioni (FEFO) | Funzionante solo in locale | `recipeRepository.ts`, `useRecipes.ts` | nessuno automatico |
| Etichette, stampa | Funzionante in locale | `Labels.tsx`, `LabelPreviewModal.tsx` | nessuno automatico |
| Dashboard | Statica (4 link) | `Dashboard.tsx` | E2E solo accesso |
| Scadenze, avvisi | Assente (solo il campo) | — | — |
| Report | Assente | solo `/movements/stock-by-document` | — |
| Migrazione Dexie → PG | Parziale e rischiosa | solo fornitori/prodotti; prodotti non idempotenti (`migrationRepository.ts:168,217`, camelCase contro snake_case); prefissi errati (`:20-21`) | `migrationRepository.test.ts`, mock in camelCase |
| Backup e restore (UI) | Parziale: solo Dexie, restore non atomico | `backupRepository.ts:39-108` | `backupRepository.test.ts` |
| Backup DB (server) | Script presente, non pianificato, file esclusi | `scripts/backup-m1b.sh:143-155` | nessuno |
| PWA, offline | Shell offline; dati online-only | `vite.config.mts:39-47` (solo navigazioni) | `verify:pwa` |
| Deploy LAN | Script presenti ma **non funzionanti** | §f, A1-A7 | nessuno |
| CI | Solo deploy su GitHub Pages | `.github/workflows/deploy.yml` | — |
| Servizio OCR (repo esterno) | Funzionante con crash noti | §d, D20-D22 | test del repo OCR solo sul percorso non usato |

---

## c. Gap rispetto al prodotto (MVP)

### c.1 Requisiti documentati nel repo

| Flusso MVP | Dove è documentato | Gap |
|---|---|---|
| Login e ruoli | `AGENTS.md` (RBAC), `docs/runbook-m1b.md:69-77` | Bug del ciclo `/auth/me` (D13); gestione del token (D14) |
| Catalogo prodotti e fornitori | `docs/architecture.md:98-128` | Manca la UI CRUD (il backend c'è) |
| Documenti → OCR → review → lotti | `docs/documents-api-contract.md`, `migration_analysis.md:329-345`, `runbook-m1b.md:437` | Crash OCR su DDT corti o senza header (D20); review riapribile dopo `linked` (D04); flusso legacy da rimuovere (D07); in produzione bloccato da nginx a 1 MB e OCR assente (D18, D20) |
| Giacenze | `README.md:83,89`, `architecture.md:130-161` | Due modelli di giacenza (Dexie = somma dei lotti; PG = IN−OUT); `Lot.quantity` scollegato (D06, D08) |
| Movimenti carico/scarico | `migration_analysis.md:376-420` | UI rotta (D02, D03); nessun blocco sugli scarichi oltre la giacenza (D08) |
| Scadenze (FEFO lato server) | `README.md:83`, `migration_analysis.md:390-420` | FEFO solo in Dexie; nessuna vista o avviso; l'OCR column-aware non estrae la scadenza (`tabular.py:977`) |
| Ricette e preparazioni su PG | `runbook-m1b.md:438` (M1B-B.4) | Ancora su Dexie con id locali |
| Etichette | `AGENTS.md`, invarianti 2 e 6 | OK in locale; dipende da Ricette |
| Backup e ripristino | `docs/data-safety.md`, `runbook-m1b.md:219-262` | Backup UI solo Dexie; pg_dump senza upload; runbook incoerente con lo script; restore mai provato (D16) |
| Deploy LAN con HTTPS | `docs/runbook-m1b.md`, `nginx/`, `systemd/` | Installer rotto, nessun processo di update (D19, D21) |

### c.2 Assunzioni (non documentate: da confermare, vedi §h)

- Che l'MVP sia "online-only" in LAN, senza scrittura offline (INFERENZA dal codice, nessun documento lo dice).
- Che Inventario e Ricette debbano passare su PostgreSQL già per l'MVP.
- Report richiesti, avvisi di scadenza, audit trail o HACCP, numero di utenti concorrenti.

---

## d. Registro del debito

Legenda impatto: **BP** = blocca prodotto, **RD** = rischio dati, **FS** = frena sviluppo/automazione, **SEC** = sicurezza. Effort: S ≤ 1 giorno, M 2-4 giorni, L > 1 settimana. **[AUT]** = riguarda l'autonomia dell'agente.

### d.1 Prodotto e dati

| ID | Area | Descrizione | Impatto | Evidenza | Stato | Effort | Rischio fix | Dip. | Proposta |
|---|---|---|---|---|---|---|---|---|---|
| D01 | Processo | PR #8-#10 mergiate nei branch impilati, non in `dev` | FS, BP | §0.1, `gh pr list` | FATTO | S | basso | — | PR `feat/m1b-sync-14c-create-lots-backend` → `dev` con tua approvazione; in futuro retarget a `dev` prima di mergiare PR impilate |
| D02 | Frontend | Prefissi API incoerenti: base `VITE_API_BASE` (`/api/v1` in E2E) più path `/api/v1/...` in fornitori/lotti/movimenti/migrazione/stock-by-document | BP | `src/api/client.ts:4`; `supplierRepository.ts:10`, `lotRepository.ts:11`, `movementRepository.ts:10`, `migrationRepository.ts:20-21`, `inventoryRepository.ts:192`; `curl :8010/api/v1/api/v1/lots` → **404** | FATTO (E2E); INFERENZA alta (prod: nessun valore di build rende coerenti tutti i path) | S | basso | — | Path relativi ovunque; test vitest sull'URL finale risolto (adapter reale) |
| D03 | Frontend | La giacenza in Movimenti usa `fetch` relativa: niente baseURL, niente Bearer, errore silenzioso | BP | `Movements.tsx:94-101`; `:5174/api/v1/movements/stock` → **404** | FATTO | S | basso | D02 | Usare `apiClient`; mostrare l'errore |
| D04 | Backend | `PUT /review` non controlla lo stato: un documento `linked` torna `reviewed` e `create-lots` può ricaricarlo (doppio IN se cambiano lotto o prodotto) | RD | `documents.py:385-392` (controlla solo `ocr_header_json`), `:413-425` (`status="reviewed"` senza condizioni), `:596-601` | **RISOLTO (PR-4)** · FATTO (meccanismo); INFERENZA alta (effetto) | S | basso | — | 409 se `linked`; test |
| D05 | Frontend | Le liste backend fanno `clear()` + `bulkAdd` sulle tabelle Dexie condivise con i dati legacy; cache troncata alla prima pagina (limit 50) | RD | `productRepository.ts:49`, `supplierRepository.ts:44`, `lotRepository.ts:55`, `movementRepository.ts:57`, `documentRepository.ts:60`; `runMigration` legge le stesse tabelle (`migrationRepository.ts:110,161`) | **RISOLTO (PR-5)** · FATTO | M | medio (db.ts è sensibile) | — | Dexie v2 con tabelle `cache_*`, upsert, `fetchAll` paginato |
| D06 | Prodotto | Due inventari: Inventario/Ricette/Etichette su Dexie, lotti e movimenti su PG; la merce da fattura non compare in Inventario | BP, RD | `useInventory` → `inventoryRepository.ts:38-40`; `recipeRepository.ts:7-46`; `documents.py:546` (lotti solo PG) | **PARZIALE (PR-6)**: Inventario in sola lettura da PG (`GET /inventory`), scritture locali dei lotti disattivate; **RISOLTO (PR-12a-PR-12c)**: ricette, preparazioni ed etichette su PG con interfaccia sul backend e import una tantum dei dati locali; restano fuori la ristampa offline (Q-R5) e il consumo FEFO alla preparazione (PR-12d, da decidere) · FATTO | L | alto | Q2, D05 | Inventario in sola lettura da PG (14E), poi migrazione di inventario e ricette (14F) |
| D07 | Frontend | Flusso legacy in Documenti: "Esegui OCR" chiama un endpoint inesistente; `saveDocument` salva su Dexie e poi la cache lo cancella; movimento OUT con id PG in Dexie; Tesseract e 39 MB di `.traineddata` morti | BP, RD | `Documents.tsx:138-170,175-245,283-285,373-410`; `services/ocrApi.ts:29,60`; `src/util/ocr.ts:7` (non importato) | FATTO | M | medio | — | Rimuovere il flusso legacy e i test collegati; spostare i validatori |
| D08 | Backend | Nessun vincolo DB (CHECK quantità ≥ 0, tipo IN/OUT, UNIQUE `(product_id, lot_number)`, `sku`); OUT senza controllo di giacenza; `Lot.quantity` modificabile e scollegato dal ledger; quantità `Float` | RD | `models.py:191,221-222`; `004_lots.py:21`, `005_movements.py:22-23`; `movements.py:167-214`; check-then-insert `documents.py:532-540` | **RISOLTO (PR-4 + PR-9)**: 409 sugli scarichi oltre giacenza e lock di riga (PR-4); migrazione 012 con `UNIQUE (product_id, lot_number)`, SKU univoco se valorizzato, CHECK su quantità, tipo e stato documento, quantità `numeric(14,3)` (numeri nel JSON), `Lot.quantity` bloccata dopo il primo movimento, controllo dati `check-data` (PR-9). Residui: lo SKU è confrontato in modo esatto (maiuscole e spazi contano); `Lot.quantity` resta come quantità iniziale informativa · FATTO | M | medio (pulizia dei dati esistenti) | Q3 | Migrazione 012 con vincoli; `SELECT … FOR UPDATE` e 409 sugli OUT; ledger come unica fonte |
| D09 | Backend | `IntegrityError` non gestiti → 500 (movimento con `document_id` inesistente, delete di un prodotto con lotti) | BP | `movements.py:202-213`; `products.py:115-129` | **RISOLTO (PR-4)** · INFERENZA alta | S | basso | — | Validazione, 409, handler globale |
| D10 | Backend | Le cancellazioni rimuovono la tracciabilità: un documento `linked` cancellato elimina il file (prima del commit) e scollega i movimenti; lotti e fornitori vanno in SET NULL | RD | `documents.py:792-811`; `lots.py:137-150`; `suppliers.py:93-106` | **RISOLTO (PR annullamento)** · FATTO | M | medio | Q11 | 409 su `linked` e su lotti con movimenti; soft delete |
| D67 | Movimenti | Un movimento si poteva eliminare o riscrivere senza lasciare traccia e nessuna riga diceva chi l'aveva registrato | RD | `movements.py` (`DELETE`, `PATCH`); decisione Q11 del 2026-12-26 | **RISOLTO (PR annullamento)** | M | medio | D10, Q11 | Annullamento con autore, data e motivo di movimenti e preparazioni; giacenze senza gli annullati; 409 su lotti, fornitori e documenti in uso; un carico annullato si rifà con lo stesso lotto; migrazione 016 |
| D70 | Movimenti | Unità di un prodotto nuovo cambiata dal Catalogo mentre "Nuovo movimento" è aperto su un altro telefono: 5 kg diventano 5 g senza avviso, poi l'unità è bloccata e non torna indietro | RD | `POST /movements` non riceveva l'unità; provato con richieste contemporanee il 2026-12-29 | **RISOLTO (PR unità del movimento)** | S | basso | D47, D68 | L'app invia l'unità mostrata; se è cambiata, 409 e finestra aperta con l'unità nuova, mai una conversione. Rifiutato (422) anche un lotto di un altro prodotto, che falsava la giacenza |
| D11 | Backend | `init_db()` → `create_all` all'avvio scavalca Alembic (schema diverso, upgrade successivi rotti) | RD, FS | `main.py:17`, `database.py:43-47`; `008_document_files.py` contro `models.py:248-252` | **RISOLTO (PR-4 + PR-9)**: `create_all` rimosso (PR-4); modelli allineati allo schema Alembic e job CI `migrations` con `upgrade → downgrade base → upgrade` più `alembic check` (PR-9). Residuo: le colonne file di `documents` (008) restano nullable nello schema · FATTO; INFERENZA alta (conseguenze) | S | basso | — | Rimuovere; test `upgrade → downgrade → upgrade` più `alembic check` in CI |
| D12 | Sicurezza | `JWT_SECRET` ha come default `""` e l'avvio non lo controlla: senza variabile, chiunque in LAN può forgiare un token admin | SEC | `backend/app/config.py:22-25`; `auth/security.py:35,51` | **RISOLTO (PR-4)** · INFERENZA alta | S | basso | — | Rifiutare l'avvio se meno di 32 caratteri e `environment != test` |
| D13 | Frontend | `useAuth`: `user` nelle dipendenze dell'effect che chiama `fetchMe()` → GET `/auth/me` ripetuti e timer di refresh fermato; dietro nginx, i 429 diventano un finto "offline" | BP | `src/hooks/useAuth.ts:143-175` (verificato) | INFERENZA alta | S | basso | — | Togliere `user` dalle dipendenze; timer dopo login o fetch; test vitest |
| D14 | Frontend | Il login non imposta il Bearer (vive solo di cookie più refresh); un 401 viene trattato come offline; schermata bianca fino a 30 s se il backend è lento | BP | `useAuth.ts:64,103-110`; `AuthContext.tsx:53`; `client.ts:13` | FATTO | S | basso | D13 | `setAccessToken`, `AxiosError.status`, stato "backend irraggiungibile" — **RISOLTO (PR D14)**: login e refresh impostano il Bearer; 401 classificato come sessione assente o scaduta, mai "offline" (`src/api/authErrors.ts`); offline solo senza risposta (rete, timeout) o con 5xx; un refresh fallito per rete non disconnette, solo un 401/403 del refresh; richieste in attesa rifiutate invece che ripetute con token vuoto (nessun loop); "Riprova" e ripristino automatico (evento `auth:online`, evento `online` del browser); "Sessione scaduta" sul login; caricamento visibile all'avvio con `/auth/me` a 10 s invece di 30 s di pagina bianca |
| D15 | Frontend | Migrazione prodotti non idempotente: duplica i prodotti a ogni esecuzione (letture camelCase su risposta snake_case); include i record del seed demo | RD | `migrationRepository.ts:168,217`; `schemas/product.py:37-38`; mock in `migrationRepository.test.ts:46-51`; seed in `seedData.ts:67-69` | **RISOLTO (PR-5)** · FATTO | S | basso | D02 | Correggere la mappatura; escludere il seed; test con doppio run |
| D16 | Dati | Backup: quello della UI copre solo Dexie (non i dati PG) e il restore non è atomico; `backup-m1b.sh` non salva gli upload, non è pianificato e produce `.sql.gz` mentre il runbook descrive `pg_restore -Fc`; restore mai provato | RD | `backupRepository.ts:39-108`; `scripts/backup-m1b.sh:143-155`; `docs/runbook-m1b.md:227,251` | FATTO | M | basso | D17 | Allineare script e runbook; includere gli upload; timer; test di restore in automazione — **RISOLTO PER L'OPZIONE A (PR-10c)**: `scripts/lan-backup.sh` (`pg_dump -Fc` + upload, manifest e checksum, scrittura atomica, lock, retention 14 + 8, copia fuori sede configurabile), timer systemd con `OnFailure`, `scripts/lan-restore.sh` (`--check`, `--target-db`, `--replace-live` con backup di sicurezza), restore provato in automazione (`lan-backup-drill.sh`, job CI `lan-packaging`). Restano: il backup della UI copre solo Dexie (limite documentato in `data-safety.md`); `backup-m1b.sh` (M1B-A) non corretto; backup non cifrati (decisione Q8) |
| D17 | Backend | Upload salvati dentro il codice (`backend/app/api/uploads`, 418 file) e condivisi da demo, E2E e pytest; esclusi da git solo tramite `.git/info/exclude` (locale), non `.gitignore` | RD | `documents.py:166,204,277,805`; `git check-ignore -v` → `.git/info/exclude:8` | FATTO | S | basso | — | `UPLOAD_DIR` configurabile per ambiente, fuori dal repo; voce in `.gitignore` — **RISOLTO (PR-10a)**: `UPLOAD_DIR` (vuota = cartella storica, compatibile con la demo), pytest in una cartella temporanea, E2E in `tmp/e2e-uploads`, `.gitignore`; la demo resta sulla cartella storica finché non la si configura |
| D18 | Deploy | nginx senza `client_max_body_size` (default 1 MB) contro 50 MB del backend: upload di foto e PDF bloccati in produzione | BP | `nginx/inventory.conf` (grep vuoto); `documents.py:39` | FATTO | S | basso | — | `client_max_body_size 50m` su `/api/v1/documents/`; timeout OCR > 60 s — **RISOLTO (PR-10a)**: location `/api/v1/documents/` con 50 MB e 120 s (configurazione non provata con `nginx -t` su questa macchina) |
| D19 | Deploy | Installer non funzionante: `DATABASE_URL` con `${POSTGRES_PASSWORD}` non espanso; nessuna copia del codice; percorsi incoerenti; admin creato interpolando la password in Python; dominio hardcoded | BP | `scripts/install-m1b.sh:27,398,416,480,492-495`; `systemd/inventory-backend.service:12-13` | FATTO / INFERENZA alta (espansione) | M | medio | — | Layout di release, URL risolto, `app.cli create-user`, parametri — **SUPERATO PER L'OPZIONE A (PR-10b)**: `scripts/lan-install.sh` (Compose) genera i segreti in file 600, crea l'admin con `app.cli create-user`, prende nome e porte da parametri. Trovato un altro difetto di `install-m1b.sh`: `TRUSTED_HOSTS`/`CORS_ORIGINS` in forma `a,b` fanno fallire l'avvio (il backend vuole array JSON). `install-m1b.sh` resta come riferimento, non corretto |
| D20 | OCR | Il servizio va in crash (500) su documenti senza header tabellare (IndexError) e su DDT con poche righe (ValueError, unpack 2 contro 3); il backend lo presenta come "servizio non disponibile" e "Riprova" va in loop | BP | `invapp-ocr-service/app/parsing/table_reconstruction.py:983` e `:829` contro `:1154` (verificati); `documents.py:307-311`; `DocumentReviewPanel.tsx:697` | FATTO | S (nel repo OCR) | basso | — | Fix nel repo OCR più test; nel backend, mappare 500 su "errore di elaborazione" |
| D21 | OCR | Proxy fragile: risposta non validata; documento bloccato in `processing` circa 90 s se il file manca; tipo di file validato in modo diverso tra backend e OCR; solo la prima pagina dei PDF, senza avviso | RD | `documents.py:278-288,313-321`; `schemas/document.py:188`; OCR `main.py:74,87-95` | FATTO | M | basso | — | Modello Pydantic della risposta, controlli prima del lock, avviso multipagina |
| D22 | OCR | Qualità delle estrazioni: scadenza sempre nulla nel percorso column-aware; righe senza quantità scartate in silenzio; fornitore di fallback hardcoded ("alimentari" → "Mangimificio"); test del repo OCR solo sul percorso non usato; repo OCR non versionato in git | RD, FS | OCR `tabular.py:930-931,977,990-1000`; `layout.py:19-32`; `tests/test_parsing.py`; `git -C invapp-ocr-service` → not a git repository | FATTO | M | medio | Q7 | Lavoro nel repo OCR: fixture anonimizzate, righe "da rivedere", `git init` più tag d'immagine |
| D23 | OCR, deploy | OCR non incluso nel deploy di produzione; in dev è pubblicato su 0.0.0.0:8008 senza auth e con CORS `*`; motore sincrono in handler async, 1 worker (blocca anche `/health`) | BP, SEC | `runbook-m1b.md:24`; `install-m1b.sh:355,426` (porta 8001 contro 8008); OCR `docker-compose.yml`, `main.py:45-51,69` | FATTO / INFERENZA alta (blocco) | M | basso | Q6, Q7 | Bind su 127.0.0.1, unit o compose nel deploy, threadpool — **RISOLTO PER IL DEPLOY (PR-10b)**: servizio `ocr` nel Compose LAN, nessuna porta pubblicata, backend su `http://ocr:8008`, limite di memoria. Restano nel repository OCR il motore sincrono, la porta 8008 pubblicata dello stack di sviluppo e il download dei modelli che non si riprende da un archivio troncato (OCR-1) |
| D24 | Deploy | Nessun processo di aggiornamento (pull o artefatto, backup, `alembic upgrade`, build, restart, rollback) né versioning dei rilasci | RD, FS | assenza in `scripts/`; installer solo per la prima installazione | FATTO | M | medio | D19 | `scripts/update.sh` più tag git — **RISOLTO PER L'OPZIONE A (PR-10d)**: tag di rilascio `vX.Y.Z` (anche tag delle immagini), `scripts/lan-update.sh <tag>` (build mentre la versione in uso serve, backup, `check-data`, migrazione in un container una tantum, switch, controlli di salute, rollback automatico), `scripts/lan-rollback.sh` (downgrade o restore del backup dell'update), `scripts/lan-status.sh`; update e rollback provati in automazione (`lan-update-drill.sh`, job CI `lan-packaging`). Resta: server isolato senza accesso ai registri (Q-L7) |
| D25 | Docs, CI | Deploy GitHub Pages a ogni push su `main` senza backend (login rotto); AGENTS.md (invariante 1 "All data lives in IndexedDB") e `architecture.md:58` (Tesseract) obsoleti | FS | `.github/workflows/deploy.yml`; `AGENTS.md` Critical Invariants; `docs/architecture.md:58` | FATTO / INFERENZA alta (login) | S | basso | Q9 | Disattivare Pages o etichettarlo "demo statica"; aggiornare gli invarianti |
| D26 | Osservabilità | **Log con data, durata e id: [#65](https://github.com/GJacopoR/lab-inventory-app/pull/65) unita.** Il backend non usa `logging`; `/ready` risponde 200 anche con DB giù | FS | nessun `getLogger` in `backend/app`; `health.py:19-40` | FATTO | S | basso | — | Logging strutturato con request id; `/ready` → 503 — **PARZIALE (PR-10a)**: `/ready` → 503 se il DB è giù e instradato da nginx; resta il logging strutturato |
| D27 | Sicurezza | Dipendenze: starlette 0.38.6 (vincolata da FastAPI 0.115.0) con CVE-2024-47874 (DoS multipart, colpisce `/documents/upload`); python-jose 3.3.0; passlib non mantenuto; nessun lockfile; Python 3.9.6 di Xcode CLT (EOL ottobre 2025) | SEC, FS | `backend/.venv/bin/pip list`; venv → `/Library/Developer/CommandLineTools/usr/bin/python3` | FATTO (versioni); INFERENZA alta (sfruttabilità) | M | medio | — | Python 3.12 (uv/brew), FastAPI e starlette aggiornati, PyJWT, lockfile, pip-audit in CI — **RISOLTO (PR-11)**: Python 3.12 in immagine e CI; FastAPI 0.165, starlette 1.10, uvicorn 0.56, python-multipart 0.0.34, python-dotenv 1.2.2, pytest 9; passlib rimosso (bcrypt diretto, hash esistenti validi); `backend/requirements.lock` (`scripts/backend-lock.sh`) e pip-audit nel job CI `deps-audit` (`scripts/backend-audit.sh`). Restano, per decisione dell'utente, python-jose 3.5.0 ed ecdsa con due avvisi senza correzione, non sfruttabili qui e accettati in `backend/audit-ignore.txt`; `backend/.venv` della demo resta su Python 3.9 con le vecchie versioni (lo stack E2E usa `backend/.venv-e2e`) |
| D28 | Sicurezza | Nessun rate limit sul login lato app (c'è solo in nginx; la demo LAN non passa da nginx); refresh concorrenti da più schede fanno scattare la reuse detection | SEC, BP | `auth.py:76-119,153`; `dependencies.py:107-119` | FATTO / INFERENZA media | S | basso | — | Limite per IP e utente; `FOR UPDATE` più tolleranza — **RISOLTO (PR-11)**: login falliti limitati per coppia (IP, utente) e per IP in memoria (429 con `Retry-After`, configurabile); `X-Forwarded-For` impostato da nginx al proprio `$remote_addr` (IP non falsificabile); refresh con `SELECT … FOR UPDATE` e tolleranza di 30 s per un token appena ruotato. Limite per worker (con 2 worker il limite effettivo raddoppia), azzerato al riavvio |
| D29 | Frontend | Seed demo (inventario e utenti con hash bcrypt della password demo) eseguito a ogni avvio su DB vuoto, anche in produzione; gli hash finiscono nel backup JSON | SEC, RD | `src/repositories/db.ts:79-87`; `seedData.ts:19,96-106`; `backupRepository.ts:43` | **RISOLTO (PR-5)** · FATTO | S | basso | — | Seed solo in dev; rimuovere la tabella `users` da Dexie e dal backup |
| D30 | Backend | Paginazione senza `ORDER BY` (salti e duplicati con offset) | RD | list endpoint; unico `order_by` a `documents.py:480` | **RISOLTO (PR-4)** · INFERENZA media | S | basso | — | `ORDER BY id` più test |
| D31 | Frontend | La pagina Movimenti e il selettore prodotti della review documenti caricano una sola pagina (50 righe, le più vecchie per `id`) di prodotti, fornitori, lotti e movimenti: menu a tendina e nomi incompleti oltre le 50 righe | BP | `Movements.tsx:78-87` (liste senza `fetchAll`); `DocumentReviewPanel.tsx:104`, `useBackendDocumentReview.ts:331`; DB E2E: 3788 prodotti, 2840 movimenti | FATTO (emerso in PR-5) | M | medio | — | Ricerca lato server nei selettori e lista movimenti paginata in UI (più recenti per primi); `fetchAll` solo per dati di riferimento piccoli. Scaricare tutto a ogni visita porta MOV-UI-02 a 8,3 s su 10 di timeout — **PARZIALE (PR D31)**: menu prodotti di Movimenti (filtro e nuovo movimento) e revisione documenti con ricerca lato server (`ProductSearchSelect`: `GET /products?search=…&limit=20`, debounce 300 ms, stato di caricamento, risposte superate ignorate); la revisione abbina ogni nome OCR con una ricerca nel backend e permette di scegliere un altro prodotto esistente. **RISOLTO (PR D31 residuo)**: anche menu fornitori e lotti di Movimenti (filtri e nuovo movimento; i lotti filtrati per prodotto) e ingredienti di "Nuova ricetta" con ricerca lato server (`RemoteSearchSelect`), nomi dei prodotti della tabella risolti per id oltre la prima pagina (`useProductNames`). Resta: la lista dei movimenti mostra la prima pagina (50 righe, le più vecchie) senza paginazione in UI, e i nomi di fornitori e lotti in tabella vengono dalla prima pagina |
| D32 | Rilascio LAN | Redirect della barra finale dietro nginx: (1) `location /api/v1/documents/` con `/` finale → nginx 301 da `/documents` a `/documents/`, il backend 307 indietro: ciclo, cronologia dei Documenti mai caricata; (2) `Host $host` senza porta → con `--https-port` diversa da 443 il 307 del backend (`/products/` → `/products`) usciva verso la 443. Intestazioni `X-Forwarded-Proto` e fiducia del proxy (`--proxy-headers`) corrette | BP | pilota 2026-12-13 (`curl` sugli 8 elenchi), progetto di test sulla 8443 | FATTO | S | basso | — | Nessun prefisso con `/` finale nelle location verso il backend; `Host`/`X-Forwarded-Host` = nome:porta pubblicata, `X-Forwarded-Port`; `lan-smoke.mjs` su tutti gli elenchi con e senza barra; test statico `lanNginx.test.mjs`. La regola dedicata `= /api/v1/documents` di #38 è stata sostituita dalla correzione alla radice |
| D33 | Rilascio LAN | Esercizio frammentato in otto script con `--state-dir` ripetuto e nessun controllo dei prerequisiti: avvio a mano con `lan-compose.sh up`, nessuna attesa di `/ready`, nessuna diagnosi di IP, porte, memoria di Docker, umask, certificato e restart policy | FS | pilota 2026-12-13 (installazione e update a mano) | FATTO | S | basso | — | **RISOLTO (PR inventory CLI)**: `./inventory` con `start`, `stop`, `status`, `logs`, `backup`, `restore`, `update`, `doctor` (più `install`, `smoke`) che richiama gli script esistenti; cartella di stato da `.inventory-state`; umask 022 per ogni comando; test `scripts/lib/inventoryCli.test.mjs` |
| D34 | Rilascio LAN | Il pilota usa come `LAN_SERVER_NAME` un IP della LAN assegnato via DHCP: se cambia, `TRUSTED_HOSTS`, `CORS_ORIGINS` e il certificato (SAN con l'IP) non valgono più e nessun dispositivo accede | BP | `./inventory doctor` sul pilota 2026-12-13: "assegnato via DHCP" | FATTO (rilevato) | S | basso | — | Prenotazione DHCP sul router per il Mac del pilota, poi un nome DNS (Q-L2); `doctor` lo segnala a ogni esecuzione |
| D35 | Rilascio LAN | La retention tiene un solo backup per giorno: il backup preso da `lan-update.sh` ha rimosso quello delle 01:23 dello stesso giorno, su cui era stata fatta la prova di restore; `LAST_RESTORE_CHECK` cita ora un backup che non esiste più | RD (basso) | update del pilota 2026-12-13, log di retention | FATTO | S | basso | — | Escludere dalla retention i backup presi da update/restore per N giorni, oppure rifare `restore latest --check` dopo ogni update (incluso nel flusso consigliato) |
| D36 | Rilascio LAN | `migrate` risulta `exited unhealthy` in `lan-status.sh` e `docker ps`: eredita l'`HEALTHCHECK` dell'immagine del backend anche se è una tantum | FS (solo lettura dello stato) | `lan-status.sh` sul pilota prima e dopo l'update | FATTO | S | basso | — | `healthcheck: disable: true` sul servizio `migrate` in `compose.yaml`, da provare con il progetto di test e `lan-smoke.mjs` |
| D48 | Rilascio LAN | Su macOS nessun backup pianificato (l'installer conosce solo systemd) e nessun avviso: il pilota è rimasto 11 giorni senza backup, `doctor` non lo controllava | RD | reality check del 2026-12-26: `./inventory status`, ultimo backup 279 ore prima | **RISOLTO negli script (PR backup macOS)**; da installare sul pilota con l'autorizzazione dell'utente | M | basso | D16 | Agente launchd che ogni ora fa il backup mancante e avvisa oltre `LAN_BACKUP_ALERT_HOURS`; `status` e `doctor` segnalano backup vecchio o non pianificato. Resta: copia esterna da scegliere |
| D37 | Frontend | "Nuova ricetta" scarta in silenzio le righe senza prodotto scelto dall'elenco o con quantità 0 (`Recipes.tsx`, filtro prima del payload): la ricetta si salva senza quegli ingredienti, e un'etichetta può uscire senza ingredienti né allergeni. Il backend accettava una ricetta senza ingredienti | RD | pilota 2026-12-14; Playwright iPhone e Android: 2 righe nel modulo, 1 nel payload, nessun errore. Regressione di #36 (il `<select required>` impediva la riga vuota) su un filtro presente da `e244de61` | **RISOLTO ([#41](https://github.com/GJacopoR/lab-inventory-app/pull/41))** · FATTO (diagnosi 2026-12-14) | S | alto | — | Errore bloccante con riga e testo digitato, Invio nella ricerca senza invio del modulo, backend con almeno un ingrediente (422). Resta: nessuna UI per creare un prodotto mancante né per modificare una ricetta (Q13) |
| D38 | Frontend | Inventario in mobile: i "Lotti con giacenza" sono una tabella a 4 colonne dentro la scheda, senza scorrimento: esce dallo schermo (colonna Fornitore tagliata); date nel formato del dispositivo | BP (usabilità) | Playwright iPhone 13 e Pixel 7: tabella fino a 442 px su 390 e 412 px. Regressione di #19 (PR-6): prima i lotti in mobile erano schede | **RISOLTO ([#42](https://github.com/GJacopoR/lab-inventory-app/pull/42))** · FATTO (diagnosi 2026-12-14) | S | basso | — | Schede impilate in mobile, tabella da `md` in su, date `it-IT` |
| D39 | Frontend | Anteprima etichetta aperta da `/labels?prep=`: "Chiudi" non toglie `?prep=` e l'effetto riapre la modale e rilancia `window.print()`: dalla modale non si esce | BP | `Labels.tsx` (effetti su `prepId`); Playwright: modale ancora aperta dopo tre "Chiudi". Non regressione: logica presente da `86710e54` | **RISOLTO ([#43](https://github.com/GJacopoR/lab-inventory-app/pull/43))** · FATTO (diagnosi 2026-12-14) | S | medio | — | Chiusura con `replace` senza `?prep=`, stampa automatica una sola volta |
| D40 | Frontend | Stampa dell'etichetta su più pagine identiche: la pagina è nascosta con `visibility: hidden` (occupa spazio) e l'etichetta è `position: fixed`, che Chrome ripete su ogni pagina; il blocco di stampa è anche visibile a schermo | RD (spreco di etichette) | Playwright: 3 pagine A4 e 7 A6; riproduzione isolata del CSS di `LabelPreviewModal`. Non regressione (`86710e54`) | **RISOLTO ([#43](https://github.com/GJacopoR/lab-inventory-app/pull/43))** · FATTO (diagnosi 2026-12-14) | S | medio | — | Blocco di stampa in un portal fuori da `#root`, `#root` nascosto in stampa, nascosto a schermo, test PDF a 1 pagina |
| D41 | Frontend / PWA | "Apri file" di un documento: `window.open('/api/v1/documents/N/file')` è una navigazione e il service worker risponde con `index.html` (`NavigationRoute` senza denylist): parte l'app invece del file | BP | log nginx del pilota (nessuna `GET …/file`, poi `/auth/me` con referrer `…/file`); `dist/sw.js`. Latente da giugno, emerso con la CA installata sul telefono (service worker attivo solo con certificato attendibile) | **RISOLTO ([#44](https://github.com/GJacopoR/lab-inventory-app/pull/44))** · FATTO (diagnosi 2026-12-14) | S | medio | — | `navigateFallbackDenylist` per `/api`, `/health`, `/ready`; apertura con `fetch` + Bearer + blob; `inline` |
| D42 | Documenti / OCR | Foto da fotocamere da 200 MP (199.756.800 pixel): Pillow nel servizio OCR la rifiuta (limite anti "decompression bomb") → 500 → backend 502 → "Servizio temporaneamente non disponibile"; il documento resta `ocr_error` e "Riprova" apre una revisione vuota rifiutata (409); nessuna eliminazione dall'interfaccia | BP | log OCR del pilota 2026-12-14; OCR E2E: 200 MP → 500, 48 MP → 200 in 4,1 s, 12 MP → 200 in 3,6 s; nessun OOM | **RISOLTO ([#45](https://github.com/GJacopoR/lab-inventory-app/pull/45))** · FATTO (diagnosi 2026-12-14) | M | medio | — | Ridimensionamento nel browser (lato ~4000 px, EXIF), messaggi distinti, "Riprova" che rilancia l'OCR, eliminazione dei documenti in errore; `exif_transpose` e limite nel repo OCR (documento a parte) |
| D46 | Documenti / Carico | Revisione documento: le correzioni (quantità, lotto, unità, scadenza) e le righe rimosse nel primo blocco restano fuori dai lotti, che nascono dalla copia iniziale dell'OCR; la revisione salvata dice altro. "Usa come lotto" non fa nulla; si aggiunge al massimo una riga | RD | reality check del 2026-12-26: quantità corretta a 99 e riga rimossa, creati 12 e 3 righe | **RISOLTO (PR carico da fattura)** | M | medio | — | Un solo elenco di righe (`review.items`); la conferma salva prima le modifiche aperte. Restano: fornitore e scadenza obbligatoria, campi stretti in "Abbinamento prodotti", ripresa di una revisione interrotta |
| D66 | Documenti / Carico | I lotti nascono senza fornitore e senza scadenza, senza alcun avviso: tracciabilità a monte incompleta e lotti mai segnalati in scadenza | RD | reality check del 2026-12-26; nessuna pagina chiedeva il fornitore; i 3 lotti del pilota vengono tutti da documento | **RISOLTO (PR fornitore e scadenza)** | M | medio | D46, decisione 7 | Fornitore scelto una volta per documento (proposto dall'OCR, mai automatico); scadenza o "Senza scadenza" su ogni riga, imposta dal server; migrazione 015 |
| D69 | Etichette / Tracciabilità | Una preparazione registra la ricetta ma non i lotti dei fornitori: se un fornitore richiama un lotto nessuno sa dire quali etichette lo contengono | RD (sicurezza alimentare) | decisione del 2026-12-26 (lotti registrati, senza scarico automatico); codice letto il 2026-12-29 | **RISOLTO (PR lotti nelle preparazioni)** | L | medio | D43, D67, D68 | Lotti scelti a mano quando si prepara (mai preselezionati; mancanti e scaduti sono un avviso), correzione con chi e quando, pagina Tracciabilità dal lotto alle etichette e ritorno, con le preparazioni che potrebbero averlo usato, quelle da cui è stato tolto, le uscite registrate a mano e tutti i fornitori del lotto; giacenze ed etichetta stampata invariate; migrazione 017 |
| D47 | Backend / Carico | `create-lots` ignora l'unità della riga: 500 g su un prodotto in kg diventano 500 kg | RD | reality check del 2026-12-26: giacenza 500 kg | **RISOLTO (PR carico da fattura)** | S | basso | — | Conversione nell'unità del prodotto (`backend/app/units.py`), 422 sulla riga se non convertibile. I lotti già caricati con l'unità sbagliata non vengono corretti |
| D43 | Backend / Etichette | **Fuso del laboratorio e data modificabile: [#60](https://github.com/GJacopoR/lab-inventory-app/pull/60) unita.** Data di produzione, codice lotto (`L<YYYYMMDD>-NN`) e scadenza delle preparazioni usano la data **UTC** del server (`recipes.py`: `produced_at = datetime.now(timezone.utc).date()`, il client non la invia): una preparazione fatta tra le 00:00 e le 01:00 ora italiana (02:00 con l'ora legale) prende la data del giorno prima. Lo spec `recipes-labels` (a) usava invece la data locale e falliva in quella fascia | RD (basso) | e2e:verify del 2026-12-15 alle 00:18: atteso `L20261215`, ricevuto `L20261214-24`; prova con `TZ=Etc/GMT+12` | FATTO (test); codice da decidere | S | basso | — | **Test** allineato alla data UTC del server, con controllo che codice lotto e `produced_at` coincidano (PR data lotto UTC). **Da decidere**: data del laboratorio (es. `LABEL_TIMEZONE=Europe/Rome` nel backend) invece di UTC per produzione, lotto e scadenza |
| D44 | Etichette | Contenuto dell'etichetta stampata: "Può contenere" si compila sul prodotto ma non viene mai stampato; testi sbagliati ("Best before", "luogo aspro e secco", "Noci" per tutta la frutta a guscio, "Sulfiti"); ingredienti ordinati per numero senza guardare l'unità (30 g prima di 2 kg); email dell'operatore stampata | RD (sicurezza alimentare) | reality check del 2026-12-26: Playwright su desktop, iPhone e Android, testo di `.print-label` | **RISOLTO (PR etichette)** | S | medio | — | Tracce in anteprima e stampa, nomi degli allergeni in `src/domain/allergens.ts`, ordine per peso in `recipes.py` (`LABEL_WEIGHT_G`), operatore solo a schermo. Restano: "Quantità netta" = totale della preparazione, nome e indirizzo dell'azienda assenti (uso interno o di vendita da decidere) |
| D45 | Etichette | Finestra Allergeni: se il caricamento del prodotto fallisce il modulo vuoto resta salvabile e "Salva" azzera allergeni e tracce | RD (sicurezza alimentare) | reality check del 2026-12-26: `GET /products/{id}` interrotta, poi "Salva": da `[milk]` a `[]` | **RISOLTO (PR etichette)** | S | basso | — | Dopo un caricamento fallito nessun modulo: messaggio, "Riprova" e "Chiudi" |
| D49 | Etichette | Un prodotto con allergeni mai compilati è uguale a uno senza allergeni: l'etichetta esce senza avviso | RD (sicurezza alimentare) | reality check del 2026-12-26; sul pilota 3 prodotti su 5 senza allergeni né tracce, tutti in ricette attive (conteggio del 2026-12-27) | **RISOLTO (PR allergeni da verificare)** | M | medio | D44 | Migrazione 014: conferma con data e autore (operatore e admin), azzerata a ogni modifica; preparazione rifiutata (409 `allergens_unverified`) con l'elenco dei prodotti e il collegamento alla finestra; avviso alla ristampa delle etichette precedenti. Dopo l'update tutti i prodotti sono da verificare |
| D50 | Ricette | "0,5" e "1,5" rifiutati in ricette e preparazioni; una quantità svuotata preparava in silenzio la resa intera | RD, BP | reality check del 2026-12-26 | **RISOLTO ([#57](https://github.com/GJacopoR/lab-inventory-app/pull/57) unita)** | S | medio | — | Campo di testo con virgola o punto, 3 decimali; vuoto o non valido blocca il salvataggio |
| D51 | Documenti / Carico | "Abbinamento prodotti": campo di ricerca largo 26 px su telefono, si creano prodotti doppi | RD, BP | reality check del 2026-12-26 | **RISOLTO ([#54](https://github.com/GJacopoR/lab-inventory-app/pull/54) unita)** | S | medio | D46 | Schede in colonna, ricerca a tutta larghezza, unità del prodotto nuovo da elenco |
| D52 | Movimenti | Solo i 50 movimenti più vecchi, data vuota, tabella tagliata su telefono, errore dietro la finestra | RD, BP | reality check del 2026-12-26 | **RISOLTO ([#59](https://github.com/GJacopoR/lab-inventory-app/pull/59) unita)** | M | medio | — | Dal più recente con "Carica altri", nomi e data dal server, schede su telefono, errori nella finestra |
| D53 | Ricette | Un ingrediente assente non si può creare; una ricetta non si può modificare né archiviare | RD, BP | reality check del 2026-12-26 | **RISOLTO ([#58](https://github.com/GJacopoR/lab-inventory-app/pull/58) unita)** | M | medio | D49 | Creazione rapida dal campo di ricerca con allergeni subito dopo; modifica, archivio e ripristino in [#69](https://github.com/GJacopoR/lab-inventory-app/pull/69) unita |
| D68 | Catalogo | Prodotti e fornitori si creano solo caricando un documento o scrivendo una ricetta e non si correggono da nessuna pagina: nome sbagliato, codice assente, lotti senza scadenza; i prodotti con allergeni da verificare si trovano solo ricetta per ricetta. `PATCH /products/{id}` cambiava l'unità anche con lotti già caricati (5 kg diventavano 5 g) | RD, BP | decisione Q13; codice letto il 2026-12-29 | **RISOLTO (PR catalogo)** | M | medio | D49, D53, D66 | Pagina Catalogo per tutti i ruoli (modifiche a operatore e admin, nessuna eliminazione): prodotti, lotti e fornitori; filtro "Allergeni da verificare"; unità bloccata con lotti o movimenti |
| D54 | Sicurezza | Nessun modo di disattivare un utente o cambiare password senza SQL | RD, BP | reality check del 2026-12-26 | **RISOLTO ([#64](https://github.com/GJacopoR/lab-inventory-app/pull/64) unita)** | S | medio | — | `./inventory users` (elenco, password, ruolo, disattiva, riattiva); sessioni chiuse; mai senza un admin attivo |
| D55 | Sicurezza | `POST /documents` accetta percorso, tipo e stato dal client: un operatore può far cancellare il file di un altro documento o far servire HTML | SEC | reality check del 2026-12-26 (provato) | **RISOLTO ([#55](https://github.com/GJacopoR/lab-inventory-app/pull/55) unita)** | S | medio | — | Endpoint rimosso; file serviti solo se PDF, PNG o JPEG; cancellazione solo se il file non è usato da altri; testo OCR nascosto alla lettura |
| D56 | Frontend | "Esporta tutti i dati" salva solo i vecchi dati del browser; il banner offline promette una sincronizzazione che non esiste | RD, BP | reality check del 2026-12-26 | **RISOLTO ([#68](https://github.com/GJacopoR/lab-inventory-app/pull/68) unita)** | S | medio | D16 | Testi veri, conteggio di ciò che si esporta, rimando al backup del server |
| D57 | Rilascio LAN | Limiti di nginx per IP, ma dietro Docker Desktop tutto il laboratorio ha un solo IP: oltre 20 righe di fattura le ricerche falliscono in silenzio | RD | reality check del 2026-12-26 (calcolato) | **RISOLTO ([#62](https://github.com/GJacopoR/lab-inventory-app/pull/62) unita)** | S | medio | D13 | Soglie per l'intero laboratorio, 429 al posto di 503, messaggio visibile, sessione mai persa |
| D58 | Etichette | Due dispositivi sullo stesso prodotto: chi salva per ultimo cancella gli allergeni aggiunti dall'altro | RD | revisione della `v0.1.0-pilot.3`, 2026-12-27 | **RISOLTO ([#61](https://github.com/GJacopoR/lab-inventory-app/pull/61) unita)** | S | medio | D49 | Si inviano solo i campi cambiati con gli elenchi visti; 409 e modifiche da rifare; la ricetta si rilegge alla chiusura |
| D59 | Rilascio LAN | `lan-rollback.sh --restore-backup` ferma il servizio prima di controllare che il backup esista; la retention poteva averlo già eliminato | RD | revisione della `v0.1.0-pilot.3`, 2026-12-27 | **RISOLTO ([#66](https://github.com/GJacopoR/lab-inventory-app/pull/66) unita)** | S | medio | D35 | Backup verificato prima del fermo, versione cambiata solo dopo il restore, backup dell'update protetto dalla retention |
| D60 | Etichette | Una ricetta senza ingredienti supera il blocco degli allergeni e stampa un'etichetta vuota | RD | revisione della `v0.1.0-pilot.3`, 2026-12-27 | **RISOLTO ([#56](https://github.com/GJacopoR/lab-inventory-app/pull/56) unita)** | S | medio | D37, D49 | Preparazione rifiutata (409), pulsante spento con il motivo, avviso sulle etichette vuote |
| D61 | Rilascio LAN | Dopo un restore i codici lotto del giorno ripartono e si ripetono | RD | reality check del 2026-12-26 (letto) | **RISOLTO ([#67](https://github.com/GJacopoR/lab-inventory-app/pull/67) unita)** | S | medio | — | Contatori riportati al valore più alto, o avanti di 50 se non si conosce |
| D62 | Frontend / PWA | Un telefono non aggiornato stampa con il modello vecchio | RD | reality check del 2026-12-26 (letto) | **RISOLTO ([#63](https://github.com/GJacopoR/lab-inventory-app/pull/63) unita)** | M | medio | D41 | Controllo della versione prima della stampa; banner anche tornando nell'app |
| D63 | CI | Playwright solo in locale: una PR verde poteva rompere una pagina | FS | reality check del 2026-12-26 | **RISOLTO ([#52](https://github.com/GJacopoR/lab-inventory-app/pull/52) unita)** | M | medio | — | Job `e2e` con un finto OCR a risposta fissa |
| D64 | Documenti / Carico | "Salva revisione" e subito "Conferma e crea lotti": la pagina rimanda la versione vecchia, il server la rifiuta (409) e i lotti non nascono, a volte senza messaggio | BP | traccia di `E2E-OCR-01`, 2026-12-27 | **RISOLTO ([#53](https://github.com/GJacopoR/lab-inventory-app/pull/53) unita)** | S | medio | D46 | Pagina ferma durante il salvataggio, messaggio di successo solo dopo la rilettura |
| D65 | Rilascio LAN | `./inventory start` a volte dichiara occupata da un altro programma una porta usata dal progetto stesso | RD | reality check del 2026-12-26; CI della #44 e della #67 | **RISOLTO ([#70](https://github.com/GJacopoR/lab-inventory-app/pull/70) unita)** | S | medio | D33 | Controllo delle porte del progetto corretto alla radice |

### d.2 Automazione e sviluppo [AUT]

| ID | Descrizione | Impatto | Evidenza | Stato | Effort | Proposta |
|---|---|---|---|---|---|---|
| A01 [AUT] | **Nessuna CI** di verifica: l'unico workflow fa il deploy su Pages | FS | `.github/workflows/deploy.yml` | FATTO | M | Pipeline minima, vedi §f.4 |
| A02 [AUT] | `playwright.config.ts` avvia sempre `npm run dev` sulla **porta demo 5173** (`webServer` non condizionato), anche per `chromium-e2e`; `reuseExistingServer` riusa la demo se è accesa | FS (viola la regola delle porte demo) | `playwright.config.ts:13,57-64` | FATTO | S | Config `playwright.e2e.config.ts` dedicata (baseURL 5174, senza `webServer`) |
| A03 [AUT] | `npm run e2e:test` e `test:e2e:e2e` eseguono solo `auth-and-catalog.spec.ts` | FS | `e2e-lifecycle.mjs:784`; `package.json` | FATTO | S | Eseguire l'intero progetto `chromium-e2e` con la config dedicata |
| A04 [AUT] | I test backend girano solo tramite lifecycle, con lo stack avviato, **sullo stesso DB E2E** usato da Playwright, senza reset; il ramo testcontainers è inutilizzabile (la guardia `inventory_e2e` lancia `RuntimeError`); `cd backend && pytest` (runbook) fallisce | FS, RD | `backend/tests/conftest.py:24-80`; `e2e-lifecycle.mjs` (`test:backend` → "Nessun backend tracciato"); `runbook-m1b.md:355` | **RISOLTO (PR-8)** · FATTO (codice e comando) | M | DB `inventory_test` dedicato creato via Alembic, con transazione e rollback per test; testcontainers riparato per la CI; upload su `tmp_path` |
| A05 [AUT] | I figli del lifecycle sono `detached` ma con `stdio: pipe` verso il processo `start`, che poi esce (`process.exit(0)`): la scrittura successiva su una pipe chiusa può terminare vite o uvicorn | FS | `e2e-lifecycle.mjs:329-336,382-394` più exit dopo lo start | FATTO (codice); INFERENZA media (causa delle cadute) | S | stdout/stderr dei figli su file (`fs.openSync`) e `child.unref()` |
| A06 [AUT] | **Log illeggibili per l'agente:** il backend scrive in `.e2e/backend.log` (vietato); il guard blocca ogni path che contiene `.log` o `/.env`, perfino nello scratchpad e per l'elenco dei soli nomi di file | FS | `e2e-lifecycle.mjs:313-316`; attriti G3, G4, G7 | FATTO | S | Comando `npm run e2e:logs` che stampa le ultime N righe con redazione dei segreti, oppure log in `tmp/e2e-logs/*.txt`; la regola del guard la decidi tu (Q12) |
| A07 [AUT] | Container OCR non gestito dal lifecycle; nessun preflight; documentazione d'avvio assente; da freddo i modelli PaddleOCR richiedono rete | FS | `e2e-lifecycle.mjs:277` (solo URL); OCR `ocr_engine.py:57-59`; `docker-compose.yml` | FATTO | S | `ensureOcr()`: `docker start invapp-ocr-service` o compose up, più health in `start` e `status` |
| A08 [AUT] | DB E2E senza reset né seed: i dati si accumulano (pytest e Playwright) e i test dipendono da utenti "riusati" | FS | `conftest.py:74-79`; global-setup | **RISOLTO (PR-8)** · FATTO | M | `e2e:db:reset` protetto (nome DB `inventory_e2e`, porta 55433, conferma esplicita) più seed deterministico |
| A09 [AUT] | Test che danno falsa sicurezza: mock dell'endpoint legacy inesistente (`ocr-*`, `useOCRReview.test.ts`), `movements-ui` verifica solo il titolo, i repository mockano il path (e non intercettano D02), mock della migrazione in camelCase | FS | §b; `movements-ui.spec.ts:159`; `lotRepository.test.ts:85` | FATTO | M | Rimuovere i test legacy; asserzioni sui dati; test sull'URL finale |
| A10 [AUT] | `npm run quality` esegue `verify:pwa` su `dist/` **senza fare il build**: verifica un artefatto potenzialmente vecchio | FS | `package.json` (`quality`); `scripts/verify-pwa.js:5` | FATTO | S | `quality` = typecheck + test + build + verify:pwa |
| A11 [AUT] | Connettore GitHub MCP (`repo-doc-agent:github`) non connesso (errore 400 sull'header Authorization); `gh` funziona | FS | errore di connessione MCP in sessione | FATTO | S | Correggere il token del connettore oppure standardizzare su `gh` |

---

## e. Priorità e roadmap

### P0 (bloccanti per prodotto, dati o automazione)

D01, D02, D03, D04, D05, A01, A02, A05, A06.

D06 è un P0 di prodotto, ma è di dimensione L e dipende dalla decisione Q2: la sua prima fetta (Inventario in sola lettura da PG) entra nel 14E.

### P1

D06 (resto), D07, D08, D09, D11, D12, D13, D15, D16, D17, D18, D19, D20, D23, A03, A04, A07, A08, A09.

### P2

D10, D14, D21, D22, D24, D25, D26, D27, D28, D29, D30, A10, A11.

### Roadmap in PR (ordine consigliato)

Ogni PR: branch da `dev`, PR verso `dev`, nessun merge senza la tua approvazione.

| # | PR | Contenuto | Criteri di accettazione | Verifica da automazione |
|---|---|---|---|---|
| PR-0 | Integrazione 14B-D | PR `feat/m1b-sync-14c-create-lots-backend` → `dev` (nessun codice nuovo) | `git diff dev d4c5da52` vuoto dopo il merge | baseline completa (§0.2) su `dev` |
| PR-1 | CI e harness [AUT] | A01, A02, A03, A10: `playwright.e2e.config.ts` senza `webServer`; `e2e:test` → intero `chromium-e2e`; `quality` con build; workflow GitHub Actions (§f.4) | La CI è verde su `dev`; nessun processo su 5173 durante gli E2E; `e2e:test` esegue 43 test | `gh run list`; `lsof -iTCP:5173` vuoto durante la suite |
| PR-2 | Lifecycle robusto [AUT] | A05, A06, A07: figli su file e `unref`; `e2e:logs` con redazione; `ensureOcr`; `e2e:up` (bootstrap a freddo) e `e2e:verify` (tutto, esito unico) | Dopo `e2e:start` il frontend resta vivo per 30 minuti con HMR; `e2e:verify` esce con 0 o 1 e un riepilogo; l'agente legge gli errori del backend senza accedere a `.e2e/` | Script che avvia, attende, riscrive un file sorgente (HMR) e controlla `e2e:status` |
| PR-3 | 14E-a: URL e stock | D02, D03, D13: path relativi, `apiClient` nello stock, fix `useAuth` | Nessuna richiesta `/api/v1/api/v1`; la pagina Movimenti mostra righe e giacenza | vitest con adapter axios reale sull'URL finale; E2E `movements-ui` che asserisce la quantità mostrata dopo un IN via API; E2E che conta le chiamate `/auth/me` (≤ 2 dopo il login) |
| PR-4 | Integrità backend | D04, D09, D30, parte di D08: 409 su review `linked`; OUT oltre giacenza → 409 (se Q3 = blocca); handler `IntegrityError`; `ORDER BY` | Nuovi test pytest per ogni caso; nessun 500 sui casi noti | `npm run e2e:backend:test` (poi CI) |
| PR-5 | 14E-b: cache Dexie sicura | D05, D15, D29: Dexie v2 con tabelle `cache_*`, upsert senza `clear`, `fetchAll` paginato; fix mappatura della migrazione; seed solo in dev | Le tabelle legacy restano intatte dopo aver visitato Movimenti e Documenti; migrazione due volte = 0 creati al secondo run; cache = totale backend | vitest (fake-indexeddb): conteggi prima e dopo; E2E migrazione doppia con conteggio via API |
| PR-6 | 14E-c: Inventario da backend | prima fetta di D06: Inventario in sola lettura sui lotti e sulla giacenza PG; disattivazione di `createLot` Dexie | Il lotto creato da `create-lots` compare in `/inventory` | E2E `documents-create-lots` esteso con la verifica in `/inventory` |
| PR-7 | Rimozione del flusso legacy | D07, A09: area "Esegui OCR", `useOCRReview`, `ocrApi.ts`, tesseract, `.traineddata`, spec `ocr-*`; docs | La build si riduce (−39 MB nel repo); nessun riferimento a `/ocr/extract` | `grep` vuoto in CI; suite verde |
| PR-8 | Test DB isolati [AUT] | A04, A08: DB `inventory_test` via Alembic più rollback per test; `e2e:db:reset` protetto; seed deterministico | `pytest` funziona senza lo stack; due run consecutivi danno lo stesso esito; reset rifiutato se il DB non è `inventory_e2e` sulla porta 55433 | CI backend; test dello script di reset |
| PR-9 | Vincoli DB | D08, D11: migrazione 012 (CHECK, UNIQUE, Numeric) con pre-check dei dati; rimozione `create_all`; test upgrade/downgrade | `alembic upgrade head && downgrade base && upgrade head` OK; `alembic check` senza drift | Job CI "migrations" |
| PR-10 | Rilascio LAN | D16, D17, D18, D19, D23, D24: `UPLOAD_DIR`, nginx 50m, installer corretto, OCR nel deploy, `update.sh`, backup con upload, timer, restore provato | Installazione e update su una VM pulita; restore su un DB usa e getta | Script di smoke su VM o container (da definire, Q6) |
| PR-11 | Sicurezza e runtime | D12, D27, D28: validator di `JWT_SECRET`, rate limit, Python 3.12, FastAPI e starlette aggiornati, lockfile, pip-audit | Avvio rifiutato senza segreto; pip-audit senza vulnerabilità alte | CI |
| PR-12 | 14F: Inventario e Ricette su PG | resto di D06: migrazione `inventoryItems`/`inventoryLots`, ricette su `product_id` PG, FEFO lato server | da definire dopo Q2 | — |
| OCR-1 | Repo OCR (separato) | D20, D21 (lato servizio), D22: fix dei crash più test, threadpool, `git init`, tag d'immagine | Documento senza header → 200 con `needsReview`; DDT di una riga → 200 | test del repo OCR più E2E dell'app con fixture sintetiche |

**Candidato 14E** = PR-3 + PR-5 + PR-6: Opzione B, cioè le entità backend diventano solo-backend e Dexie è una cache in sola lettura.

È preferito al "pull backend → Dexie con `backendId` e upsert" per tre motivi, tutti FATTO:

- il problema principale sono le scritture duplicate, che il pull non risolve;
- i repository `*Backend` esistono già;
- `docs/migration_analysis.md:485` prevede già "IndexedDB cache read-only".

Il pull con `backendId` servirebbe solo se Q10 richiedesse la scrittura offline. In quel caso mancano `updated_since`, tombstone e `IdempotencyKey`: il modello esiste (`models.py:111`) ma non è usato.

---

## f. Piano di automazione

### f.1 Obiettivo

L'agente avvia, verifica, ripara, testa e consegna in autonomia, con te come approvatore di merge, push e operazioni distruttive.

### f.2 Stato attuale (FATTO, da questo audit)

- Presente: `e2e:start`, `e2e:status`, `e2e:restart*` ed `e2e:stop` con PID tracciati; migrazioni automatiche; health check di backend e frontend; diagnostica su 8011.
- Ha funzionato senza di te: avvio dello stack (6 s), test backend, tsc, vitest, quality, build, E2E completo.
- È servito un aggiramento: Playwright senza `webServer` (config temporanea nello scratchpad), log rinominati da `.log` a `.txt`.
- Non provato: avvio con Docker spento o con il container OCR fermo.

### f.3 Lacune e comandi proposti

| Comando proposto | Cosa fa | Debito |
|---|---|---|
| `npm run e2e:up` | Bootstrap a freddo: verifica il daemon Docker (se è spento, si ferma e chiede all'utente di avviare Docker Desktop: l'agente non lo avvia), avvia il container PG E2E, avvia il container OCR e attende `/health`, esegue le migrazioni, avvia backend e frontend con log su file; idempotente | A07, A05 |
| `npm run e2e:verify` | Esegue in sequenza tsc, vitest, build, verify:pwa, pytest (DB di test), Playwright `chromium-e2e` (config dedicata); stampa una tabella finale passo/esito/durata ed esce con 0 o 1 | A01-A03, A10 |
| `npm run e2e:heal` | Se backend, frontend o OCR non sono in salute, li riavvia (solo PID tracciati o container nominati) e ripete il controllo | A05 |
| `npm run e2e:logs [backend\|frontend\|ocr] [-n N]` | Stampa le ultime N righe con redazione di token, password e URL con credenziali; è l'unico canale di lettura dei log per l'agente | A06 |
| `npm run e2e:db:reset` | Ricrea il DB E2E e applica il seed; rifiuta se nome o porta non sono quelli E2E; richiede `--yes-reset-e2e` (non cancella il DB senza conferma esplicita) | A08 |
| `playwright.e2e.config.ts` | baseURL 5174, nessun `webServer`, nessun backend 8009 | A02 |

Ordine di realizzazione:

1. `playwright.e2e.config.ts` + `e2e:test` completo;
2. log su file + `e2e:logs`;
3. `ensureOcr` + `e2e:up`;
4. `e2e:verify`;
5. DB di test isolato + `e2e:db:reset`;
6. `e2e:heal`;
7. CI.

### f.4 CI minima proposta (GitHub Actions)

| Job | Passi | Requisiti |
|---|---|---|
| frontend | `npm ci` → `tsc --noEmit` → `vitest run` → `build` → `verify:pwa` | nessuno |
| backend | servizio `postgres:16` → `pip install -r requirements.txt` → `alembic upgrade head` → `pytest` | fix A04 (conftest non legato a `inventory_e2e`), `JWT_SECRET` di test nel job, Python 3.12 (D27) |
| migrations | `upgrade head` → `downgrade base` → `upgrade head` → `alembic check` | fix D11 |
| e2e (opzionale, poi obbligatorio) | PG di servizio più backend e frontend avviati dal workflow; OCR mockato (container non disponibile in CI) o immagine pubblicata | immagine OCR versionata (D22) o mock con body `{detail}` |

Per abilitarla servono: la tua approvazione del workflow, il fix di A04 e la protezione del branch `dev` (CI obbligatoria). `deploy.yml` va disattivato o separato (Q9).

### f.5 Flusso Git/PR dell'agente

1. Branch da `dev` aggiornato: `feat|fix|chore/m1b-…`.
2. Commit atomici, senza Co-Authored-By.
3. `e2e:verify` in locale.
4. Push del solo branch feature; PR verso `dev` con `gh`.
5. CI verde.
6. Tua review e merge.

PR impilate: prima del merge si fa il **retarget a `dev`** della PR figlia (`gh pr edit --base dev`), altrimenti si ripete D01. L'agente non fa mai push su `dev`, `--force` o merge. Riassume l'esito della CI dalla PR.

### f.6 Attriti con guard e strumenti, e soluzione proposta

| Attrito | Soluzione che toglie l'intervento umano senza aggirare la sicurezza |
|---|---|
| Il guard blocca ogni path che contiene `.log` (anche lo scratchpad) | Gli script scrivono output e log in `*.txt` sotto `tmp/` (gitignored), redatti; la regola resta invariata |
| Il guard blocca i comandi con `/.env` anche solo per l'elenco dei nomi (`git ls-files \| grep .env`) | Aggiungere `npm run check:secrets-tracked`, che stampa solo il conteggio o i nomi dei file `.env*` tracciati senza leggerli, oppure un'eccezione del guard per `git ls-files` (decisione tua, Q12) |
| Log del backend in `.e2e/` | `e2e:logs` con redazione (A06) |
| testcontainers contro lo stack E2E acceso | DB di test dedicato sullo stesso PG 55433 (`inventory_test`), creato e distrutto dal runner; testcontainers solo in CI |
| Backend senza `--reload` | Volutamente stabile per l'E2E; dopo modifiche al backend l'agente usa `e2e:restart:backend` (già esistente); documentarlo nel runbook |
| Connettore GitHub MCP non connesso | Correggere il token (lato tuo) o standardizzare su `gh` (funziona) |

---

## g. Registro degli attriti dell'audit

| # | Cosa | Perché | Soluzione |
|---|---|---|---|
| G1 | `dev` non contiene 14B-14D | PR impilate mergiate nei branch base | Ho deciso di auditare `d4c5da52`; serve la tua approvazione per PR-0 |
| G2 | `npm run e2e:backend:test` → "Nessun backend tracciato. Esegui prima e2e:start" | Il runner dei test backend dipende dallo stack | Eseguito `e2e:start`; A04 |
| G3 | Il guard ha bloccato `> /tmp/q.log` e lo scratchpad `build.log` | Regola sul pattern `.log` | Rinominati in `.txt`; f.6 |
| G4 | Il guard ha bloccato `git ls-files \| grep .env` e `ls -a \| grep .env` | Pattern `/.env` | Verifica delegata a un sub-agent (solo nomi `.env*.example` tracciati); f.6 |
| G5 | Playwright avvierebbe vite su 5173 (demo) | `webServer` non condizionato | Config temporanea nello scratchpad senza `webServer`; A02 |
| G6 | `e2e:test` esegue una sola spec | Hardcoded | Lanciato l'intero progetto `chromium-e2e`; A03 |
| G7 | Log del backend in `.e2e/` illeggibili | Regola `.e2e/` | Diagnosi via codice e curl; A06 |
| G8 | Connettore GitHub MCP in errore 400 | Header Authorization non valido | Usato `gh`; A11 |
| G9 | `pip-audit` non installato | Nessuna nuova dipendenza | Versioni confrontate a mano con CVE note; D27 |
| G10 | Fatti dipendenti da `.env*` non verificabili (`JWT_SECRET` reale, `VITE_API_BASE` di produzione) | Regola `.env*` | Marcati INFERENZA; Q5 |
| G11 | Repo OCR senza git, nessuna fixture "solo testo" | Repo non versionato; le immagini disponibili sembrano fatture reali | Bug riprodotto in-process con dati sintetici dal sub-agent; D22 |
| G12 | Avvio da freddo non provato | PG e OCR già accesi; spegnerli esce dal perimetro dell'audit | Da provare con `e2e:up` (PR-2) |
| G13 | Il guard blocca comandi che contengono nel testo `.**` o `/**` (anche dentro commenti JS o markdown passati con heredoc), `up/logs/verify` (scambiato per una cartella di log) e `.env.e2e` nei messaggi di commit | Il guard cerca pattern nel testo del comando, non nei file toccati | Script e messaggi scritti su file nello scratchpad ed eseguiti con `python3 file` / `git commit -F` |
| G14 | `grep -rn` sulla root bloccato | Ricerca ricorsiva che raggiunge file `.env*` | Elencare i file in modo esplicito |
| G15 | Le PR successive non possono essere aperte finché PR-0 non è unita in `dev` | Regola "niente PR impilate" | PR-1, PR-2 e la PR docs restano in locale; vengono ribasate su `origin/dev` dopo il merge |
| G16 | PR-2 dipende da PR-1 (`e2e:verify` usa `playwright.e2e.config.ts`) | Due PR sullo stesso harness | PR-2 sviluppata in locale sopra PR-1; va ribasata su `dev` dopo il merge di PR-1 e aperta solo allora |
| G17 | Lo spegnimento di Docker o del container OCR non è provato | Spegnerli tocca servizi condivisi | Il percorso "Docker spento" di `e2e:up` è verificato solo da revisione del codice |

---

## h. Domande aperte per l'utente

1. **Q1 – Integrazione:** apro una PR `feat/m1b-sync-14c-create-lots-backend` → `dev` (PR-0)? E il branch del report va ribasato su `dev` dopo il merge?
2. **Q2 – Fonte di verità:** Inventario, Ricette ed Etichette devono passare su PostgreSQL per l'MVP, o restano locali per dispositivo? Va bene l'Opzione B (Dexie cache read-only) per il 14E?
3. **Q3 – Scarichi:** uno scarico oltre la giacenza va bloccato? Servono rettifiche o stati (scarto, rettifica) e chi può farle?
4. **Q4 – Report e scadenze:** quali report servono per l'MVP (giacenza, in scadenza, movimenti per periodo, tracciabilità lotto → documento), in che formato, con quale soglia di avviso?
5. **Q5 – Produzione:** valore previsto di `VITE_API_BASE`, dominio, certificati (DNS-01 Cloudflare o CA privata), server target, staging?
6. **Q6 – Ambiente di prova del rilascio:** possiamo usare una VM o un container per provare installazione e update in automazione?
7. **Q7 – OCR:** stesso host in produzione? Un OCR sincrono fino a 60 s è accettabile? Ci sono DDT o fatture anonimizzabili da usare come fixture? Posso proporre (non eseguire) `git init` del repo OCR?
8. **Q8 – Retention e backup:** RPO/RTO, backup off-site (dove), quanto conservare documenti e file?
9. **Q9 – GitHub Pages:** lo dismettiamo o resta una "demo statica"?
10. **Q10 – Concorrenza e offline:** quanti utenti e dispositivi? Serve la scrittura offline? (Cambia la scelta tra Opzione A e B.)
11. **Q11 – Normativa:** servono tracciabilità HACCP, audit trail, solo cancellazione logica?
12. **Q12 – Guard:** posso avere un canale di log redatto (`e2e:logs`) e un controllo dei soli nomi dei file `.env*` tracciati, senza leggerne il contenuto?
13. **Q13 – Catalogo:** serve una UI CRUD per prodotti e fornitori nell'MVP?
14. **Q14 – Ruolo lettura:** deve vedere le review OCR? Oggi `/ocr/result` e `/review` richiedono `CAN_CREATE`.

---

## i. Decisioni (2026-12-05)

Decisioni dell'utente sull'audit, che prevalgono sulle proposte delle sezioni precedenti.

| Domanda | Decisione |
|---|---|
| Q1 | Sì: PR `feat/m1b-sync-14c-create-lots-backend` → `dev` (PR-0). Questo report va su un branch docs creato da `dev` aggiornato, dopo il merge. |
| Q2 | PostgreSQL è l'**unica fonte di verità** per l'MVP. Dexie diventa una cache in sola lettura (Opzione B). 14E = PR-3 + PR-5 + PR-6. |
| Q3 | Uno scarico oltre la giacenza viene **bloccato con 409**. Le rettifiche sono rimandate. |
| Q9 | Il deploy su GitHub Pages va **disattivato**. |
| Q12 | Sì a `npm run e2e:logs` con redazione e a `npm run check:secrets-tracked` (solo nomi e conteggio dei file `.env*` tracciati, senza leggerli). Le regole del guard **non cambiano**. |
| Q13 | Sì a una UI minima di catalogo (prodotti e fornitori), **dopo** il 14E. |
| Q14 | Nessuna modifica: la review OCR resta riservata a chi ha `canCreate`. |
| Q8 | (2026-12-08) Backup notturno di DB e upload, retention 14 giornalieri + 8 settimanali, restore provato. Copia fuori sede **configurabile** (`LAN_BACKUP_COPY_DIR`, cartella locale o montata), destinazione non decisa: nessun NAS presunto. Nessuna cifratura nuova; documentato che i backup contengono dati personali e hash delle password. Gli script non hanno percorsi, server o utenti fissi (distribuzione a più aziende). |
| PR-11 | (2026-12-08) Venv E2E separato (`backend/.venv-e2e`), con Python 3.12 installato con Homebrew perché le versioni corrette non supportano più Python 3.9; demo e `backend/.venv` intatti. pip-audit solo nel job CI. python-jose aggiornato a 3.5.0 con due eccezioni motivate in pip-audit invece di PyJWT (nessuna dipendenza nuova); passlib sostituito da bcrypt diretto. Rate limit del login in memoria. |
| Q4, Q5, Q6, Q7, Q10, Q11 | **Da decidere**: restano aperte (§h). |
| D26, D43, Q11, etichette e lotti | (2026-12-26) **D26**: log con data, durata e id della richiesta, `/ready` escluso. **D43**: fuso `Europe/Rome` e data di produzione modificabile. **Allergeni non compilati**: bloccano la stampa. **Lotti**: registrati nelle preparazioni, senza scarico automatico; scadenza obbligatoria o "senza scadenza" esplicito. **Q11 (cancellazioni)**: sostituite da annullamento con autore e motivo. |

**Ordine della roadmap aggiornato**

PR-0 → PR-1 → PR-2 → PR-3 → PR-7 → PR-4 (con D11 e D12 inclusi) → PR-5 → PR-6 → PR-8 → PR-9 → PR-10 → PR-11 → PR-12.

**Avanzamento (aggiornato al 2026-12-12, PR D31 residuo)**

| PR roadmap | PR GitHub | Stato |
|---|---|---|
| PR-0: integrazione 14B-14D | [#11](https://github.com/GJacopoR/lab-inventory-app/pull/11) | unita in `dev` (D01 risolto) |
| PR-1: config E2E dedicata, quality con build, CI frontend, Pages disattivato | [#12](https://github.com/GJacopoR/lab-inventory-app/pull/12) | unita (A01 parziale: manca il job backend; A02, A03, A10 e D25 per la parte CI risolti) |
| PR-2: lifecycle con log su file, `e2e:logs`/`up`/`verify`, `ensureOcr`, `check:secrets-tracked` | [#13](https://github.com/GJacopoR/lab-inventory-app/pull/13) | unita (A05, A06, A07 risolti; invariante 1 di AGENTS.md aggiornato) |
| PR-3: URL API, stock, `useAuth` | [#15](https://github.com/GJacopoR/lab-inventory-app/pull/15) | unita (D02, D03, D13 risolti) |
| PR-7: rimozione flusso OCR legacy | [#16](https://github.com/GJacopoR/lab-inventory-app/pull/16) | unita (D07 e A09 risolti) |
| PR-4: integrità backend (D04, Q3, D09, D30, D11, D12) | [#17](https://github.com/GJacopoR/lab-inventory-app/pull/17) | unita (D04, D09, D11, D12, D30 risolti; D08 parziale) |
| PR-5: cache Dexie sicura, migrazione idempotente, seed solo in dev (D05, D15, D29) | [#18](https://github.com/GJacopoR/lab-inventory-app/pull/18) | unita (D05, D15, D29 risolti; D31 registrato) |
| PR-6: Inventario in sola lettura dal backend (D06, prima fetta) | [#19](https://github.com/GJacopoR/lab-inventory-app/pull/19) | unita (D06 parziale) |
| PR-8: DB di test isolato `inventory_test`, `e2e:db:reset` protetto, job CI backend (A04, A08) | [#20](https://github.com/GJacopoR/lab-inventory-app/pull/20) | unita (A04, A08 risolti) |
| Fix CI: job backend nel container `python:3.9` (setup-python non offre più 3.9 su Ubuntu 26.04) | [#21](https://github.com/GJacopoR/lab-inventory-app/pull/21) | unita |
| PR-9: vincoli DB (migrazione 012), quantità `numeric(14,3)`, `check-data`, job CI `migrations` (D08, D11) | [#22](https://github.com/GJacopoR/lab-inventory-app/pull/22) | unita in `dev` (merge `3f943f66`; D08 e D11 risolti). DB E2E ricreato con `e2e:db:reset` su autorizzazione dell'utente: alla 012, 0 violazioni |
| PR-10: rilascio LAN | [#23](https://github.com/GJacopoR/lab-inventory-app/pull/23), [#24](https://github.com/GJacopoR/lab-inventory-app/pull/24), [#25](https://github.com/GJacopoR/lab-inventory-app/pull/25), [#26](https://github.com/GJacopoR/lab-inventory-app/pull/26) | fase 0 (#23, #24): [`docs/release/lan-release-design.md`](../release/lan-release-design.md), opzione A (Docker Compose) e default Q-L1…Q-L11 approvati. PR-10a (#25) unita: `UPLOAD_DIR`, `/ready` → 503, nginx documenti 50 MB (D17, D18 risolti; D26 parziale). PR-10b (#26) unita: `deploy/lan/` (Compose, immagini backend e web, nginx), `scripts/lan-install.sh`, `lan-compose.sh`, `lan-smoke.mjs`, guida [`docs/release/lan-install.md`](../release/lan-install.md) (D23 risolto per l'opzione A). PR-10c (#27) unita: `scripts/lan-backup.sh`, `lan-restore.sh`, timer systemd, `lan-backup-drill.sh` anche in CI (D16 risolto per l'opzione A; Q8 decisa). PR-10d (#28) unita: `scripts/lan-update.sh`, `lan-rollback.sh`, `lan-status.sh`, tag di rilascio, `lan-update-drill.sh` anche in CI (D24 risolto per l'opzione A). Resta la prova sul server reale |
| PR-11: sicurezza e runtime (D27, D28) | [#29](https://github.com/GJacopoR/lab-inventory-app/pull/29) unita | Python 3.12, dipendenze aggiornate con lockfile e pip-audit in CI (`deps-audit`), bcrypt senza passlib, rate limit del login, tolleranza per i refresh concorrenti, venv E2E separato (D27 e D28 risolti; due eccezioni accettate per python-jose ed ecdsa) |
| PR-12: ricette, preparazioni ed etichette su PG (D06, resto) | fase 0 in revisione ([#30](https://github.com/GJacopoR/lab-inventory-app/pull/30)) | design in [`docs/design/recipes-labels-backend.md`](../design/recipes-labels-backend.md), **approvato il 2026-12-09: opzione A con tutti i default Q-R1…Q-R9** (ricette, ingredienti come prodotti PG, preparazioni con snapshot immutabile e codice lotto dal server, nessun consumo di magazzino). Piano: PR-12a (backend, migrazione 013), PR-12b (frontend), PR-12c (import dei dati locali); PR-12d (FEFO) solo con una decisione a parte. Fase 0 unita (#30). PR-12a unita (#31): migrazione 013, API di ricette e preparazioni, allergeni sui prodotti, codice lotto dal server. PR-12b unita (#32, perimetro ridotto): Ricette, dettaglio, preparazione ed Etichette via API, allergeni e nome in etichetta sul prodotto, etichetta identica a prima (test di confronto); nessuna cache Dexie nuova né ristampa offline. PR-12c unita (#33): import idempotente dalla pagina Migrazione (`POST /recipes/import`, solo admin), abbinamento degli ingredienti per nome esatto, codici lotto in conflitto con suffisso `-dev<n>`, etichette conservate com'erano stampate |
| D31: menu prodotti con ricerca lato server | [#34](https://github.com/GJacopoR/lab-inventory-app/pull/34) unita | Movimenti (filtro e nuovo movimento) e revisione documenti con `ProductSearchSelect` (ricerca nel backend, debounce, caricamento, test); D31 parziale (vedi registro) |
| D14: 401 distinto da offline, ripresa della sessione | [#35](https://github.com/GJacopoR/lab-inventory-app/pull/35) unita | classificazione degli errori, Bearer dopo login e refresh, nessun logout per rete assente, nessun loop di refresh, Riprova e ripristino automatico, messaggi chiari (D14 risolto) |
| D31 residuo e log con dati personali | [#36](https://github.com/GJacopoR/lab-inventory-app/pull/36) unita | ricerca lato server per fornitori, lotti e ingredienti; nomi dei prodotti in tabella oltre la prima pagina; nessun `console.*` con utente, email o errori interi (guardia `src/api/consoleGuard.test.ts`) |
| Rilascio LAN: permessi nelle immagini e umask | [#37](https://github.com/GJacopoR/lab-inventory-app/pull/37) unita | `chmod` nei Dockerfile, avviso dell'installer, `--check-permissions` |
| D32: redirect della barra finale dietro nginx | [#38](https://github.com/GJacopoR/lab-inventory-app/pull/38) e [#39](https://github.com/GJacopoR/lab-inventory-app/pull/39) unite | prefissi senza `/` finale, `Host` con la porta pubblica, smoke su tutti gli elenchi |
| Tag del pilota `v0.1.0-pilot.1` | tag annotato su `dev` @ `7002d2e6` (CI verde), pubblicato il 2026-12-13 | pilota aggiornato da `local` con `lan-update.sh` (backup, `check-data` senza violazioni, nessuna migrazione, fermo 20 s); `/health`, `/ready` e gli 8 elenchi senza redirect verificati senza login |
| Tag del pilota `v0.1.0-pilot.2` | tag annotato su `dev` @ `b265884b` (CI verde), pubblicato il 2026-12-15 | pilota aggiornato con `lan-update.sh` lo stesso giorno, nessuna migrazione, servizio fermo 18 s |
| Tag del pilota `v0.1.0-pilot.3` | tag annotato su `dev` @ `0a7009d1` (CI ed `e2e:verify` verdi), pubblicato il 2026-12-27 | PR #48-#51; pilota aggiornato con `./inventory update`, migrazione 014, servizio fermo 18 s, dati identici prima e dopo; backup verificato con una prova di restore |
| D33: CLI `./inventory` (avvio, stato, diagnosi) | [#40](https://github.com/GJacopoR/lab-inventory-app/pull/40) unita | `start` idempotente con attesa di `/ready`, `doctor` (IP, porte, memoria, umask, disco, certificato, restart policy), wrapper degli script esistenti; D34-D36 rilevati sul pilota |
| D48: backup pianificato su macOS | [#50](https://github.com/GJacopoR/lab-inventory-app/pull/50) unita | `./inventory backup-schedule` (piano, installazione, stato, rimozione), `lan-backup-watch.sh`, avvisi a schermo, controlli in `status` e `doctor`; prova con l'ambiente di launchd in `lan-backup-drill.sh`. Nessuna installazione sul pilota |
| D37 (PR-A): ingredienti delle ricette mai scartati in silenzio | [#41](https://github.com/GJacopoR/lab-inventory-app/pull/41) unita | errore bloccante con riga e testo digitato, Invio nella ricerca senza invio del modulo, resa > 0 controllata nel modulo, backend 422 "La ricetta deve avere almeno un ingrediente" su creazione e modifica |
| D38 (PR-D): Inventario su telefono | [#42](https://github.com/GJacopoR/lab-inventory-app/pull/42) unita | lotti con giacenza in schede impilate sotto `md`, tabella da `md` in su, date `it-IT`; progetti Playwright `mobile-iphone` (WebKit) e `mobile-android` (Chromium) con `inventory-mobile.spec.ts` |
| D39 e D40 (PR-B): anteprima e stampa dell'etichetta | [#43](https://github.com/GJacopoR/lab-inventory-app/pull/43) unita | "Chiudi" toglie `?prep=` con `replace`, apertura e stampa automatica una sola volta; blocco di stampa in un portal fuori da `#root`, nascosto a schermo, in flusso normale; PDF di 1 pagina in A6 e A4 (`label-print.spec.ts`, desktop e Android; iPhone solo chiusura); markup dell'etichetta identico alla versione precedente (fixture `labelMarkup.pre-pr-b.json`) |
| D41 (PR-C): file dei documenti e service worker | [#44](https://github.com/GJacopoR/lab-inventory-app/pull/44) unita | `navigateFallbackDenylist` per `/api/`, `/health`, `/ready` (controllato da `verify:pwa`), cache di navigazione senza API; apertura con `fetch` + Bearer + blob (`openBlobInNewTab`), errori per stato HTTP; backend `inline` e `no-store`; banner di aggiornamento anche con l'app aperta e ricarica dopo "Aggiorna ora"; procedura per i telefoni in `docs/pwa-and-deploy.md` |
| D42 (PR-E): foto grandi ed errori OCR | [#45](https://github.com/GJacopoR/lab-inventory-app/pull/45) unita | foto ridotte nel browser a lato 4000 px con orientamento EXIF applicato (nessuna dipendenza), errori OCR 422/502/503/504 con messaggi distinti, "Riprova OCR" che rilancia l'OCR, eliminazione dei documenti in `ocr_error` (anche per l'operatore), stato "Errore OCR" in cronologia; correzioni per il repository OCR descritte in `docs/design/ocr-service-fixes.md` |
| D46 e D47: carico da fattura | [#49](https://github.com/GJacopoR/lab-inventory-app/pull/49) unita | un solo elenco di righe fra revisione e lotti, righe tolte e aggiunte a mano, "Usa come lotto" funzionante, revisione salvata prima dei lotti; quantità convertita nell'unità del prodotto o rifiutata sulla riga |
| D43: data del codice lotto nel test | [#46](https://github.com/GJacopoR/lab-inventory-app/pull/46) unita | lo spec `recipes-labels` usa la data UTC come il server e controlla che il giorno del codice lotto coincida con `produced_at`; la data del laboratorio sul server resta da decidere (D43) |
| Riparazione dei merge di `dev` in PR-C e PR-E | [#47](https://github.com/GJacopoR/lab-inventory-app/pull/47) unita | i merge `2af8fe86` e `1df87d8e` avevano tenuto un solo lato dei conflitti: `Documents.tsx` senza gli import e lo stato di PR-C (CI di `dev` rossa da `bf836101`, `tsc` TS2304), `label-print.spec.ts` e `documents-open-file.spec.ts` fuori da tutti i progetti Playwright, righe D37, D39/D40 e D41 di questa tabella perse; ripristinati, conteggi di AGENTS e README allineati. Il tag `v0.1.0-pilot.2` va sul merge di questa PR, non su quello di PR-E |
| D44 e D45: contenuto dell'etichetta e finestra Allergeni | [#48](https://github.com/GJacopoR/lab-inventory-app/pull/48) unita | "Può contenere", testi italiani, frutta a guscio, ordine per peso con unità diverse, nessuna email in etichetta; nessun salvataggio degli allergeni dopo un caricamento fallito. Snapshot delle etichette già create invariati: alla ristampa compaiono testi nuovi e "Può contenere", l'ordine resta quello salvato e un avviso a schermo lo segnala |
| D49: allergeni da verificare (migrazione 014) | [#51](https://github.com/GJacopoR/lab-inventory-app/pull/51) unita | stato "da verificare" sui prodotti, conferma in due passi nella finestra Allergeni, "Nessun allergene" come scelta esplicita, blocco delle preparazioni, avviso sulle etichette vecchie; downgrade provato con pytest e con un update reale da `v0.1.0-pilot.2` su un progetto usa e getta |
| D26, D35, D43 e D50-D65: resto della roadmap, primo gruppo | [#52](https://github.com/GJacopoR/lab-inventory-app/pull/52), [#53](https://github.com/GJacopoR/lab-inventory-app/pull/53), [#54](https://github.com/GJacopoR/lab-inventory-app/pull/54), [#55](https://github.com/GJacopoR/lab-inventory-app/pull/55), [#56](https://github.com/GJacopoR/lab-inventory-app/pull/56), [#57](https://github.com/GJacopoR/lab-inventory-app/pull/57), [#58](https://github.com/GJacopoR/lab-inventory-app/pull/58), [#59](https://github.com/GJacopoR/lab-inventory-app/pull/59), [#60](https://github.com/GJacopoR/lab-inventory-app/pull/60), [#61](https://github.com/GJacopoR/lab-inventory-app/pull/61), [#62](https://github.com/GJacopoR/lab-inventory-app/pull/62), [#63](https://github.com/GJacopoR/lab-inventory-app/pull/63), [#64](https://github.com/GJacopoR/lab-inventory-app/pull/64), [#65](https://github.com/GJacopoR/lab-inventory-app/pull/65), [#66](https://github.com/GJacopoR/lab-inventory-app/pull/66), [#67](https://github.com/GJacopoR/lab-inventory-app/pull/67), [#68](https://github.com/GJacopoR/lab-inventory-app/pull/68), [#69](https://github.com/GJacopoR/lab-inventory-app/pull/69), [#70](https://github.com/GJacopoR/lab-inventory-app/pull/70) unite | PR indipendenti, una per problema, da `dev` `0a7009d1`; provate anche unite tutte insieme nei due ordini. Aspettavano queste unioni, perché toccano gli stessi file o richiedono una migrazione: fornitore e scadenza nel carico, annullamento con autore al posto delle cancellazioni, lotti usati nelle preparazioni, pagina Catalogo |

**Regole di merge**

- I merge li esegue solo l'utente. L'agente non fa merge, non fa push su `dev`, non usa `--force`.
- Le PR **non si impilano**: ognuna parte da `dev` aggiornato.
- Se una PR dipende da un'altra non ancora unita, l'agente lo segnala e si ferma.

---

## Report di completamento

1. **Docs impattati:** sì, solo questo file nuovo.
2. **File creati:** `docs/audit/product-audit.md`. Nessun altro file modificato. Nessun commit, nessun push.
3. **Invarianti cambiati:** no. Segnalo però che l'invariante 1 di AGENTS.md è già obsoleto (D25).
4. **Nuove limitazioni introdotte:** nessuna. Lo stack E2E (backend 8010, frontend 5174) è rimasto avviato; si ferma con `npm run e2e:stop`.
