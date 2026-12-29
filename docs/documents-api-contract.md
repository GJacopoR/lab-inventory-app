# Documenti API Contract — OCR e Review (M1B-B-SYNC-14A / 14B)

Questo documento definisce i contratti API per l'OCR e la review dei documenti.
Si applica al backend FastAPI montato su `/api/v1`.

---

## 1. POST /documents/{id}/ocr

Esegue l'OCR sul file di un documento e persiste il risultato sul record del documento.

### Endpoint
```
POST /api/v1/documents/{document_id}/ocr
```

### Autenticazione
Richiede capability `canCreate` (ruolo operatore o admin). Restituisce 403 per lettura, 401 se non autenticato.

### Path parameter
| Parametro | Tipo | Descrizione |
|-----------|------|-------------|
| `document_id` | int | ID del documento (esistente, con file caricato) |

### Risposta 200 OK — OCR già completato (idempotente)
Se il documento ha già un risultato OCR (`ocr_header_json` presente), restituisce il record esistente senza rieseguire l'OCR. Lo stato e la `review_version` non cambiano.

### Risposta 200 OK — OCR eseguito
Esegue l'OCR sul file archiviato, salva `raw_text`, `ocr_header_json`, `ocr_items_json`, `ocr_engine`, `ocr_processing_ms`, imposta `status = "ocr_done"` e restituisce il record aggiornato.

