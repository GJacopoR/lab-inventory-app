# Decision: Shared Label Preview/Print Flow

## Context

RecipeDetail and Labels both needed label preview capability.

## Decision

Single `LabelPreviewModal` component in `src/components/ui/LabelPreviewModal.tsx` used by both pages.

## Consequences

- Consistent preview across both paths
- Clean print output (buttons hidden with `print-none` class)
- Modal has `print-none`, print-only `.print-label` div for actual label
- Labels page auto-triggers `window.print()` after 500ms when `?prep=` URL param present; a tap on "Stampa
  etichetta" in the meantime replaces it (`onPrint`), so only one copy comes out
- No print, by button or automatic, while a new version of the app is waiting (D62, `printIfCurrent` in
  `src/util/appUpdate.ts`): the preview asks to update first (`docs/pwa-and-deploy.md`)
- A voided preparation (D67, `voided` prop) shows a screen-only warning with author, date and reason; it is
  not auto-printed and "Stampa etichetta" is disabled. The printed markup does not change
- The lists on screen may be old: `useLabelPreview` (both pages) reads the preparation again when the preview
  opens, and on the tap if the last answer is more than a minute old; until then the button is off. Without an
  answer nothing prints (there is no offline reprint) and the tap tries again. A recent answer keeps
  `window.print()` inside the tap, as Safari on iPhone wants
- Two preview modes: inline modal (RecipeDetail) vs auto-modal + auto-print (Labels with param)

## Label content (audit D44, 2026-12-26)

Preview and `.print-label` show the same text, checked word by word in `LabelPreviewModal.print.test.tsx`:

1. food name, lot code, quantity;
2. ingredients in descending order of weight, allergens in bold with their class in brackets;
3. "Può contenere: …" from `mayContainSnapshot`, only when there are traces;
4. "Da consumarsi preferibilmente entro il" (`best_before`) or "Da consumarsi entro il" (`use_by`);
5. storage condition and, if configured, the plant code.

- Allergen names come only from `src/domain/allergens.ts`, shared with `ProductLabelModal`.
- The operator is never printed: it stays in the preparation (`operator_name`) and in a screen-only note.
- The server orders the ingredients when it creates the snapshot (`LABEL_WEIGHT_G` in `recipes.py`):
  g/kg and ml/l are converted, volumes count as water (1 l = 1 kg, for ordering only). Units without a
  known weight (`pz`) go last, in recipe order, and a screen-only note asks to check them.
- Every allergen on a new label was confirmed by a person (`allergensVerifiedAt` on each ingredient of
  the snapshot, D49). Without it, on older labels, a screen-only warning asks to check the list.
- A label with no ingredients (made before D60 from a recipe without lines) shows a screen-only warning
  not to use it; new ones cannot be created.
- Snapshots are immutable. Labels created before this change keep their saved order: on screen a warning
  says so; the texts and "Può contenere" are rendered by the frontend, so a reprint shows the new ones.