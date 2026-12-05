# Architecture

## App Structure

```
src/
├── main.tsx              # App entry point
├── App.tsx               # Router configuration
├── components/           # Reusable UI components
│   ├── ui/             # Styled primitives (Button, Modal, etc.)
│   └── ProtectedRoute.tsx
├── pages/                # Route-level components
│   ├── Dashboard.tsx
│   ├── Inventory.tsx
│   ├── Recipes.tsx
│   ├── RecipeDetail.tsx  # Preparation workflow + inline label preview
│   ├── Documents.tsx     # OCR-assisted intake
│   ├── Labels.tsx        # Label archive + shared preview modal
│   ├── Settings.tsx      # Backup/restore UI
│   ├── MigrationPage.tsx # Admin-only migration Dexie → PostgreSQL
│   └── Login.tsx         # Auth entry
├── hooks/                # React hooks
│   └── useRecipes.ts
├── repositories/         # Data access layer
│   ├── db.ts             # Dexie schema and singleton
│   ├── backupRepository.ts # Export/restore functions
│   ├── documentRepository.ts
│   ├── inventoryRepository.ts
│   ├── productRepository.ts      # Product: backend-first (PostgreSQL source, IndexedDB cache)
│   ├── recipeRepository.ts
│   ├── supplierRepository.ts     # Supplier: backend-first (PostgreSQL source, IndexedDB cache)
│   └── lotRepository.ts          # Lot: backend-first write-through (PostgreSQL source, IndexedDB cache)
└── domain/               # Domain types (recipeTypes.ts, inventoryTypes.ts, documentTypes.ts)
```

## Shell/Layout

- `AuthenticatedShell` wraps all protected routes
- Mobile: header + collapsible nav + content
- Desktop: sidebar (64) + main content (flex-1)
- Includes `OfflineIndicator` and `UpdatePrompt`

## Label/Recipe/Flow

1. **RecipeDetail**: View recipe, click "Prepara e stampa etichetta"
2. **Modal**: Enter quantity, shelf life, storage
3. **Create**: Saves `RecipePreparation` to IndexedDB via `createRecipePreparation`
4. **Redirect**: Navigate to `/labels?prep=<id>`
5. **Labels page**: Auto-opens preview modal, triggers `window.print()` after 500ms delay
6. **Print**: User clicks "Stampa etichetta" or uses browser print

Two preview paths:
- Inline modal on RecipeDetail for past preparations
- Auto-preview on Labels page when arriving via `?prep=` URL param

## OCR Flow

OCR processing lives in `src/util/ocr.ts` (using Tesseract.js). The flow:

1. **Text extraction**: `extractTextFromFile()` runs OCR with `ita+eng` language for Italian invoice recognition
2. **Layout detection**: `detectLayout()` classifies documents as `tabular` (column-based DDT/invoices), `freeform`, or `unknown` by scoring lines against column keywords (Quantità, Prezzo, Importo, Lotto, Descrizione, Articolo, etc.)
3. **Supplier detection**: `detectSupplier()` matches known suppliers — `eurofish` (eurofish napoli, eurofish s.r.l, eurofish srl), `rossi`, `mangim`
4. **Header extraction**: `extractHeader()` parses document number (including DDT format `2268 | PE2026`), document date (validated year 2000-2099), supplier name; filters address lines
5. **Tabular parser**: `parseTabular()` processes column-based layouts by finding quantity+unit patterns below the detected column header row, with product name extracted from text preceding the quantity match
6. **Generic parser**: `parseGeneric()` handles freeform documents with noise filtering (`isGarbageLine`), header/footer line skipping (`isHeaderOrFooterLine`), lot code detection without `lotto:` prefix (`findLotCode`), and KGx unit support
7. **Validation**: `normalizeDate()` validates year/month/day ranges; `validateItem()` checks quantity bounds, product name length, unit standard, and expiry date
8. **Public API**: `extractTextFromFile`, `parseDocumentText`, `validateHeader`, `validateLineItem`

## Data Model (Dexie)

