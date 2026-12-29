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
│   ├── Catalog.tsx       # Products (with their lots) and suppliers: list, create, correct (D68)
│   ├── Recipes.tsx
│   ├── RecipeDetail.tsx  # Preparation workflow + inline label preview
│   ├── Documents.tsx     # OCR-assisted intake
│   ├── Labels.tsx        # Label archive + shared preview modal
│   ├── Traceability.tsx  # From a lot number to the labels and back, correction of the lots (D69)
│   ├── Settings.tsx      # Backup/restore UI
│   ├── MigrationPage.tsx # Admin-only migration Dexie → PostgreSQL
│   └── Login.tsx         # Auth entry
├── hooks/                # React hooks
│   ├── useInventory.ts   # Inventory page state: GET /inventory (read-only, server-side search/filter/paging)
│   └── useRecipes.ts
├── repositories/         # Data access layer
│   ├── db.ts             # Dexie schema and singleton
│   ├── backupRepository.ts # Export/restore functions
│   ├── documentRepository.ts
│   ├── inventoryRepository.ts        # Legacy local inventory (Dexie): read only by the import of old recipes; dev seed only writes it
│   ├── inventoryBackendRepository.ts # Inventory page: GET /inventory, GET /inventory/{product_id} (read-only, no cache)
│   ├── productRepository.ts      # Product: backend-first (PostgreSQL source, IndexedDB cache)
│   ├── recipeRepository.ts
│   ├── supplierRepository.ts     # Supplier: backend-first (PostgreSQL source, IndexedDB cache)
│   ├── traceabilityRepository.ts # Lots of a preparation and search by lot (D69): backend only, no cache
│   └── lotRepository.ts          # Lot: backend-first write-through (PostgreSQL source, IndexedDB cache)
└── domain/               # Domain types (recipeTypes.ts, inventoryTypes.ts, documentTypes.ts)
```

## Shell/Layout

- `AuthenticatedShell` wraps all protected routes
- Mobile: header + collapsible nav + content
- Desktop: sidebar (64) + main content (flex-1)
- Includes `OfflineIndicator` (in the page flow, below the mobile header: it only says that nothing can be saved, there is no offline queue) and `UpdatePrompt`

## Label/Recipe/Flow

1. **RecipeDetail**: View recipe (from `GET /api/v1/recipes/{id}`), click "Prepara e stampa etichetta"
2. **Modal**: Enter quantity, production date (today each time the modal opens, editable; a date already changed is kept when the server refused for unverified allergens), shelf life, storage; the resulting expiry is shown before confirming (D43, `src/util/labelDates.ts`). "Lotti usati" asks which lots went in; missing or expired ones are listed in a confirmation, never a block (D69)
3. **Create**: `POST /api/v1/recipes/{id}/preparations` (`recipeBackendRepository.createPreparationBackend`); the server computes lot code, expiry, operator, plant code and the label snapshot (PR-12b; before PR-12b the preparation was saved in IndexedDB)
4. **Redirect**: Navigate to `/labels?prep=<id>` (backend preparation id)
5. **Labels page**: Auto-opens preview modal once per `?prep=` id and, once the server has confirmed that the preparation is not voided (`useLabelPreview`, D67), triggers `window.print()` after 500ms, once. "Chiudi" removes `?prep=` with `navigate('/labels', { replace: true })`, so the modal does not reopen and Back does not return to it (D39)
6. **Print**: User clicks "Stampa etichetta" or uses browser print. The print-only `.print-label` block is a portal on `<body>`, outside `#root`, hidden on screen; in print every other child of `<body>` is `display: none` and the label stays in normal flow (no `position: fixed`), so the PDF is one page in A6 and A4 (D40, `PRINT_LABEL_CSS`, `tests/e2e/label-print.spec.ts`)

Two preview paths:
- Inline modal on RecipeDetail for past preparations
- Auto-preview on Labels page when arriving via `?prep=` URL param

Since PR-12b the Recipes, RecipeDetail and Labels pages read and write only through the backend
(`src/repositories/recipeBackendRepository.ts`, no Dexie writes and no new cache): ingredients are
warehouse products, label name and allergens are edited on the product (`ProductLabelModal`, `canEdit`).
If the product cannot be loaded the form is not shown, so a network error can never overwrite the allergens (D45).

**Missing ingredient created from the recipe (D53)**: `ProductSearchSelect` with `allowCreate` (recipe form
only, `canCreate`) ends the results with "Crea «…» come nuovo prodotto" when 2 or more characters are typed
and no result has that name. `QuickProductModal` asks name and unit, searches the backend for the same name
(ignoring case) and offers that product instead of a double, then creates it (`POST /products`), selects it
in the line and opens `ProductLabelModal` on it (`canEdit`). Closing without confirming is allowed: the
recipe can be saved, preparations stay blocked (D49). The backend has no unique product name: two devices
creating the same name at the same moment still make a double. Stacked `Modal`s: Escape and outside click
close only the top one. A `Modal` that replaces its content (a question instead of the form, and back) passes
`view`: for half a second after the change taps, clicks made by Enter or Space and closing are ignored
(`src/hooks/useSettling.ts`), or the second tap of a double tap would press what has just appeared under the
finger. A product fills the unit of its line only when the line has none; "Cambia" clears quantity and unit together with the product: with quantity 0 the recipe is not saved until it is typed again.

