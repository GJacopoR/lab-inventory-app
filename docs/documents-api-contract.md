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
| 422 | Servizio OCR ha restituito 400 (file non elaborabile) |
| 502 | Servizio OCR non raggiungibile o errore interno |
| 504 | Timeout nell'elaborazione OCR |

Nessuno stack trace, URL interno o corpo grezzo del servizio OCR viene esposto al client.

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

- `header`: oggetto con campi noti opzionali e tipi controllati. Campi extra ammessi (es. `originalValues`, `isModified` gestiti dal frontend).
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
```
Se 0 righe aggiornate → 409 (versione obsoleta o gara concorrente: una sola richiesta vince).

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

## 5. PATCH /documents/{id} (CRUD generico)

I seguenti campi sono **protetti** e non modificabili tramite PATCH generico (gestiti esclusivamente dagli endpoint OCR/review):

`status`, `review_version`, `reviewed_by`, `reviewed_at`, `reviewed_header_json`, `reviewed_items_json`, `raw_text`, `ocr_header_json`, `ocr_items_json`, `ocr_engine`, `ocr_processing_ms`, `ocr_error`, `created_at`, `updated_at`, `id`.

Tentativi di scriverli vengono ignorati.

---

## 6. Configurazione backend
| Variabile | Default | Descrizione |
|-----------|---------|-------------|
| `OCR_SERVICE_URL` | `http://127.0.0.1:8008` | URL del servizio OCR (estrazione e readiness) |
| `OCR_EXTRACT_TIMEOUT_SECONDS` | `60` | Timeout richiesta OCR (secondi) |
| `OCR_TIMEOUT_SECONDS` | `5.0` | Timeout readiness check `/ready` (secondi) |