### Errori
| Status | Condizione |
|--------|------------|
| 404 | Documento non trovato, o file del documento assente sullo storage |
| 409 | OCR già in corso su questo documento (e non scaduto) |
| 400 | Percorso file non valido (tentativo path traversal) |
| 413 | File troppo grande per l'OCR (> 50 MB) |
| 422 | File non elaborabile: il servizio OCR ha risposto 4xx (dettaglio inoltrato), oppure ha rifiutato un'immagine oltre il limite di pixel ("Immagine troppo grande per l'OCR (N megapixel)…", D42) |
| 502 | Il servizio OCR non è riuscito a elaborare il documento (5xx dell'OCR, messaggio generico) |
| 503 | Servizio OCR non raggiungibile (connessione rifiutata) — prima di D42 era 502 |
| 504 | Timeout nell'elaborazione OCR |

In ogni caso di errore il documento resta in `ocr_error` con il messaggio in `ocr_error`; si può
rilanciare l'OCR (stesso endpoint) o eliminarlo (`DELETE /api/v1/documents/{id}`).
Nessuno stack trace, URL interno o corpo grezzo di un 5xx del servizio OCR viene esposto al client.

### Recupero stato "processing" scaduto
Se il documento è in `status = "processing"` da più di `ocr_extract_timeout_seconds + 30s` (default 60 + 30 = 90s), si considera scaduto (es. backend interrotto durante l'OCR) e l'OCR viene rieseguito.

---

## 2. GET /documents/{id}/ocr/result

Restituisce il risultato OCR salvato per un documento, nello schema del contratto OCR (`docs/ocr-api-contract.md`).

### Endpoint
```
GET /api/v1/documents/{document_id}/ocr/result
```

### Autenticazione
Richiede capability `canCreate`.

### Risposta 200 OK
```json
{
  "rawText": "DDT-2024-001\nEurofish Napoli S.r.l.\n...",
  "header": {
    "documentNumber": "DDT-2024-001",
    "documentDate": "2024-01-15",
    "supplierName": "Eurofish Napoli S.r.l.",
    "supplierConfidence": "high",
    "supplierNeedsReview": false,
    "supplierSource": "explicit",
    "recipientName": null,
    "recipientConfidence": null,
    "documentLotCode": null,
    "documentLotCodeSource": null,
    "documentLotCodeNeedsReview": false,
    "notes": null,
    "needsReview": true
  },
  "items": [
    {
      "id": "i1",
      "productName": "Branzino fresco",
      "quantity": 10.5,
      "unit": "kg",
      "lotCode": "LOT-20240115-001",
      "lotCodeSource": "item",
      "lotCodeNeedsReview": false,
      "suggestedLotCode": null,
      "suggestedLotCodeSource": null,
      "expiryDate": null,
      "notes": null,
      "confidence": "high",
      "needsReview": false,
      "reviewReasons": null,
      "reviewCodes": null,
      "reviewMessages": null
    }
  ],
  "engine": "paddleocr",
  "processingTimeMs": 1234
}
```

### Errori
| Status | Condizione |
|--------|------------|
| 404 | Documento non trovato, o nessun risultato OCR disponibile |

---

## 3. PUT /documents/{id}/review

Salva la review dell'operatore sul risultato OCR con ottimismo lock su `review_version`.

### Endpoint
```
PUT /api/v1/documents/{document_id}/review
```

### Autenticazione
Richiede capability `canCreate`.

### Request Body
```json
{
  "header": {
    "documentNumber": "DDT-2024-001",
    "documentDate": "2024-01-15",
    "supplierName": "Eurofish Napoli S.r.l.",
    "notes": "Consegna urgente",
    "needsReview": false,
    "supplierNeedsReview": false,
    "documentLotCodeNeedsReview": false
  },
  "items": [
    {
      "productName": "Branzino fresco",
      "quantity": 10.5,
      "unit": "kg",
      "lotCode": "LOT-20240115-001",
      "expiryDate": "2024-01-22",
      "notes": "",
      "confidence": "high",
      "needsReview": false
    }
  ],
  "version": 0
}
```

- `header`: oggetto con campi noti opzionali e tipi controllati. Campi extra ammessi (es. `originalValues`, `isModified`, e la scelta del fornitore del carico `lotSupplierId`, `lotSupplierName`, `noSupplier`, gestiti dal frontend).
- `items`: lista (max 500) di oggetti. Campi noti: `productName`, `quantity`, `unit`, `lotCode`, `expiryDate`, `notes`, `confidence`, `needsReview`, `lotCodeNeedsReview`, `lotCodeSource`, `suggestedLotCode`, `suggestedLotCodeSource`. Tipi controllati; campi extra ammessi.
- `version`: versione `review_version` letta dal client (ottimismo lock).

### Validazione strutturale
- `header` deve essere un oggetto; `items` deve essere una lista.
- Ogni item deve essere un oggetto con tipi controllati (`quantity` numerico, `confidence` in `high\|medium\|low` se presente).
- Item non-oggetto o `quantity` non numerica → 422.
- Più di 500 item → 422.
- Payload totale > 1 MB → 413.

### Risposta 200 OK
Record del documento aggiornato con:
- `review_version` incrementato di 1
- `status = "reviewed"`
- `reviewed_by` = ID utente corrente
- `reviewed_at` = timestamp corrente
- `reviewed_header_json` / `reviewed_items_json` salvati

### Errori
| Status | Condizione |
|--------|------------|
| 404 | Documento non trovato |
| 409 | Documento in stato `linked` (lotti già creati: "Review non modificabile: i lotti di questo documento sono già stati creati.") o `processing` (OCR in corso). Se il carico è stato annullato il messaggio dice di caricare di nuovo il documento (D67). Nessun dato modificato (audit D04) |
| 409 | OCR non completato (`ocr_header_json` assente) oppure `version` obsoleta (versione corrente inclusa nel dettaglio) |
| 403 | Utente senza capability `canCreate` |
| 422 | Struttura request non valida |
| 413 | Payload oltre il limite (1 MB) |

### Lock ottimistico
L'update è atomico:
```sql
UPDATE documents
SET reviewed_header_json = :h, reviewed_items_json = :i,
    review_version = review_version + 1,
    reviewed_by = :u, reviewed_at = :now, status = 'reviewed'
WHERE id = :id AND review_version = :version
  AND status IN ('ocr_done', 'reviewed')
```
Se 0 righe aggiornate → 409 (versione obsoleta, gara concorrente: una sola richiesta vince; oppure documento passato nel frattempo a `linked` da una create-lots concorrente).

Un documento `linked` non può tornare `reviewed` per nessuna via: la review risponde 409, `PATCH /documents/{id}` ignora `status` (campo protetto) e rifiuta con 400 valori diversi da `draft`/`saved`, `POST /ocr` su un documento con OCR già fatto restituisce il risultato esistente senza cambiare stato.

### Originali OCR
Le colonne `raw_text` e `ocr_*` **non vengono mai modificate** dalla review.

---

## 4. GET /documents/{id}/review

Restituisce la review salvata per un documento.

### Endpoint
```
GET /api/v1/documents/{document_id}/review
```

### Autenticazione
Richiede capability `canCreate`.

### Risposta 200 OK
```json
{
  "header": {
    "documentNumber": "DDT-2024-001",
    "supplierName": "Eurofish Napoli S.r.l."
  },
  "items": [
    {
      "productName": "Branzino fresco",
      "quantity": 10.5,
      "unit": "kg"
    }
  ],
  "version": 1,
  "reviewed_at": "2024-01-16T10:30:00Z",
  "reviewed_by": 42
}
```

### Errori
| Status | Condizione |
|--------|------------|
| 404 | Documento non trovato, o nessuna review salvata (`reviewed_header_json` assente) |

---

## 5. Documento e file (GET, PATCH, DELETE)

Un documento nasce solo da `POST /documents/upload` (`canCreate`), che accetta solo PDF, PNG e JPEG:
nome su disco, percorso e stato li decide il server. `POST /documents`, che prendeva percorso, tipo e
stato dal client, è stato tolto (D55): risponde **405**.

### GET /documents/{id}

Richiede `canRead`. Senza `canCreate` (ruolo lettura) `raw_text`, `ocr_header_json` e
`ocr_items_json` sono sempre `null`: OCR e revisione sono di chi crea (decisione Q14).

### GET /documents/{id}/file

Richiede `canRead`. Serve il file solo se sta dentro `UPLOAD_DIR` (altrimenti **400**) ed è PDF, PNG o
JPEG (altrimenti **415**, mai HTML: può capitare solo con righe create prima di D55), con
`Content-Disposition: inline`, `Cache-Control: private, no-store` e `X-Content-Type-Options: nosniff`.

### PATCH /documents/{id}

I seguenti campi sono **protetti** e non modificabili tramite PATCH generico (gestiti esclusivamente dagli endpoint OCR/review):

`status`, `review_version`, `reviewed_by`, `reviewed_at`, `reviewed_header_json`, `reviewed_items_json`, `raw_text`, `ocr_header_json`, `ocr_items_json`, `ocr_engine`, `ocr_processing_ms`, `ocr_error`, `created_at`, `updated_at`, `id`.

Tentativi di scriverli vengono ignorati.

### DELETE /documents/{id}

Elimina il documento e il suo file (il file resta se è fuori da `UPLOAD_DIR` o se lo usa anche un
altro documento, D55). Il file si toglie solo dopo il commit. `canDelete` (admin): qualsiasi documento
senza merce caricata. `canCreate`
(operatore): **solo** un documento in `ocr_error` (D42, nessun lotto collegato); per gli altri
**403** "Puoi eliminare solo i documenti con errore OCR; per gli altri serve un amministratore.".
Ruolo lettura: 403. Documento inesistente: 404. Documento `linked`, o citato da un movimento anche
annullato: **409** `{"code": "document_in_use", "message"}`, riga e file restano (D67).

---

## 6. POST /documents/{id}/create-lots

Crea lotti e movimenti di carico (IN) da un documento revisionato, in una
transazione atomica unica.

### Endpoint
```
POST /api/v1/documents/{document_id}/create-lots
```

### Autenticazione
Richiede capability `canCreate` (ruolo operatore o admin). Restituisce 403 per
lettura, 401 se non autenticato.

### Path parameter
| Parametro | Tipo | Descrizione |
|-----------|------|-------------|
| `document_id` | int | ID del documento (deve essere in stato `reviewed`) |

### Request Body
```json
{
  "supplierId": 1,
  "items": [
    {
      "lineIndex": 0,
      "productId": 42,
      "lotNumber": "LOT-20240115-001",
      "quantity": 10.5,
      "unit": "kg",
      "expiryDate": "2024-06-30"
    },
    {
      "lineIndex": 1,
      "newProduct": {
        "name": "Branzino fresco",
        "unit": "kg",
        "sku": "BNZ-001",
        "defaultSupplierId": 1
      },
      "lotNumber": "LOT-20240115-002",
      "quantity": 5,
      "unit": "kg",
      "noExpiry": true
    }
  ]
}
```

- `supplierId` (opzionale): fornitore comune applicato a tutti i lotti.
- `items`: lista (max 500) di righe. Per ogni riga specifica **o** `productId`
  (prodotto esistente) **o** `newProduct` (prodotto da creare ex-novo), mai entrambi.
- `lotNumber`: se omesso, viene generato automaticamente come
  `LOT-{document_id}-{lineIndex}`.
- `quantity`: deve essere > 0, finita, con al massimo 3 decimali e meno di 11 cifre intere
  (colonna `numeric(14,3)`, PR-9). Il rumore della virgola mobile (es. `0.30000000000000004`)
  viene arrotondato a 3 decimali; un valore con più decimali significativi (es. `1.2345`) dà 422.
- `unit`: deve essere tra `kg`, `g`, `l`, `ml`, `pz`. È l'unità della riga: lotto e movimento si salvano
  nell'unità del prodotto (`default_unit`) e la quantità viene convertita (`backend/app/units.py`, D47).
  Es. `500` `g` su un prodotto in `kg` → lotto e movimento `0.5`; la nota del movimento conserva la
  quantità del documento. Si convertono solo kg/g e l/ml. `createdLots[].unit` è l'unità del prodotto.
- `newProduct.unit`: una delle stesse unità, anche scritta per esteso (`Litri` → `l`).
- `expiryDate`: formato ISO (YYYY-MM-DD), salvata come mezzanotte UTC. Obbligatoria, salvo `noExpiry`.
- `noExpiry`: `true` = "senza scadenza" per scelta (D66), alternativa a `expiryDate`; salvata in `lots.no_expiry`.

### Validazione di business
| Regola | Errore |
|--------|--------|
| `quantity <= 0` | 422 con `lineIndex` |
| `unit` non in `kg/g/l/ml/pz` | 422 con `lineIndex` |
| Unità della riga non convertibile in quella del prodotto (es. `pz` su un prodotto in `kg`), o più di 3 decimali dopo la conversione | 422 `{"code": "unit_mismatch", "lineIndex", "message"}` |
| `newProduct.unit` sconosciuta | 422 `{"code": "invalid_unit", "lineIndex", "message"}` |
| `expiryDate` non parsabile | 422 con `lineIndex` |
| Né `expiryDate` né `noExpiry` | 422 `expiry_missing` con `lineIndex`: nessun lotto creato |
| `expiryDate` e `noExpiry` insieme | 422 `expiry_conflict` con `lineIndex` |
| `quantity` non finita, con più di 3 decimali o ≥ 10^11 | 422 (errore di validazione Pydantic) |
| `lotNumber` già esistente per quel prodotto (salvo che i suoi movimenti siano tutti annullati, sotto) | 409 "Riga N: lotto già esistente '...'" (N conta da 1, come le schede della revisione) |
| `newProduct.sku` già usato da un altro prodotto | 409 con `lineIndex` ("Riga N: SKU già esistente '...'") |
| più di 500 item | 422 |
| `productId` + `newProduct` entrambi presenti | 422 con `lineIndex` |
| nessuno dei due presenti | 422 con `lineIndex` |

### Risposta 201 Created
```json
{
  "documentId": 7,
  "status": "linked",
  "createdProducts": [
    { "lineIndex": 1, "productId": 100, "name": "Branzino fresco" }
  ],
  "createdLots": [
    { "lineIndex": 0, "lotId": 5, "lotNumber": "LOT-20240115-001", "productId": 42, "quantity": 10.5, "unit": "kg" },
    { "lineIndex": 1, "lotId": 6, "lotNumber": "LOT-20240115-002", "productId": 100, "quantity": 5, "unit": "kg" }
  ],
  "createdMovements": [
    { "lineIndex": 0, "movementId": 20, "type": "IN", "quantity": 10.5 },
    { "lineIndex": 1, "movementId": 21, "type": "IN", "quantity": 5 }
  ]
}
```

### Errori
| Status | Condizione |
|--------|------------|
| 404 | Documento non trovato |
| 409 | Documento non in stato `reviewed` (es. `draft`, `saved`, `ocr_done`) |
| 409 | Transizione `reviewed` → `linked` persa in gara concorrente (una richiesta vince) |
| 409 | Lotto `(productId, lotNumber)` o SKU di un nuovo prodotto già esistenti (con `lineIndex`); rollback totale |
| 403 | Utente senza capability `canCreate` |
| 422 | Struttura/regole di business non valide (con `lineIndex`) |
| 413 | Payload oltre 1 MB |

### Idempotenza
- Un documento già `linked` restituisce **200** con i lotti/movimenti già
  creati (recuperati dai movimenti non annullati con `document_id`), senza creare doppioni.
- Se i suoi movimenti sono tutti annullati (D67): **409** `{"code": "load_voided", "message"}`, che dice di
  caricare di nuovo il documento.
- Due richieste simultanee sullo stesso documento `reviewed`: una crea i
  lotti (201), l'altra riceve 409 (transizione `reviewed` → `linked` persa
  in gara concorrente) senza creare doppioni.

### Unicità lotto (PR-9, audit D08)
Dalla migrazione 012 il DB ha il vincolo `UNIQUE (product_id, lot_number)` sulla tabella
`lots`. Il controllo applicativo (SELECT prima dell'INSERT) resta come primo filtro; il
vincolo copre la gara tra due documenti diversi elaborati in parallelo con lo stesso
`(product_id, lot_number)`: la seconda richiesta attende il lock dell'indice, poi riceve
**409** "Riga N: lotto già esistente" e la sua transazione viene annullata per intero
(nessun prodotto, lotto o movimento creato; il documento resta `reviewed`).

Un lotto che ha movimenti, tutti annullati, si riusa (D67): stessa riga in `lots`, con quantità, fornitore
e scadenza del carico nuovo. Così un carico sbagliato si annulla e si rifà con lo stesso numero di lotto,
da un nuovo caricamento del documento (quello vecchio resta `linked`).

### Lock ottimistico
La transizione `reviewed` → `linked` è atomica:
```sql
UPDATE documents
SET status = 'linked', updated_at = now()
WHERE id = :id AND status = 'reviewed'
```
Due richieste simultanee sullo stesso documento: una crea i lotti (201),
l'altra riceve 409 senza creare doppioni.

### Originali OCR e review
Le colonne `raw_text`, `ocr_*`, `reviewed_*`, `review_version` non vengono
modificate da questo endpoint.

---

## 7. Errori comuni a tutta l'API (PR-4)

- **Errori strutturati**: alcuni 409 hanno `detail` come oggetto `{ "code": ..., "message": ... }` (più campi specifici). Il frontend mostra `detail.message` (`apiErrorMessage` in `src/util/online.ts`).
- **`integrity_conflict`** (409): qualunque violazione di vincolo DB non gestita dall'endpoint. La transazione viene annullata e la risposta non contiene SQL né nomi di tabelle o vincoli.
- **Movimenti** (`POST /api/v1/movements`, `POST /api/v1/movements/{id}/void`), regola di giacenza (decisione Q3):
  - uno scarico (`OUT`) oltre la giacenza → **409** `{"code": "insufficient_stock", "message", "available", "requested"}`;
  - la giacenza è quella di `GET /movements/stock` per la stessa coppia (prodotto, lotto): IN − OUT, confronto arrotondato a 6 decimali. Uno scarico **senza lotto** usa solo i movimenti senza lotto; la merce caricata su un lotto va scaricata indicando il lotto (altrimenti la riga senza lotto di `/stock` diventerebbe negativa);
  - l'annullamento di un carico è rifiutato con lo stesso 409 se la riga di giacenza diventerebbe negativa (`requested` = quantità del carico, `available` = giacenza attuale della riga);
  - gli scarichi concorrenti sono serializzati con `SELECT ... FOR UPDATE` sulla riga del prodotto e del lotto, nella stessa transazione;
  - `unit` nel `POST` (facoltativa, D70) è l'unità mostrata accanto alla quantità e non si salva: se non è più quella del prodotto → **409** `{"code": "product_unit_changed", "message"}`, con l'unità vecchia e la nuova nel testo, e nessuna conversione. "Kg." e `kg` sono la stessa unità; senza `unit` (app precedente) nessun controllo. Il prodotto si legge con `FOR KEY SHARE` (uno scarico prende `FOR UPDATE` dall'inizio, così due scarichi insieme non si bloccano a vicenda): fino al commit l'unità non cambia;
  - `lot_id` di un altro prodotto → **422** `{"code": "lot_not_of_product", "message"}` (D70);
  - `document_id` inesistente → **400** "Documento di riferimento non esistente" (come prodotto, fornitore e lotto di riferimento inesistenti nello stesso endpoint).
- **Annullamento dei movimenti (D67)**: `POST /movements/{id}/void` con `{"reason": "..."}` (`canDelete`; 3-500 caratteri senza gli spazi ai bordi, altrimenti **422**) → movimento con `voided_at`, `voided_by_name`, `void_reason`; già annullato → **409** `movement_voided`. Un movimento annullato non conta in nessuna giacenza né in `movements_count`, e non blocca la `quantity` del lotto (`PATCH /lots/{id}`). `DELETE /movements/{id}` risponde sempre **409** `movement_void_required`. `PATCH /movements/{id}` cambia solo `note` (**409** `movement_voided` su un annullato); un valore diverso negli altri campi → **409** `movement_immutable`, uno uguale è accettato. `created_by_name` è chi ha registrato il movimento (`null` prima della migrazione 016).
- **`DELETE /api/v1/products/{id}`** con lotti o movimenti → **409** `{"code": "product_in_use", "message"}` (prima: 500). Allo stesso modo `DELETE /lots/{id}` con movimenti, anche annullati, o indicato in una preparazione (D69) → `lot_in_use`, e `DELETE /suppliers/{id}` con lotti o movimenti → `supplier_in_use` (D67).
- **Vincoli DB (PR-9, migrazione 012, audit D08)**: `UNIQUE (product_id, lot_number)` sui lotti; SKU univoco quando valorizzato (indice parziale: `NULL` e stringa vuota restano ripetibili; il confronto è esatto, maiuscole e spazi contano); `movements.quantity > 0`; `movements.type IN ('IN','OUT')`; `lots.quantity >= 0`; `documents.status` in `draft, saved, processing, ocr_done, ocr_error, reviewed, linked`. Le violazioni che arrivano dall'API (es. `POST /lots` con un numero di lotto già usato per il prodotto, `POST`/`PATCH /products` con uno SKU già usato, `PATCH /lots` che rinomina su un lotto esistente) → **409** `integrity_conflict`, mai 500.
- **Quantità** (lotti, movimenti, create-lots): nel DB `numeric(14,3)`, nel JSON **numeri** (es. `10.5`, mai `"10.5"`), in ingresso e in uscita, in tutte le risposte (lotti, movimenti, `/movements/stock`, `/movements/stock-by-document`, `/inventory`, create-lots). In ingresso: finite, al massimo 3 decimali e meno di 11 cifre intere, altrimenti **422**; il rumore della virgola mobile viene arrotondato a 3 decimali.
- **`PATCH /api/v1/products/{id}`** (D68): un'altra `default_unit` su un prodotto con lotti o movimenti → **409** `{"code": "product_unit_locked", "message"}`; un'unità fuori da kg, g, l, ml, pz → **422** `{"code": "unit_unknown", "message"}`. In entrambi i casi nessun campo viene scritto. La stessa unità, anche scritta in un altro modo ("Kg." → `kg`), è accettata. `unit_locked` nel dettaglio dice se l'unità è bloccata.
- **Ordine a scelta** (D68): `order=name` su prodotti e fornitori (senza badare alle maiuscole, poi per `id`), `order=newest` sui lotti (`id` decrescente; con `search`, prima il lotto con proprio quel numero, e spazi, trattini, barre, punti e trattini bassi non contano, D69), `usable=true` sui lotti senza quelli mai arrivati (tutti i movimenti annullati, D69), `allergens_unverified=true` sui prodotti da verificare. Senza questi parametri l'ordine resta quello qui sotto.
- **`PATCH /api/v1/lots/{id}`**: un altro `product_id` su un lotto con movimenti, anche annullati, o indicato in una preparazione → **409** `lot_in_use` (D69). `quantity` è la quantità iniziale del lotto e non entra nella giacenza (che si ricava dal ledger). Se il lotto ha già movimenti, una `quantity` diversa da quella attuale → **409** `{"code": "lot_quantity_locked", "message"}`; la stessa quantità (payload completo) e gli altri campi restano modificabili. La giacenza si corregge con un movimento di rettifica.
- **Liste paginate** (`GET` di prodotti, fornitori, lotti, documenti): ordinate per `id` crescente; `skip`/`limit` danno pagine senza duplicati né buchi. `GET /movements` è ordinata per `id` **decrescente** (dal più recente, D52) e accetta `before_id`: solo i movimenti con id minore, cioè la pagina dopo l'ultima riga ricevuta anche se intanto ne arrivano di nuovi. Ogni riga ha `created_at`, `product_name`, `product_unit`, `lot_number` e `supplier_name` (questi due `null` se assenti), più `created_by_name`, `voided_at`, `voided_by_name` e `void_reason` (D67): gli annullati restano al loro posto, `include_voided=false` li esclude.

## 8. Configurazione backend
| Variabile | Default | Descrizione |
|-----------|---------|-------------|
| `OCR_SERVICE_URL` | `http://127.0.0.1:8008` | URL del servizio OCR (estrazione e readiness) |
| `OCR_EXTRACT_TIMEOUT_SECONDS` | `60` | Timeout richiesta OCR (secondi) |
| `OCR_TIMEOUT_SECONDS` | `5.0` | Timeout readiness check `/ready` (secondi) |
| `UPLOAD_DIR` | vuoto = `backend/app/api/uploads` | Cartella dei file caricati (PR-10a, audit D17). Nel rilascio va fuori dal codice (volume o cartella dati) e nel backup. Nel DB `storage_path` resta `uploads/<nome>`: conta solo il nome del file, risolto dentro `UPLOAD_DIR` (percorsi con `..`, assoluti o link simbolici che escono dalla cartella → 400). E2E: `tmp/e2e-uploads`; pytest: cartella temporanea della sessione |

**Readiness** (`GET /ready`, PR-10a, audit D26): **200** `{"db": true, "ocr": bool}` se il database risponde, **503** `{"db": false, "ocr": bool}` se non risponde. L'OCR non disponibile non rende il backend "non pronto" (`ocr: false`, funzioni OCR degradate). `/health` resta 200 finché il processo è vivo.

**Reverse proxy** (`nginx/inventory.conf`): `client_max_body_size 50m` e timeout di 120 s sul solo percorso `/api/v1/documents/` (upload fino a `MAX_FILE_SIZE` = 50 MB, estrazione OCR fino a 60 s); `/ready` instradato al backend come `/health`.