**Allergen verification (migration 014, D49)**: `products.allergens_verified_at` NULL means "to verify".
The window works in two steps: "Salva" (`PATCH`), then "Confermo gli allergeni"
(`POST /products/{id}/allergens/confirm`, `canEdit`), which records who and when. The confirmation carries
the list seen on screen and gets 409 `allergens_changed` if the server has a different one; an empty
list needs the explicit choice "Non contiene nessuno dei 14 allergeni". Any change to allergens or
traces resets it. "Salva" sends only the changed fields and, with the lists, the ones loaded when the
window was opened (`seen_allergens`, `seen_may_contain`): if another device changed them meanwhile the
server answers 409 `allergens_changed` and writes nothing, and the window shows the server list and the
changes to redo (D58). The confirmation stays disabled until each of them is redone or given up with "Non
servono più", and the window cannot be closed or edited while a request is running, so a refusal is always
seen. Clients that do not send the `seen_*` fields are not checked. Closing the window
reloads the recipe. `POST /recipes/{id}/preparations` answers 409 `allergens_unverified` with the products
to verify; RecipeDetail lists them with a link to the window. New products (catalog, documents)
start "to verify". Labels created before migration 014 can be reprinted, with a warning on screen.
`LabelPreviewModal` receives the server snapshot as is (printed content: `docs/decisions/003-label-preview-flow.md`); date-only values
(`AAAA-MM-GG`) are passed as local noon so the printed day is the same in every time zone. A
comparison test (`LabelPreviewModal.compare.test.tsx`) renders the label from the legacy local
function and from the real backend serializer output and requires identical markup. No offline
reprint: without the backend the Labels page shows an error.

