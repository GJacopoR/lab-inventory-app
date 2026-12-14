# Correzioni proposte per `invapp-ocr-service` (D42)

Stato: **proposta**, da applicare nel repository `invapp-ocr-service` (esterno: questo repository
non ne modifica il codice). Le difese lato app sono in PR-E: riduzione e raddrizzamento delle foto
nel browser, messaggi distinti nel backend e nel frontend.

## 1. Cosa è successo sul pilota

- 2026-12-14, Android: foto da 199.756.800 pixel (16320×12240, sensore da 200 MP).
- `app/main.py:128` (`Image.open(io.BytesIO(content))`) solleva
  `PIL.Image.DecompressionBombError`: il limite predefinito di Pillow è 178.956.970 pixel.
- L'eccezione finisce nel `except Exception` generico (`main.py:158-163`): risposta **500** con
  il messaggio grezzo di Pillow. Il backend la trasformava in 502 e l'app mostrava "Servizio
  temporaneamente non disponibile. Riprova più tardi."
- Riprodotto sull'OCR E2E: 200 MP → 500 in 0,2 s; 48 MP → 200 in 4,1 s (picco 2,8 GB su 4 GB);
  12 MP → 200 in 3,6 s. Nessun OOM.

## 2. Correzioni

### 2.1 Orientamento EXIF

Le foto dei telefoni sono spesso salvate in orizzontale con il tag EXIF `Orientation` (6 o 8 per
i ritratti). Il servizio non lo applica: l'OCR lavora su un'immagine ruotata di 90°.

```python
from PIL import Image, ImageOps

image = Image.open(io.BytesIO(content))
image = ImageOps.exif_transpose(image)  # applica e rimuove l'orientamento EXIF
```

### 2.2 Limite di pixel esplicito e riduzione prima dell'OCR

- Controllare le dimensioni **prima** di decodificare (`Image.open` legge solo l'intestazione):
  oltre un limite configurabile (es. `OCR_MAX_PIXELS`, default 200 MP) rispondere **413** con un
  messaggio leggibile, non 500.
- Sotto il limite, ridurre a un lato massimo configurabile (es. `OCR_MAX_SIDE=4000`) con
  `image.draft('RGB', (max_side, max_side))` per i JPEG (decodifica già ridotta, poca memoria) e
  poi `image.thumbnail((max_side, max_side), Image.LANCZOS)`.
- Impostare `Image.MAX_IMAGE_PIXELS` allo stesso limite, in modo che la protezione resti attiva
  ma coerente con il messaggio.

```python
MAX_PIXELS = int(os.getenv("OCR_MAX_PIXELS", 200_000_000))
MAX_SIDE = int(os.getenv("OCR_MAX_SIDE", 4000))
Image.MAX_IMAGE_PIXELS = MAX_PIXELS

image = Image.open(io.BytesIO(content))
w, h = image.size
if w * h > MAX_PIXELS:
    raise HTTPException(413, f"Immagine troppo grande: {w}x{h} pixel (massimo {MAX_PIXELS // 1_000_000} MP).")
if image.format == "JPEG":
    image.draft("RGB", (MAX_SIDE, MAX_SIDE))
image = ImageOps.exif_transpose(image)
image.thumbnail((MAX_SIDE, MAX_SIDE), Image.LANCZOS)
```

### 2.3 Errori del client come 4xx

Oggi ogni errore diventa 500. Proposta:

| Caso | Oggi | Proposta |
|---|---|---|
| Immagine oltre il limite di pixel | 500 | 413 con dimensioni e limite |
| File non riconosciuto (`UnidentifiedImageError`), troncato, PDF senza pagine | 500 | 400 "File non leggibile come immagine o PDF" |
| Errore interno (modello, parsing) | 500 con il testo dell'eccezione | 500 con messaggio generico; dettaglio solo nel log |

Il backend dell'app (PR-E) mappa già ogni 4xx dell'OCR in 422 con il dettaglio, e il 500 con
"Image size (...) exceeds limit" in un 422 leggibile: con queste correzioni il caso speciale non
serve più, ma resta compatibile.

### 2.4 `IndexError` su immagini di solo testo

`table_reconstruction.py:983` va in `IndexError: list index out of range` quando l'immagine non
contiene una tabella (riprodotto anche nello stack E2E: `documents-create-lots.spec.ts` e
`documents-ocr-photos.spec.ts` usano apposta una fattura con griglia). Il parsing dovrebbe
restituire `items: []` con `rawText` valorizzato, non un 500.

### 2.5 Log

Registrare per ogni richiesta dimensioni in pixel, byte, formato e tempo (oggi la riga
"Processing file" non compare con il livello di log predefinito), senza il contenuto del file.

## 3. Test da aggiungere nel repository OCR

- JPEG con `Orientation=6`: il testo riconosciuto è uguale a quello della stessa immagine già
  raddrizzata.
- Immagine da 200 MP (anche solo intestazione, con dimensioni dichiarate): 413, nessuna
  decodifica completa, memoria stabile.
- Immagine da 48 MP: 200 e lato elaborato ≤ `OCR_MAX_SIDE`.
- File non immagine e PNG troncato: 400.
- Immagine di solo testo: 200 con `items: []`.

## 4. Rilascio

- Nuova immagine `invapp-ocr-service` con tag versionato. Sul pilota: `LAN_OCR_IMAGE` in
  `lan.conf`, poi `./inventory update` (o `scripts/lan-compose.sh up -d ocr`).
- Nessuna modifica all'API (`POST /ocr/extract`): il backend dell'app non va cambiato.
- Memoria: con la riduzione a 4000 px il picco resta sotto i ~2,8 GB misurati a 48 MP;
  `LAN_OCR_MEMORY=3500m` resta sufficiente.
