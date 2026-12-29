# Ricette, preparazioni ed etichette su PostgreSQL — progettazione (PR-12, fase 0)

Stato: **approvata dall'utente il 2026-12-09: opzione A con tutti i default di §7** (Q-R1…Q-R9).
L'implementazione segue il piano di §6 (PR-12a, PR-12b, PR-12c), una PR alla volta: PR-12a
(backend, migrazione 013, API) e PR-12b (interfaccia sul backend) sono unite; PR-12c (import dei
dati locali, endpoint `POST /recipes/import` approvato dall'utente) è in revisione. PR-12b ha avuto un
perimetro ridotto deciso dall'utente: nessuna modifica a `db.ts`, nessuna cache Dexie nuova e
nessuna ristampa offline (la cache `cache_preparations` di §5 e Q-R5 è rimandata). La PR-12d (consumo FEFO) non è nel piano finché non viene decisa a parte (Q-R1).
Riferimenti: audit [`docs/audit/product-audit.md`](../audit/product-audit.md), voce D06 (resto)
e roadmap PR-12 (14F); decisione Q2 (PostgreSQL unica fonte di verità, Dexie cache in sola lettura).

Obiettivo: portare ricette, preparazioni ed etichette nel backend, così che siano condivise tra
utenti e dispositivi, legate ai prodotti e ai lotti reali del magazzino e protette dal backup
del server; poi togliere da Dexie le ultime scritture di dati di dominio.

---

## 1. Stato attuale (verificato nel codice)

### 1.1 Dove vivono i dati

| Dato | Dove | Chi scrive | Evidenza |
|---|---|---|---|
| Prodotti, fornitori, lotti, movimenti, documenti | PostgreSQL | backend | `backend/app/models.py`; Inventario in sola lettura da `GET /inventory` (PR-6) |
| Ricette e righe ingrediente | Dexie `recipes`, `recipeIngredients` | `src/repositories/recipeRepository.ts` (`createRecipe`, `updateRecipeWithIngredients`, `deleteRecipe`) | pagine `Recipes.tsx`, `RecipeDetail.tsx`, hook `useRecipes.ts` |
| Preparazioni (snapshot per l'etichetta) | Dexie `recipePreparations` | `createRecipePreparation` | `RecipeDetail.tsx` → `/labels?prep=<id>`; `Labels.tsx` legge `db.recipePreparations` |
| "Articoli" usati come ingredienti, con allergeni | Dexie `inventoryItems`, `inventoryLots` | **solo il seed di sviluppo** (`seedDemoInventory`, PR-5/PR-6) | `inventoryRepository.ts:listAggregatedItems`; `createItem` non esportato |
| Lotti di produzione (`productionBatches`) e movimenti locali | Dexie | `prepareRecipe` | **nessuna pagina la chiama** (`useRecipes.prepare` non è usato) |
| Backup | JSON delle 10 tabelle locali | `backupRepository.ts` | non include PostgreSQL; il backup del server (PR-10c) non include le ricette |

### 1.2 Conseguenze

1. **In produzione le ricette non hanno ingredienti selezionabili**: il selettore usa
   `inventoryItems` di Dexie, che una build di produzione non riempie mai (seed solo in sviluppo,
   audit D29). Gli ingredienti non sono i prodotti del magazzino PostgreSQL.
2. **Ricette e preparazioni sono del singolo dispositivo**: un altro utente o un altro tablet non
   le vede; svuotare i dati del browser le cancella; il backup notturno del server non le salva.
3. **Codici lotto non univoci**: `generateLotCode` numera `LAAAAMMGG-NN` contando le preparazioni
   *di quel dispositivo*; due dispositivi producono lo stesso codice nello stesso giorno.
4. **Allergeni e nome in etichetta** esistono solo sugli articoli Dexie (`labelMetadata`); i
   prodotti PostgreSQL non li hanno.
5. **La preparazione non scarica il magazzino**: oggi crea solo lo snapshot dell'etichetta. Il
   consumo FEFO (`prepareRecipe`) esiste nel codice ma è scollegato dall'interfaccia, lavora sui
   lotti Dexie e non converte le unità (ricetta in `g`, lotto in `kg`).
6. Operatore e codice dello stabilimento (`operatorName`, `plantCode`) sono testo libero o vuoti;
   l'app va distribuita a più aziende, quindi il codice dello stabilimento deve essere configurabile.
7. Nel backend esiste la tabella `unit_conversions` (fattori di conversione), mai usata da un'API.

### 1.3 Cosa resta invariato

- `LabelPreviewModal` resta l'unica fonte dell'anteprima e della stampa (invariante 2 di
  AGENTS.md): cambia la provenienza dei dati, non il componente. La forma dello snapshot
  (`RecipePreparation`: ingredienti, allergeni, scadenza, conservazione, valori nutrizionali)
  resta quella attuale, così le etichette stampate prima e dopo sono uguali.
- La stampa automatica con `?prep=` (invariante 6) resta.

---

## 2. Requisiti

| # | Requisito |
|---|---|
| R1 | Ricette, righe ingrediente e preparazioni in PostgreSQL, con le stesse regole RBAC dell'interfaccia attuale e controlli lato server |
| R2 | Gli ingredienti sono **prodotti del magazzino** (`products.id`); il prodotto porta nome in etichetta e allergeni (14 allergeni UE, "può contenere") |
| R3 | Codice lotto della preparazione generato dal server, univoco per installazione |
| R4 | Snapshot dell'etichetta immutabile e salvato nel DB: una ristampa produce la stessa etichetta anche se nel frattempo cambiano ricetta o prodotti |
| R5 | Tracciabilità: ricette e preparazioni non si cancellano se hanno storia (archiviazione); le preparazioni si annullano, non si eliminano (in attesa di Q11 dell'audit) |
| R6 | Dati locali esistenti (ricette e preparazioni nei browser) importabili una volta, in modo idempotente, con un rapporto |
| R7 | Nessun percorso, nome di azienda o codice fisso: stabilimento e prefisso del lotto configurabili per installazione |
| R8 | Migrazione Alembic reversibile, `alembic check` senza drift (invariante 8), test pytest ed E2E |

---

## 3. Opzioni

### Opzione A — Ricette ed etichette sul backend, magazzino invariato (consigliata come primo passo)

Tabelle nuove per ricette, ingredienti e preparazioni; allergeni sul prodotto; codice lotto dal
server; frontend che legge e scrive solo via API (Dexie solo cache di lettura, come per le altre
entità). La preparazione **non** scarica il magazzino, come oggi.

- Pro: risolve i problemi 1-4, 6 e la perdita di dati; comportamento dell'interfaccia invariato;
  rischio basso sul ledger dei movimenti.
- Contro: la giacenza non riflette ciò che si consuma in produzione (come oggi).

### Opzione B — A + consumo FEFO alla preparazione

Alla conferma di una preparazione il server crea, in una transazione con lock di riga, movimenti
`OUT` sui lotti degli ingredienti in ordine di scadenza (FEFO), con conversione di unità; rifiuta
con 409 se la giacenza non basta (regola Q3 già in vigore per gli scarichi).

- Pro: giacenza vera, tracciabilità lotto ingrediente → preparazione (utile per HACCP).
- Contro: richiede la conversione di unità affidabile (oggi nessuna API la usa), decide come
  trattare le ricette con quantità indicative, cambia il comportamento per gli operatori
  (una preparazione può essere rifiutata per giacenza insufficiente).

### Opzione C — B + il prodotto preparato entra in magazzino

La preparazione crea anche un lotto (`IN`) di un prodotto "semilavorato" con il codice lotto
della preparazione. Completa la tracciabilità a valle ma richiede di modellare i semilavorati
come prodotti: va decisa con i report (Q4) e la normativa (Q11) dell'audit.

**Raccomandazione:** A subito (PR-12a-PR-12c), B come PR separata dopo una decisione esplicita
(Q-R1), C rimandata.

---

## 4. Modello dei dati (opzione A, migrazione 013)

| Tabella / colonna | Tipo | Vincoli e note |
|---|---|---|
| `products.label_name` | `varchar(200)` null | Nome in etichetta (default: `name`) |
| `products.allergens` | `varchar(40)[]` not null default `{}` | Sottoinsieme dei 14 allergeni UE (stessi codici di `AllergenTag`); CHECK sui valori ammessi |
| `products.may_contain` | `varchar(40)[]` not null default `{}` | Tracce ("può contenere"), stessi codici |
| `products.allergens_verified_at`, `products.allergens_verified_by` | timestamptz null, FK users `ON DELETE SET NULL` | Migrazione 014 (D49): conferma degli allergeni, NULL = da verificare. Senza conferma nessuna preparazione |
| `recipes` | `id`, `name` (200), `description` (text null), `expected_yield` `numeric(14,3)` > 0, `yield_unit` (20), `archived_at` timestamptz null, `created_by` FK users, `created_at`, `updated_at` | `UNIQUE(lower(name))` tra le ricette non archiviate |
| `recipe_ingredients` | `id`, `recipe_id` FK `ON DELETE CASCADE`, `product_id` FK `ON DELETE RESTRICT`, `quantity` `numeric(14,3)` > 0, `unit` (20), `position` int | `UNIQUE(recipe_id, product_id)`; un prodotto usato in una ricetta non si cancella (409, come per i lotti) |
| `recipe_preparations` | `id`, `recipe_id` FK `RESTRICT`, `lot_code` (40) **UNIQUE**, `produced_at` date, `produced_quantity` `numeric(14,3)` > 0, `produced_unit`, `net_quantity_label` null, `shelf_life_preset`, `date_type`, `storage_condition` (CHECK sugli enum attuali), `expires_at` date, `operator_user_id` FK users, `operator_name` (snapshot), `plant_code` (snapshot), `snapshot` **jsonb** not null (ingredienti, allergeni, valori nutrizionali, nomi), `voided_at` null, `void_reason` null, `created_at` | Snapshot immutabile (nessun UPDATE salvo l'annullamento) |
| `preparation_lots` | `id`, `preparation_id`, `product_id`, `lot_id` FK `RESTRICT`, `lot_number` (100, il numero di allora), `added_by`, `added_at`, `removed_by` null, `removed_at` null | Migrazione 017 (D69). Un lotto attivo una volta sola per preparazione; righe mai cancellate né riscritte |
| `lot_code_counters` | `day` date PK, `last_value` int | Numerazione giornaliera atomica (`INSERT … ON CONFLICT DO UPDATE … RETURNING`) |

**Lotti degli ingredienti (D69, decisione del 2026-12-26).** Una preparazione può indicare i lotti di magazzino
usati per ogni ingrediente: si registrano, non si consumano. Nessuna quantità, nessun movimento, le giacenze
restano quelle; senza lotto o con un lotto scaduto l'app avvisa e la preparazione si fa lo stesso. I lotti
non entrano nello snapshot né nell'etichetta. Il consumo FEFO (PR-12d) resta fuori dal piano. Regole ed
endpoint: `docs/architecture.md`, "Lots used in preparations and search by lot".

Configurazione per installazione: variabili d'ambiente del backend, che nel rilascio LAN
arrivano da `lan.conf` attraverso `compose.yaml` (non sono segreti):
`LABEL_PLANT_CODE` (codice stabilimento, default vuoto) e `LOT_CODE_PREFIX` (default `L`,
formato `<prefisso>AAAAMMGG-NN`).

Il formato dello snapshot è quello del tipo `RecipePreparation` del frontend, salvato in JSON:
il frontend lo passa a `LabelPreviewModal` senza trasformazioni. Gli ingredienti sono in ordine di peso
decrescente, con conversione delle unità (`LABEL_WEIGHT_G`, audit D44); l'operatore resta nello snapshot
ma non viene stampato. Contenuto dell'etichetta: `docs/decisions/003-label-preview-flow.md`.

---

## 5. API (opzione A)

| Metodo e percorso | Capability | Note |
|---|---|---|
| `GET /recipes`, `GET /recipes/{id}` | `canRead` | Con righe, nomi dei prodotti e disponibilità (giacenza per prodotto da `GET /inventory`, solo informativa) |
| `POST /recipes`, `PUT /recipes/{id}` | `canCreate` / `canEdit` | Righe sostituite in blocco, in una transazione; prodotti inesistenti → 422 |
| `POST /recipes/{id}/archive` | `canDelete` | Archiviazione; `DELETE` solo se la ricetta non ha preparazioni |
| `PATCH /products/{id}` (campi etichetta) | `canEdit` | `label_name`, `allergens`, `may_contain` |
| `POST /recipes/{id}/preparations` | `canCreate` | Il server calcola scadenza, codice lotto, snapshot e operatore (utente autenticato) |
| `GET /preparations`, `GET /preparations/{id}` | `canRead` | Archivio e ristampa (Etichette); `canPrintLabels` per tutti i ruoli resta |
| `POST /preparations/{id}/void` | `canDelete` | Annullamento con motivo; l'etichetta resta consultabile con la dicitura "annullata" |

Tutte paginate e ordinate (`ORDER BY id`, audit D30). La pagina Etichette legge dal server; la
cache Dexie `cache_preparations` (sola lettura) permette di rivedere e ristampare offline le
etichette già scaricate (Q-R5).

---

## 6. Piano in PR

| PR | Contenuto | Verifica | Stima |
|---|---|---|---|
| PR-12a | Backend: migrazione 013 (campi etichetta sui prodotti, ricette, ingredienti, preparazioni, contatore dei lotti), modelli, API, RBAC, configurazione `LABEL_PLANT_CODE`/`LOT_CODE_PREFIX` | pytest (vincoli, RBAC, codice lotto univoco con richieste concorrenti, snapshot immutabile), job `migrations` (upgrade/downgrade/check) | 2 giorni |
| PR-12b | Frontend: Ricette, dettaglio, preparazione ed Etichette via API; ingredienti scelti tra i prodotti del backend; editor di allergeni del prodotto; cache `cache_recipes`/`cache_preparations` in Dexie v3 (sensibile: `db.ts`); `LabelPreviewModal` invariato | vitest, E2E nuovi (ricetta → preparazione → etichetta → ristampa da un secondo contesto del browser), controllo della stampa | 2-3 giorni |
| PR-12c | Import una tantum dei dati locali dalla pagina Migrazione: ricette (ingredienti abbinati ai prodotti per nome esatto, i non abbinati nel rapporto), preparazioni storiche come snapshot con il loro codice lotto (in caso di collisione con un codice esistente, suffisso `-dev<n>` nel rapporto); idempotente. Poi le tabelle Dexie `recipes`, `recipeIngredients`, `recipePreparations`, `inventoryItems`, `inventoryLots`, `inventoryMovements`, `productionBatches` diventano di sola lettura e il backup JSON le documenta come legacy | vitest con fake-indexeddb (doppio import = 0 nuovi), E2E di import | 1,5 giorni |
| PR-12d (opzionale, Q-R1) | Consumo FEFO alla preparazione con conversione di unità | pytest su FEFO, unità, 409 per giacenza, concorrenza | 2 giorni |

Totale A: **3 PR, 5,5-6,5 giorni**; con B **4 PR, circa 8 giorni**.

---

## 7. Decisioni (default proposti, approvati)

Decisione dell'utente (2026-12-09): **si adottano tutti i default della colonna "Default proposto"**.

| # | Domanda | Default proposto | Impatto se diverso |
|---|---|---|---|
| Q-R1 | La preparazione deve scaricare il magazzino (FEFO)? | **No in PR-12a-c** (come oggi); PR-12d separata se serve | Sì subito: PR-12d entra nel piano, servono fattori di conversione affidabili e le regole per giacenza insufficiente |
| Q-R2 | Il prodotto preparato entra in magazzino come lotto? | **No** (opzione C rimandata a Q4/Q11) | Sì: modellare i semilavorati come prodotti |
| Q-R3 | Allergeni sul prodotto con i 14 codici UE e "può contenere"? | **Sì**, modificabili da chi ha `canEdit` | Altra fonte (es. scheda fornitore): da progettare |
| Q-R4 | Formato del codice lotto | **`<prefisso>AAAAMMGG-NN`**, prefisso configurabile (default `L`), numerazione giornaliera per installazione | Formato aziendale diverso: diventa un modello configurabile |
| Q-R5 | Offline | **Scritture solo online** (come le altre entità, Q2); ristampa offline delle etichette già scaricate dalla cache | Preparazioni offline: coda di sincronizzazione e codici lotto provvisori, molto più complesso |
| Q-R6 | Dati locali esistenti | **Import una tantum dalla pagina Migrazione** (solo admin), abbinamento per nome esatto, rapporto | Ripartire da zero: niente PR-12c, ricette ricreate a mano |
| Q-R7 | Cancellazioni | **Archiviazione** delle ricette con preparazioni; preparazioni **annullate**, mai eliminate | Cancellazione fisica: perdita di tracciabilità (vedi Q11) |
| Q-R8 | Operatore e stabilimento | Operatore = **utente autenticato** (nome salvato nello snapshot); stabilimento = `LABEL_PLANT_CODE` dell'installazione | Testo libero per preparazione (come oggi) |
| Q-R9 | Valori nutrizionali | **Restano facoltativi nello snapshot** come oggi; nessun calcolo automatico | Calcolo dai prodotti: servono i valori per 100 g su ogni prodotto |

---

## 8. Rischi e verifiche

| Rischio | Mitigazione | Verifica |
|---|---|---|
| Etichette diverse prima e dopo la migrazione | Snapshot con la stessa forma di `RecipePreparation`, `LabelPreviewModal` invariato | Confronto visivo e di stampa di un'etichetta importata e di una nuova (invariante 2) |
| Codici lotto duplicati con preparazioni contemporanee | Contatore con `INSERT … ON CONFLICT … RETURNING` nella stessa transazione; `UNIQUE(lot_code)` | pytest con richieste concorrenti |
| Import che duplica o perde dati | Chiave di idempotenza sull'id locale (colonna `legacy_id` nullable e univoca), rapporto | Doppio import = 0 nuovi; conteggi |
| Ingredienti locali non abbinabili ai prodotti | Abbinamento solo per nome esatto, i non abbinati restano nel rapporto e la ricetta si importa senza quella riga (segnalata) | Rapporto dell'import nell'E2E |
| Modifica di `db.ts` (sensibile) | Dexie v3 solo con tabelle `cache_*` nuove; tabelle legacy invariate | `db.test.ts`, backup e migrazione invariati |
| Prodotti cancellati usati nelle ricette | FK `RESTRICT` e 409 come per i lotti | pytest |

---

## 9. Riferimenti

- Codice attuale: `src/repositories/recipeRepository.ts`, `src/repositories/inventoryRepository.ts`,
  `src/hooks/useRecipes.ts`, `src/pages/Recipes.tsx`, `src/pages/RecipeDetail.tsx`,
  `src/pages/Labels.tsx`, `src/components/ui/LabelPreviewModal.tsx`, `src/domain/recipeTypes.ts`,
  `src/domain/inventoryTypes.ts`, `src/repositories/db.ts`, `src/repositories/backupRepository.ts`
- Backend: `backend/app/models.py` (`Product`, `Lot`, `Movement`, `UnitConversion`), migrazione 012
- Decisioni: `docs/decisions/003-label-preview-flow.md`, `docs/decisions/006-dexie-backend-cache.md`
- Audit: D06, D10 (cancellazioni e tracciabilità), Q2, Q3, Q4, Q11