**Editing and archiving a recipe (D53)**: RecipeDetail has "Modifica ricetta" (`canEdit`) and "Archivia
ricetta" (`canDelete`, with a confirmation) in `RecipeActions`. Editing reuses the "Nuova ricetta" form
(`CreateRecipeModal` with `recipe`) and sends the `updated_at` of the version copied into the form when it was
opened (never the page's latest one): if the recipe changed meanwhile nothing is overwritten and the user
reloads it. The proposed preparation quantity follows yield and unit of the recipe read again. Labels already
created never change. An archived recipe leaves the list, cannot be edited or prepared, and its labels stay reprintable; "Mostra archiviate" in
Recipes shows it, "Ripristina ricetta" (`canDelete`) brings it back. With unsaved data the form asks before
closing (Escape, outside tap, close button, "Annulla"); the browser Back button does not ask.

**Import of local data (PR-12c)**: the Migration page (admin) has a "Ricette ed etichette" section
(`src/repositories/recipeImportRepository.ts`). It reads the local `recipes`, `recipeIngredients`,
`inventoryItems` and `recipePreparations` tables read-only and calls `POST /api/v1/recipes/import`
(`canAccessSettings`) in chunks of 200, recipes first. The endpoint is idempotent on the local id
(`legacy_id`), matches ingredients to backend products by exact name (unmatched or ambiguous names
are reported and the line is skipped), renames a recipe whose name is used by an active recipe to
"<name> (importata)", gives a lot code already present the suffix `-dev<n>` (also in the snapshot)
and keeps the local label snapshot as printed. Run it once per device that has local recipes,
after the product migration. The local tables are legacy data: no page writes them any more; they
stay in the JSON backup.

## OCR Flow

OCR runs only on the server side, in the external service `invapp-ocr-service` (PaddleOCR, separate repository), through the backend proxy. The browser never calls the OCR service directly.

1. **Upload**: Documents page → `prepareImageForUpload()` → `uploadDocumentBackend()` → `POST /api/v1/documents/upload` (file stored by the backend). JPEG and PNG photos are reduced in the browser to a longest side of 4000 px and the EXIF orientation is applied to the pixels (`src/util/imageResize.ts`, no dependencies; D42): phone cameras reach 200 MP, which the OCR service rejects, and the OCR service ignores EXIF. Small upright images and PDFs are uploaded unchanged; a note tells the user when a photo was reduced.
2. **OCR**: `DocumentReviewPanel` → `runOcr()` → `POST /api/v1/documents/{id}/ocr`; the backend calls `{OCR_SERVICE_URL}/ocr/extract` (contract: `docs/ocr-api-contract.md`) and persists the result.
3. **Review**: `GET/PUT /api/v1/documents/{id}/review` with optimistic locking (`review_version`).
   The panel keeps one list of rows (`review.items`): both sections ("Review documento" and "Abbinamento prodotti") read and edit it, so a correction or a removed row in one is the same in the other. Only the chosen product is kept apart, by row id (D46).
   In "Abbinamento prodotti" each row is a card "Riga N" (D51): product search at full width first, then "oppure crea un prodotto nuovo" (unit chosen among kg, g, l, ml, pz; the row unit until another is chosen), then quantity, unit, lot and expiry. One column on phones, two from `md`; touch targets of 44 px. Checked at 375 px by `tests/e2e/documents-create-lots.spec.ts`.
4. **Create lots**: `POST /api/v1/documents/{id}/create-lots`, atomic and idempotent through the `linked` status; lots and IN movements are written to PostgreSQL. "Conferma e crea lotti" saves pending review changes first, so lots always match the saved review. Quantities are converted to the product unit (`backend/app/units.py`, shown in advance by `src/util/units.ts`); units that cannot be converted are refused (D47).
   **Supplier and expiry (D66)**: `LoadSupplier` asks once per document who delivered the goods: the name read by the OCR is only proposed (existing supplier with that or a similar name, search, or "Aggiungi fornitore", never a double of the same name), or "carica senza" as an explicit choice. The choice is saved in the review header (`lotSupplierId`, `lotSupplierName`, `noSupplier`) and sent as `supplierId` for every lot. Each row needs an expiry date or "Senza scadenza" (`noExpiry` in the review row, `lots.no_expiry`, migration 015): the server refuses a row with neither (422 `expiry_missing`), also from an old version of the app. A date already past is only a warning. The supplier is required by the page, not by the API. `GET /inventory/{product_id}` returns `no_expiry` for each lot: Inventory shows the date, "Senza scadenza" (chosen) or "Non indicata" (older lots). A DB CHECK forbids a date on a lot declared without expiry.

OCR errors (D42): the backend answers 422 (file not processable, including images over the OCR pixel limit), 502 (the OCR service failed), 503 (OCR service unreachable) or 504 (timeout); `src/util/ocrErrors.ts` turns each into its own message (never the generic "Servizio temporaneamente non disponibile"). The document stays `ocr_error`: "Riprova OCR" calls the OCR endpoint again, "Elimina documento" (panel and history) deletes it; an operator (`canCreate`) may delete only documents in `ocr_error`. Proposed fixes for the external OCR service (EXIF, pixel limit, 4xx for bad files): `docs/design/ocr-service-fixes.md`.

State and errors are handled by `src/components/ui/DocumentReviewPanel.tsx`; API calls live in `src/repositories/documentOcrRepository.ts`. The in-browser Tesseract pipeline (`src/util/ocr.ts`, `useOCRReview`, `services/ocrApi.ts`, `*.traineddata`) and the local "Esegui OCR" / IndexedDB save flow were removed in PR-7 (audit D07); `src/api/legacyOcrGuard.test.ts` and a CI step prevent their return.

Document files (D55): a document is created only by `POST /documents/upload`; the server sets path and status and accepts only PDF, PNG and JPEG (`POST /documents`, which took path, type and status from the client, was removed). `GET /documents/{id}/file` serves only PDF, PNG and JPEG inside `UPLOAD_DIR`, with `nosniff`; `DELETE` is refused when goods were loaded from the document (409 `document_in_use`, D67), removes the file only after the commit and keeps a file that another document still uses; `GET /documents/{id}` returns the OCR fields empty without `canCreate` (Q14). Contract: `docs/documents-api-contract.md` §5.

## Data Model (Dexie)

17 tables defined in `src/repositories/db.ts` (Dexie schema **version 2**, PR-5): 12 local tables and 5 `cache_*` tables. Version 2 removed the `users` table (demo password hashes; login is server-side, audit D29).

| Table | Source | Notes |
|-------|--------|-------|
| `suppliers` | `src/models.ts` | Legacy local suppliers (pre-backend data, source of the migration page; never written by backend repositories) |
| `products` | `src/models.ts` | Legacy local products (same as above) |
| `lots` | `src/models.ts` | Legacy lot tracking |
| `movements` | `src/models.ts` | Legacy stock movements |
| `inventoryItems` | `src/domain/inventoryTypes.ts` | Primary inventory items |
| `inventoryLots` | `src/domain/inventoryTypes.ts` | Lot tracking with expiry |
| `inventoryMovements` | `src/domain/inventoryTypes.ts` | Stock movements |
| `recipes` | `src/domain/recipeTypes.ts` | Recipe master data |
| `recipeIngredients` | `src/domain/recipeTypes.ts` | Recipe-ingredient links |
| `productionBatches` | `src/domain/recipeTypes.ts` | Historical production records |
| `recipePreparations` | `src/domain/recipeTypes.ts` | Preparation records for label printing |
| `documents` | `src/domain/documentTypes.ts` | Legacy local document metadata (never written by backend repositories) |
| `cache_products` | `ProductListItem` | Read-only cache of `GET /products` (key: backend id) |
| `cache_suppliers` | `SupplierListItem` | Read-only cache of `GET /suppliers` |
| `cache_lots` | `LotListItem` | Read-only cache of `GET /lots` |
| `cache_movements` | `MovementListItem` | Read-only cache of `GET /movements` |
| `cache_documents` | `DocumentListItem` | Read-only cache of `GET /documents` (metadata only) |

### Backend cache rules (PR-5, audit D05)

PostgreSQL is the only source of truth; the `cache_*` tables are a read-only cache written only by the backend repositories (`productRepository`, `supplierRepository`, `lotRepository`, `movementRepository`, `documentRepository`) through `src/repositories/cacheSync.ts`:

- **never `clear()`**: received rows are upserted (`bulkPut`);
- **`fetchAll: true` without other filters** (all pages, `limit` 100, the backend maximum): the cache is aligned to the backend — rows whose id no longer exists in the backend are deleted, so the cache equals the backend total;
- **default call** (one request, backend default 50 rows) or `fetchAll` with filters: upsert of the received rows only;
- single create/update/get: upsert of that row; delete: removal of that row after the API answers 2xx;
- `fetchAll` is opt-in: the Documents page uses it for its history and the migration for its comparison. The Movements page keeps one request per list (backend default 50 rows), so a page visit does not download the whole catalog and ledger; its product, supplier and lot menus (filters and new movement; lots filtered by the chosen product) search the backend instead (`RemoteSearchSelect` and the `ProductSearchSelect`/`SupplierSearchSelect`/`LotSearchSelect` wrappers, D31: `?search=…&limit=20` with a 300 ms debounce), as do the product matching of the document review and the ingredients of a new recipe. No `console.*` may log the user, e-mail addresses or whole error objects (guard `src/api/consoleGuard.test.ts`).

The legacy tables keep the pre-backend local data for the migration page and the JSON backup. Decision record: `docs/decisions/006-dexie-backend-cache.md`.

### Demo seed (audit D29)

`initDb()` (`main.tsx`) seeds the demo suppliers, products, lots (`src/seeds/seedData.ts`) and demo inventory **only in development builds** (`import.meta.env.DEV`, which includes the E2E frontend on 5174). Production builds never seed. No users are seeded.

## Backup/Restore

- 10 local entity tables exported via `backupRepository.ts` (`cache_*` tables are not backed up: they are rebuilt from the backend)
- Validation checks `version === '1.0'`, `exportedAt`, and all 10 entity arrays; the `users` array of pre-v2 backups is accepted and ignored
- Legacy tables `lots` and `movements` are **not** included in backup
- Restore clears and bulk-adds all tables in one transaction: if a row cannot be added, nothing changes
- Settings page provides export/import UI with confirmation dialog, for the legacy data of that browser only (row counts shown); the server backup is `./inventory backup` (`docs/data-safety.md`, D56)

## API client and base URL (audit D02, PR-3)

- `src/api/client.ts` creates the single axios instance `apiClient`. Its `baseURL` comes from `VITE_API_BASE` and **already includes the version prefix**: `/api/v1` by default (same origin, nginx or Vite proxy), `http://localhost:8010/api/v1` in the E2E stack.
- Every repository/page path is **relative to that base** (`/lots`, `/movements/stock`), never `/api/v1/...`. Links that bypass axios (e.g. `window.open` of a document file) use `apiUrl(path)` from the same module.
- `src/api/apiUrls.test.ts` enforces the rule. It checks the final URLs resolved by the real axios instance for every repository (default and absolute base), plus a static guard that fails on any `'/api...'` literal outside `client.ts`.
- In development the Vite proxy (`/api/v1`, `/health`) targets only the **origin** of `VITE_API_BASE`. Using the full value used to produce `/api/v1/api/v1/...`.
- Authentication and connection state (D14): login and every refresh set the Bearer token (`setAccessToken`). Errors are classified by `src/api/authErrors.ts`: **401 = no or expired session** (back to login, "Sessione scaduta" when a session ended), **offline = no response** (network, timeout) **or 5xx**, never a 401. The response interceptor refreshes once for concurrent 401s, rejects the waiting requests if the refresh fails (no loop, auth endpoints are never refreshed), logs out only when the refresh itself returns 401/403 and keeps the session when it fails for the network, a 5xx or a 429 (nginx limit for the whole lab, D57). It emits `auth:offline` (with the error as `detail`, so the banner gives the real reason), `auth:online` (first answer afterwards; a 401 counts only once its refresh is settled, otherwise every refused refresh started another `/auth/me`) and `auth:unauthorized`; `useAuth` shows a banner with "Riprova" and resumes the session automatically when the server or the browser connection comes back. While the session is checked at start-up a loading screen is shown and `/auth/me` times out after 10 s. A failed product, supplier or lot search is never shown as "no result": the list and the document review say why and offer a retry (D57).
- Derived stock in the Movements page uses `getStockFromBackend()` (`movementRepository`) through `apiClient`, so the token and refresh-on-401 apply. Errors are shown in the page (`data-testid="stock-error"`). The page accepts `?product_id=<id>` as its initial product filter (deep link).

## Backend: recipes, preparations and labels (PR-12a)

Design: `docs/design/recipes-labels-backend.md` (option A, approved 2026-12-09). Since PR-12a the
backend stores recipes, ingredient lines (warehouse products) and preparations; since PR-12b the
Recipes and Labels pages use these endpoints (see "Label/Recipe/Flow").

- Migration 013: `products.label_name`, `products.allergens`, `products.may_contain` (codes of
  the 14 EU allergens, check constraint); tables `recipes` (archivable, active names unique
  case-insensitively), `recipe_ingredients` (FK `RESTRICT` to products: a product used in a recipe
  cannot be deleted, 409), `recipe_preparations` (unique `lot_code`, immutable jsonb `snapshot`
  in the shape of the frontend `RecipePreparation`, voidable but never deleted) and
  `lot_code_counters` (daily numbering).
- Lot codes `<LOT_CODE_PREFIX>YYYYMMDD-NN`, generated by the server in the preparation
  transaction (row lock on the day counter, existing codes skipped); at least two digits, three
  after 99. `scripts/lan-restore.sh` never lets the counter go back (D61, `docs/release/lan-install.md`
  §8.6). Operator = authenticated
  user; plant code = `LABEL_PLANT_CODE` of the installation. Preparations do not consume stock (Q-R1);
  they may record which lots were used ("Lots used in preparations" below).
- Business day (D43): "today" is the calendar day of the laboratory, `LAB_TIMEZONE` (default
  `Europe/Rome`, checked at start-up), through `lab_today()` in `backend/app/lab_time.py`, never the UTC
  day; timestamps stay in UTC. `produced_at` defaults to it and gives the day of the lot code. 422 with a
  message, before a lot number is taken, when it is in the future (`production_date_in_future`), more than
  366 days old (`production_date_too_old`) or when the expiry has already passed (`label_already_expired`;
  an expiry today is accepted). The form applies the same rules to the day of the device and always
  sends the date it shows. The import of old preparations is not checked.
- A recipe has at least one ingredient: `POST` and `PUT /api/v1/recipes` answer 422 "La ricetta deve
  avere almeno un ingrediente" otherwise (D37). The "Nuova ricetta" form never drops a line: a line
  without a product picked from the search results, with quantity 0 or without unit blocks the save
  with a message naming the line (and the typed text); Enter in a search field never submits a form
  (`RemoteSearchSelect`). The import (`POST /recipes/import`) still reports unmatched lines instead.
  A recipe left without lines (old versions, import with no match) stays readable but cannot be prepared:
  409 `recipe_without_ingredients` before a lot number is taken, RecipeDetail disables the button and says
  why, the import report lists it in `recipes_without_ingredients` (D60).

| Endpoints | Capability |
|---|---|
| `GET /api/v1/recipes` (`include_archived`, `search`), `GET /api/v1/recipes/{id}` (lines with product names and informative stock) | `canRead` |
| `POST /api/v1/recipes` | `canCreate` |
| `PUT /api/v1/recipes/{id}` (fields and lines replaced; archived → 409; optional `expected_updated_at`: 409 `recipe_changed` if the recipe was saved after that date) | `canEdit` |
| `POST /api/v1/recipes/{id}/archive`, `POST /api/v1/recipes/{id}/restore`, `DELETE /api/v1/recipes/{id}` (only without preparations, else 409) | `canDelete` |
| `GET /api/v1/recipes/{id}/usable-lots` (lots with stock of each ingredient, in the order to propose them) | `canCreate` |
| `POST /api/v1/recipes/{id}/preparations` (expiry, lot code, operator, plant code and label snapshot computed by the server; optional `ingredient_lots`) | `canCreate` |
| `GET /api/v1/preparations` (newest first, `recipe_id`, `include_voided`), `GET /api/v1/preparations/{id}`; each with `ingredient_lots`, `lots_editable`, `imported` | `canRead` |
| `PUT /api/v1/preparations/{id}/lots` (corrects the lots; `seen_lot_ids`: 409 `lots_changed` if someone else did it first) | `canEdit` |
| `GET /api/v1/traceability/search?q=`, `GET /api/v1/traceability/lots/{id}` | `canRead` |
| `POST /api/v1/preparations/{id}/void` (reason required; stays readable with `voided_at`, `voided_by_name`, `void_reason`) | `canDelete` |
| `PATCH /api/v1/products/{id}` with `label_name`, `allergens`, `may_contain` (optional `seen_allergens`, `seen_may_contain`: 409 if the lists changed) | `canEdit` |
| `POST /api/v1/products/{id}/allergens/confirm` (records date and user; 409 if the list changed, 422 without the explicit "no allergens" choice) | `canEdit` |

### Lots used in preparations and search by lot (D69, migration 017)

`preparation_lots` (`backend/app/preparation_lots.py`) records which warehouse lots went into a preparation, so
that a supplier's recall can be followed to the labels. It is **not** consumption: no quantity, no movement, no
stock changes, and the label snapshot and the printed label do not contain the lots.

- **Rows** keep the number the lot had when it was recorded (`lot_number`; the Catalog can correct the lot
  later), who added it and when. They are never deleted nor rewritten: a correction marks a row as removed
  (`removed_by`, `removed_at`) and adds another. A lot is active once per preparation (partial unique index).
- **Nothing is guessed**: an ingredient without lots means "not recorded". Preparations older than the
  migration, imported ones and those sent by an app not yet updated have none, and are accepted.
- **Checks**, before a label lot number is taken: 422 `lot_not_of_ingredient`, 422 `lot_not_found`, 409
  `lot_load_voided` (every movement of the lot is voided: the goods never arrived). An expired lot is accepted
  and reported by `expired_when_used` (compared with the production day in the laboratory). Products, then lots
  are locked `FOR KEY SHARE`, the same order as voiding a load: a concurrent deletion or voiding is seen.
  `PATCH /lots/{id}` with a `product_id` locks that product before the lot, for the same reason.
- **Corrections** use the ingredients of the label snapshot, not of today's recipe. A lot already recorded may
  stay after its load is voided. Voided (409 `preparation_voided`) and imported preparations (409
  `preparation_imported`: their snapshot has no real product ids) are not corrected. A preparation returns also
  `removed_lots`: the lots taken off and not recorded now, with who and when (the last time only).
- **Lots in use**: a lot recorded in a preparation, even if removed later, is never deleted, and the product of
  a lot with movements or preparations never changes (409 `lot_in_use`). Its load can still be voided.
- **Search** (`backend/app/api/v1/traceability.py`): part of a number, at most 20 lots and 20 preparations, those
  with exactly that number first. Case, spaces, dashes, slashes, dots and underscores do not count, on both sides
  (`backend/app/lot_numbers.py`, same list in `src/util/lotNumber.ts`; also `GET /lots` with `order=newest` and
  `search`): what is left must be at least 2 characters. A lot is found also by the number it had when it was
  recorded in a preparation, even if it was then taken off.
- **Trace of a lot**: a recall must not get an incomplete answer that looks complete. It returns
  - its loads, voided ones included, each with its supplier. The same number on the same product is one lot even
    if the goods come from two suppliers: `supplier_names` has the one of the lot, then those of its valid loads
    (correcting the supplier of the lot does not rewrite the loads, so the old one stays);
  - `preparations`: those that record it, voided ones included (their labels may have been printed);
  - `possible_preparations`: valid preparations with that product, not recording this lot, that (a) record no lot
    of the product and were produced from the day of the first load on, or (b), of any day, record at least one lot
    of the product not proven to have been there (`lot_not_there_on`): no valid load of a laboratory day up to the
    production day, and a load voided after the lot was recorded. The number was usually misread and the goods
    loaded again with the right one, maybe this. Other lots that did arrive do not matter, nor does a later load on
    the misread number: it is other goods. The number was right, and the preparation is not listed, when
    - the load was done again on the same lot on the laboratory day of the voiding (a quantity corrected, even
      after the production), unless the same quantity of the product came in that day under another number: those
      are the goods of the voided load, and the lot holds others;
    - someone recorded the lot again after the voiding: taking it off and putting it back confirms it.

    Not seen: a misread number whose real goods arrive on the very day of the voiding, while the voided ones are
    loaded again on another day or with another quantity;
  - `removed_from`: preparations from which it was taken off with a correction and that do not record it now;
  - `unloads`: its valid OUT movements with the note. Preparations consume nothing, so goods sold or given away are
    written only there.

  Each list but the loads stops at 200 rows and has its total. What is not checked is written on the page:
  preparations without a lot older than the first load, voided or imported, and those made with another product
  (the same goods registered twice, or a product replaced because of a wrong unit, D68).
- **Downgrade** keeps the rows in the snapshot of each preparation (key `ingredientLots`, ignored by the
  previous version); the next upgrade moves them back, except those of lots deleted meanwhile.

In the app:

- **Choice** (`src/components/IngredientLots.tsx`, preparation form and "Correggi lotti"): one group per
  ingredient with the lots in stock, **none preselected**, not even a single one. The first 5 are shown, then
  "Mostra altri N"; "Altri lotti" searches every lot of the product (`usable=true`), because stock is not
  consumed by preparations and a lot really used may have none on paper. If the lots cannot be read the
  preparation can still be made. After a refusal about a lot the window keeps what was typed, reads the lots
  again and marks the refused ones; the choice also survives a refusal for the allergens, and is emptied when
  the form is closed, which asks first if lots are chosen. If the server ignored them (rolled back to a version
  without lots, `ingredient_lots` missing from the answer) the window names them before opening the label. A lot
  that expired after the production day is not a warning. The lots ignore taps for half a second when they appear
  (window opened, lots read, list grown): the second tap of a double tap would tick or untick one by chance.
- **`/traceability`** (`src/pages/Traceability.tsx`, every role): the state is in the URL (`?q=`, `?lot=<id>`,
  `?preparation=<id>`), so Back works. Typing replaces the history entry, opening a result adds one. An empty search
  says that the goods may have arrived anyway, and where else to look. The view of a lot warns under its number when
  there are `possible_preparations` or `removed_from`, links to the same number on every product and always says what
  was not checked: it never states that a lot was not used. Empty lists are not shown, except "Usato in". Lots in
  Inventory and Catalog ("Dove è stato usato") and preparations in Labels and RecipeDetail ("Lotti usati") link here,
  never through `/labels?prep=`, which prints.
- **`/labels`**: the search also matches the lots recorded in each preparation, and the card says which one. It shows
  only the labels that record the lot, so it links to `/traceability?q=` for the rest.
- **Correction** (`src/components/CorrectLots.tsx`, `canEdit`): sends the lots read when the window was opened. On
  409 `lots_changed` the preparation is read again and the window shows what is recorded now, keeps the user's
  choice and saves it only on a second tap.

## Backend-First: Suppliers and Products (M1B-B-SYNC-1)

Starting with M1B-B-SYNC-1, `suppliers` and `products` use PostgreSQL as the source of truth, exposed via REST API under `/api/v1/suppliers` and `/api/v1/products`. IndexedDB is a read-only cache in the `cache_suppliers` / `cache_products` tables (see "Backend cache rules").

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
- Lots, movements, documents, inventory, recipes and labels moved to PostgreSQL later (sections below, "Label/Recipe/Flow"); the legacy Dexie tables are read only by the Migration page and the local export.

### API surface

| Entity | Endpoints | Auth |
|--------|-----------|------|
| Suppliers | `GET /api/v1/suppliers`, `GET /api/v1/suppliers/{id}`, `POST /api/v1/suppliers`, `PATCH /api/v1/suppliers/{id}`, `DELETE /api/v1/suppliers/{id}` (409 `supplier_in_use` with lots or movements) | `canRead` / `canCreate` / `canEdit` / `canDelete` |
| Products | `GET /api/v1/products`, `GET /api/v1/products/{id}`, `POST /api/v1/products`, `PATCH /api/v1/products/{id}`, `DELETE /api/v1/products/{id}` | `canRead` / `canCreate` / `canEdit` / `canDelete` |

Backend models: `app/models.py` (`Supplier`, `Product`). Schemas: `app/schemas/supplier.py`, `app/schemas/product.py`. Alembic migration: `003_suppliers_products`.

## Backend-First: Lots (M1B-B-SYNC-3)

Starting with M1B-B-SYNC-3, `lots` use PostgreSQL as the source of truth, exposed via REST API under `/api/v1/lots`. IndexedDB is a read-only cache in the `cache_lots` table (see "Backend cache rules").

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
- **Legacy lots untouched**: legacy `lots` in IndexedDB are never modified by `lotRepository` (its cache is `cache_lots`).

### API surface

| Entity | Endpoints | Auth |
|--------|-----------|------|
| Lots | `GET /api/v1/lots`, `GET /api/v1/lots/{id}`, `POST /api/v1/lots`, `PATCH /api/v1/lots/{id}`, `DELETE /api/v1/lots/{id}` (409 `lot_in_use` with movements, voided included, or preparations) | `canRead` / `canCreate` / `canEdit` / `canDelete` |

Backend model: `app/models.py` (`Lot`). Schemas: `app/schemas/lot.py`. Alembic migration: `004_lots`.

**Stock integrity (PR-4).** The derived stock is the movement ledger (IN − OUT per product/lot, `GET /movements/stock`); `Lot.quantity` is not part of it. Outbound movements beyond the stock of the same (product, lot) row, and voiding a load whose goods were already used, are rejected with 409 `insufficient_stock`, serialized with row locks (`SELECT ... FOR UPDATE`). Full rules and error format: `docs/documents-api-contract.md` §7.

**Voiding (D67, migration 016).** Movements are never deleted or rewritten: only the note can change, everything else is corrected with `POST /movements/{id}/void` (`canDelete`, reason of 3-500 characters) and a new movement. `movements` keeps `created_by`, `voided_at`, `voided_by` and `void_reason` (date and reason together, DB CHECK); rows older than the migration have no author. Every stock computation (`/movements/stock`, `/movements/stock-by-document`, `/inventory`, recipe availability, the check on unloads) skips voided rows; `GET /movements` still returns them in place, with who, when and why (`include_voided=false` leaves them out). A lot whose movements are all voided is reused by a new load with the same number (`_create_lot_with_movement`), so a wrong load can be voided and done again. The links from movements to lot, supplier and document, and from lots to supplier, are `ON DELETE RESTRICT`: deleting one that is in use answers 409. The page updates the voided row in place and asks for the reason in `VoidDialog`, shared with the Labels page (preparations): refusals stay in the dialog, no answer or a 5xx says that it may already be voided and the list is read again on close. The downgrade adds, for each voided movement, the opposite one with a note, so the stock does not change.

**Movements page (D52).** `GET /movements` returns the newest movements first, each row with `created_at`, `product_name`, `product_unit`, `lot_number` and `supplier_name` (joins): the page no longer loads the first 50 products, suppliers and lots, and the per-id lookup `useProductNames` is gone; "Carica altri" passes `before_id` (id of the last row) until a page is shorter than 50. Rows are cards below `md` and a table from `md` up, only one of the two in the DOM. The "Nuovo movimento" dialog opens empty every time, shows its errors next to the button and stays open with what was typed; it sends one request per movement. It also sends the unit shown next to the quantity (D70): if the Catalog has changed it meanwhile, the server refuses with 409 `product_unit_changed` and never converts, and the dialog shows the new unit and keeps the message until the next save; saving stays off for one more second, so a second Enter does not record the old number in the new unit, and the product cannot be changed while a save is in progress. "Non registrato" is said only when the phone is offline before sending; once the request has left, no answer or a 5xx means that the movement may already be recorded, and the list is reloaded on close. After a save, confirmed or not, the filters that would hide the new movement are removed. When the list cannot be read, the error and "Riprova" take the place of the previous rows and of "Carica altri". An OUT from an expired lot shows a warning and is not blocked.

**DB constraints (PR-9, migration 012, audit D08).** PostgreSQL enforces the rules that were application-only: `UNIQUE (product_id, lot_number)` on lots, unique non-empty SKU (partial index), `movements.quantity > 0`, `movements.type IN ('IN','OUT')`, `lots.quantity >= 0`, and the known set of `documents.status` values. Quantities are `numeric(14,3)` in the DB and plain JSON numbers in the API (`asdecimal=False`). `Lot.quantity` is the lot's initial quantity: it is locked (409) once the lot has a movement that is not voided. Unhandled violations become 409 `integrity_conflict`; create-lots maps the lot/SKU uniqueness violations to 409 with `lineIndex`. The ORM models match the Alembic schema (`alembic check` runs in the CI `migrations` job). Read-only data check before upgrading: `python -m app.cli check-data` (`docs/runbook-m1b.md` §7).

**Quantity fields of recipes and preparations (D50).** `NumberStepper` is a text field with the decimal
keyboard: comma or dot, at most 3 decimals, no thousands separator (`src/util/decimal.ts`). An empty or
invalid text reports 0 and shows what to fix, so the "> 0" checks stop the save; the previous number never
stays in place. A cleared preparation quantity is refused, not replaced by the recipe yield (the yield is
proposed again only when the preparation window is reopened). The field, the preparation lists and the label
show a decimal comma ("Quantità netta: 0,5 kg").

## Inventory: read-only from the backend (PR-6, audit D06)

The Inventory page (`/inventory`) shows the stock of the PostgreSQL movement ledger, the same derivation as `GET /movements/stock` (IN − OUT per product and lot, rounded to 6 decimals). It no longer reads or writes the local Dexie `inventoryItems` / `inventoryLots` tables.

```
Inventory page → useInventory → inventoryBackendRepository
                  ├─ GET /api/v1/inventory?search=&expiry=&skip=&limit=   (list, 50 per page, "Carica altri")
                  └─ GET /api/v1/inventory/{product_id}                    (lots of one product, on "Dettagli")
```

| Endpoint | Returns | Auth |
|----------|---------|------|
| `GET /api/v1/inventory` | Products with positive stock, ordered by name and id: `product_id`, `name`, `sku`, `unit`, `total_quantity`, `unlotted_quantity`, `lot_count`, `earliest_expiry`. Filters: `search` (name or SKU, case-insensitive), `expiry` = `all` / `expiring` (earliest expiry from today to 30 days ahead) / `expired` (from the day after the expiry date, laboratory day, D43); paging `skip`, `limit` ≤ 100 | `canRead` |
| `GET /api/v1/inventory/{product_id}` | Product, `total_quantity`, `unlotted_quantity` and `lots` with non-zero stock (`lot_id`, `lot_number`, `quantity`, `expiry_date`, `supplier_id`, `supplier_name`), ordered by expiry (no expiry last). 404 if the product does not exist | `canRead` |

Rules:

- Aggregation, search, expiry filter and paging run on the server (`backend/app/api/v1/inventory.py`): the page never downloads the whole catalog or ledger (see audit D31).
- Layout (D38): below `md` products and their "Lotti con giacenza" are stacked cards (lot number, quantity, expiry, supplier) that wrap long values and never exceed the screen; from `md` up both are tables. Dates use the app language (`it-IT`), not the device locale. Covered by `tests/e2e/inventory-mobile.spec.ts` on the `mobile-iphone` and `mobile-android` Playwright projects.
- `lot_count` and `earliest_expiry` count only lots with positive stock; products whose stock is zero are not listed.
- `Lot.quantity` is **not** stock: a lot created via `POST /lots` without movements does not appear (column still disconnected, audit D08 → PR-9).
- The page has **no write actions**: lots are created by `create-lots` from Documents, loads and unloads from Movements. The detail links to `/movements?product_id=<id>` and, with `canEdit`, to the product in the catalog (`/catalog?product=<id>`); each lot links to `/traceability?lot=<id>` (D69). The local lot form (`LotFormModal`), the local movement history and the "+ Nuovo prodotto" local item form were removed.
- Recipes and Labels read products and stock from the backend since PR-12b; the local inventory tables are legacy data, written only by the development seed.

## Catalog: products, suppliers and lots (D68)

`/catalog` (`src/pages/Catalog.tsx`, every role) has two views kept in the URL (`?view=products|suppliers`); `?product=<id>` opens a product. Lists come from the server ordered by name, 50 at a time with "Carica altri" (`src/hooks/usePagedList.ts`: only the answer to the last search counts, and after a change every page already open is read again); cards below `md`, a table from `md` up. Creating needs `canCreate`, correcting `canEdit`; nothing is deleted here.

- **Product window** (`src/components/catalog/`): name, unit, code, usual supplier, allergens (`ProductLabelModal`, D49) and all its lots, newest first. "Nuovo prodotto" is `QuickProductModal`. Only the changed fields are sent, so the last save wins field by field.
- **Unit lock**: quantities of lots and movements are written in the product unit, so `PATCH /products/{id}` refuses another `default_unit` with 409 `product_unit_locked` once the product has a lot or a movement (`unit_locked` in the product detail; the page disables the field and says why, and only an explicit `false` enables it: after a rollback the previous server neither sends it nor refuses the change). To fix a wrong unit: rename the product, create a new one, replace it in the recipes; the lots stay on the old product and cannot be recorded for the new one, so a recall must be searched on both (the page says so). A new unit must be one of `backend/app/units.py` (422 `unit_unknown`).
- **Lots**: number, supplier, expiry date or "Senza scadenza" (`PATCH /lots/{id}`). The initial quantity is only shown, next to the current stock of the lot (`GET /movements/stock`): stock is corrected from the Movements page. Changing the supplier of a lot does not rewrite its movements.
- **Names**: a name already used (ignoring case and extra spaces) is a warning to confirm; for a new supplier or product the existing one is offered instead. A duplicated code or lot number is refused by the database (409 `integrity_conflict`) and explained in the window.
- With unsaved data the windows ask before closing, like the recipe form (D53).

| Endpoint | Optional parameters added (defaults unchanged) |
|----------|------------------------------------------------|
| `GET /api/v1/products` | `order=name` (ignoring case, then id), `allergens_unverified=true`; each row has `default_supplier_name` |
| `GET /api/v1/suppliers` | `order=name` |
| `GET /api/v1/lots` | `order=newest` (id descending; with `search`, the lot with exactly that number first, and separators do not count, D69), `usable=true` (without the lots whose movements are all voided, D69); each row has `supplier_name` |

## Migration: Dexie → PostgreSQL (M1B-B-SYNC-2)

La pagina `MigrationPage` (rotta `/migration`, visibile solo agli `admin` tramite `canAccessSettings`) migra i fornitori e i prodotti dalle tabelle legacy IndexedDB `suppliers` e `products` al backend PostgreSQL. Da PR-5 quelle tabelle non vengono più sovrascritte dalle liste del backend (che scrivono in `cache_*`), quindi contengono davvero i dati locali pre-backend.

### Garanzie

- **Sola lettura su Dexie**: i record locali non vengono mai modificati, sovrascritti o cancellati.
- **Nessun duplicato**: prima di creare, si confronta con il backend; i record già presenti sono marcati come "already present".
- **Idempotente**: può essere ripetuta più volte senza creare duplicati. Le risposte del backend (snake_case: `default_unit`, `default_supplier_id`) sono mappate con i mapper dei repository prima del confronto (audit D15: prima i prodotti venivano ricreati a ogni esecuzione).
- **Seed demo escluso**: i fornitori e i prodotti del seed di sviluppo (stessi nome e contatto, o nome, unità e fornitore del seed) non vengono mai inviati al backend; il report li conta in `suppliersSeedSkipped` / `productsSeedSkipped`.
- **Conflitti visibili**: se un nome si risolve a multiple record backend, o il fornitore di un prodotto non è mappabile, l'elemento va in "conflict" e non viene creato.
- **Errori isolati**: un POST fallito non blocca la migrazione; l'errore viene registrato nel report.
- **Report**: salvato in localStorage sotto chiave `migration-report` (nessun segreto/token), con categorie `created`, `alreadyPresent`, `conflict`, `error`.

### Repository

`src/repositories/migrationRepository.ts` espone `runMigration()`, `getLastMigrationReport()` e `clearMigrationReport()`. Usa `apiClient` (con token e refresh automatico) per chiamare `GET` e `POST` su `/suppliers` e `/products` (path relativi alla base `/api/v1` di `apiClient`) leggendo tutte le pagine (`fetchAllPages`, limit 100).