13 tables defined in `src/repositories/db.ts`:

| Table | Source | Notes |
|-------|--------|-------|
| `users` | `src/models.ts` | Auth users (bcrypt password hash) |
| `suppliers` | `src/models.ts` | Supplier master data (Dexie cache; source of truth: PostgreSQL `suppliers`) |
| `products` | `src/models.ts` | Legacy product master data (Dexie cache; source of truth: PostgreSQL `products`) |
| `lots` | `src/models.ts` | Legacy lot tracking |
| `movements` | `src/models.ts` | Legacy stock movements |
| `inventoryItems` | `src/domain/inventoryTypes.ts` | Primary inventory items |
| `inventoryLots` | `src/domain/inventoryTypes.ts` | Lot tracking with expiry |
| `inventoryMovements` | `src/domain/inventoryTypes.ts` | Stock movements |
| `recipes` | `src/domain/recipeTypes.ts` | Recipe master data |
| `recipeIngredients` | `src/domain/recipeTypes.ts` | Recipe-ingredient links |
| `productionBatches` | `src/domain/recipeTypes.ts` | Historical production records |
| `recipePreparations` | `src/domain/recipeTypes.ts` | Preparation records for label printing |
| `documents` | `src/domain/documentTypes.ts` | OCR metadata (binaries stored separately) |

## Backup/Restore

- All 11 active entity tables exported via `backupRepository.ts`
- Validation checks `version === '1.0'`, `exportedAt`, and all 11 entity arrays
- Legacy tables `lots` and `movements` are **not** included in backup
- Restore runs in transaction: clears then bulk-adds all tables
- Settings page provides export/import UI with confirmation dialog

## API client and base URL (audit D02, PR-3)

- `src/api/client.ts` creates the single axios instance `apiClient`. Its `baseURL` comes from `VITE_API_BASE` and **already includes the version prefix**: `/api/v1` by default (same origin, nginx or Vite proxy), `http://localhost:8010/api/v1` in the E2E stack.
- Every repository/page path is **relative to that base** (`/lots`, `/movements/stock`), never `/api/v1/...`. Links that bypass axios (e.g. `window.open` of a document file) use `apiUrl(path)` from the same module.
- `src/api/apiUrls.test.ts` enforces the rule. It checks the final URLs resolved by the real axios instance for every repository (default and absolute base), plus a static guard that fails on any `'/api...'` literal outside `client.ts`.
- In development the Vite proxy (`/api/v1`, `/health`) targets only the **origin** of `VITE_API_BASE`. Using the full value used to produce `/api/v1/api/v1/...`.
- Derived stock in the Movements page uses `getStockFromBackend()` (`movementRepository`) through `apiClient`, so the token and refresh-on-401 apply. Errors are shown in the page (`data-testid="stock-error"`). The page accepts `?product_id=<id>` as its initial product filter (deep link).

## Backend-First: Suppliers and Products (M1B-B-SYNC-1)

Starting with M1B-B-SYNC-1, `suppliers` and `products` use PostgreSQL as the source of truth, exposed via REST API under `/api/v1/suppliers` and `/api/v1/products`. IndexedDB remains a read-through cache.

### Data flow

```
Client UI  →  Repository (productRepository/supplierRepository)
              │
              ├─ WRITE: POST/PATCH/DELETE → REST API → PostgreSQL
              │                                ↓
              │                            on 2xx → update IndexedDB cache
              │
              └─ READ: IndexedDB (local, synchronous)
                           ↓ stale/empty → fetchFromBackend() → PostgreSQL → update cache
```

### Guarantees

- **No silent deletion**: deletes always go through the API; the local cache entry is removed only after the API returns success.
- **No offline queue**: write operations fail fast if the backend is unreachable; no client-side write buffering.
- **RBAC enforcement**: all mutating endpoints require the corresponding capability (`canCreate`, `canEdit`, `canDelete`) via FastAPI dependencies; reads require `canRead`.
- **Existing flows untouched**: lots, movements, documents, recipes and legacy Dexie tables continue to use IndexedDB only — no changes to their repositories or UI flows.

### API surface

| Entity | Endpoints | Auth |
|--------|-----------|------|
| Suppliers | `GET /api/v1/suppliers`, `GET /api/v1/suppliers/{id}`, `POST /api/v1/suppliers`, `PATCH /api/v1/suppliers/{id}`, `DELETE /api/v1/suppliers/{id}` | `canRead` / `canCreate` / `canEdit` / `canDelete` |
| Products | `GET /api/v1/products`, `GET /api/v1/products/{id}`, `POST /api/v1/products`, `PATCH /api/v1/products/{id}`, `DELETE /api/v1/products/{id}` | `canRead` / `canCreate` / `canEdit` / `canDelete` |

Backend models: `app/models.py` (`Supplier`, `Product`). Schemas: `app/schemas/supplier.py`, `app/schemas/product.py`. Alembic migration: `003_suppliers_products`.

## Backend-First: Lots (M1B-B-SYNC-3)

Starting with M1B-B-SYNC-3, `lots` use PostgreSQL as the source of truth, exposed via REST API under `/api/v1/lots`. IndexedDB remains a read-through cache.

### Data flow

```
Client UI  →  Repository (lotRepository)
              │
              ├─ WRITE: POST/PATCH/DELETE → REST API → PostgreSQL
              │                                ↓
              │                            on 2xx → update IndexedDB cache
              │
              └─ READ: IndexedDB (local, synchronous)
                           ↓ stale/empty → fetchFromBackend() → PostgreSQL → update cache
```

### Guarantees

- **No silent deletion**: deletes always go through the API; the local cache entry is removed only after the API returns success.
- **No offline queue**: write operations fail fast if the backend is unreachable; no client-side write buffering.
- **RBAC enforcement**: all mutating endpoints require the corresponding capability (`canCreate`, `canEdit`, `canDelete`) via FastAPI dependencies; reads require `canRead`.
- **Existing flows untouched**: movements, recipes and legacy Dexie tables continue to use IndexedDB only — no changes to their repositories or UI flows.
- **Legacy lots untouched**: legacy `lots` in IndexedDB are never modified by `lotRepository`.

### API surface

| Entity | Endpoints | Auth |
|--------|-----------|------|
| Lots | `GET /api/v1/lots`, `GET /api/v1/lots/{id}`, `POST /api/v1/lots`, `PATCH /api/v1/lots/{id}`, `DELETE /api/v1/lots/{id}` | `canRead` / `canCreate` / `canEdit` / `canDelete` |

Backend model: `app/models.py` (`Lot`). Schemas: `app/schemas/lot.py`. Alembic migration: `004_lots`.

## Migration: Dexie → PostgreSQL (M1B-B-SYNC-2)

La pagina `MigrationPage` (rotta `/migration`, visibile solo agli `admin` tramite `canAccessSettings`) migra i fornitori e i prodotti dalla cache locale IndexedDB al backend PostgreSQL.

### Garanzie

- **Sola lettura su Dexie**: i record locali non vengono mai modificati, sovrascritti o cancellati.
- **Nessun duplicato**: prima di creare, si confronta con il backend; i record già presenti sono marcati come "already present".
- **Idempotente**: può essere ripetuta più volte senza creare duplicati.
- **Conflitti visibili**: se un nome si risolve a multiple record backend, o il fornitore di un prodotto non è mappabile, l'elemento va in "conflict" e non viene creato.
- **Errori isolati**: un POST fallito non blocca la migrazione; l'errore viene registrato nel report.
- **Report**: salvato in localStorage sotto chiave `migration-report` (nessun segreto/token), con categorie `created`, `alreadyPresent`, `conflict`, `error`.

### Repository

`src/repositories/migrationRepository.ts` espone `runMigration()`, `getLastMigrationReport()` e `clearMigrationReport()`. Usa `apiClient` (con token e refresh automatico) per chiamare `GET` e `POST` su `/suppliers` e `/products` (path relativi alla base `/api/v1` di `apiClient`) con paginazione (skip/limit 50).