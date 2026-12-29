import React, { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useRecipes } from '../hooks/useRecipes';
import { Button } from '../components/ui/Button';
import { Modal } from '../components/ui/Modal';
import { NumberStepper } from '../components/ui/NumberStepper';
import { ProductSearchSelect } from '../components/ui/ProductSearchSelect';
import {
  RecipeDetailView,
  createRecipeBackend,
  describeApiError,
  isRecipeChanged,
  updateRecipeBackend,
} from '../repositories/recipeBackendRepository';
import { AnimatedPage } from '../components/ui/PageHeader';
import { useCapabilities } from '../auth/AuthContext';

/** Recipe list page with modal-based create form */
const Recipes: React.FC = () => {
  const [showArchived, setShowArchived] = useState(false);
  const { recipes, loading, error, refresh } = useRecipes(showArchived);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showDetailModal, setShowDetailModal] = useState(false);
  const [selectedRecipeId, setSelectedRecipeId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const { canCreate } = useCapabilities();

  // Filter recipes by name
  const filteredRecipes = recipes.filter(r =>
    r.name.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <AnimatedPage>
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Ricette</h1>
          {canCreate && (
            <Button variant="primary" onClick={() => setShowCreateModal(true)}>
              Nuova ricetta
            </Button>
          )}
        </div>

        {/* Search bar */}
        <input
          type="text"
          placeholder="Cerca ricette..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="w-full max-w-md px-3 py-2 border border-gray-300 dark:border-brand-600 rounded-xl bg-white dark:bg-brand-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500"
        />
        <label className="!mt-2 flex w-fit items-center gap-2 min-h-[44px] text-sm text-gray-700 dark:text-gray-300">
          <input type="checkbox" className="h-5 w-5" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
          Mostra archiviate
        </label>

        {loading ? (
          <p className="text-gray-600 dark:text-gray-400">Caricamento…</p>
        ) : error ? (
          <div role="alert" data-testid="recipes-error" className="rounded-xl border border-red-200 bg-red-50 p-4 text-red-700 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
            <p>{error}</p>
            <Button type="button" variant="secondary" className="mt-2" onClick={refresh}>Riprova</Button>
          </div>
        ) : filteredRecipes.length === 0 ? (
          <p className="text-gray-600 dark:text-gray-400">
            {search ? 'Nessuna ricetta trovata.' : 'Nessuna ricetta presente.'}
          </p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredRecipes.map((r) => (
              <Link
                key={r.id}
                to={`/recipes/${r.id}`}
                className="block bg-white dark:bg-brand-800 rounded-xl border border-gray-200 dark:border-brand-700 p-4 hover:shadow-md hover:-translate-y-1 transition-all"
              >
                <h3 className="font-semibold text-gray-900 dark:text-white">{r.name}</h3>
                {r.archivedAt && <p className="text-sm font-semibold text-amber-700 dark:text-amber-300">Archiviata</p>}
                {r.description && (
                  <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">{r.description}</p>
                )}
              </Link>
            ))}
          </div>
        )}

        {showCreateModal && (
        <CreateRecipeModal
          open={showCreateModal}
          onClose={() => setShowCreateModal(false)}
          onSaved={() => {
            setShowCreateModal(false);
            refresh();
          }}
        />
        )}
      </div>
    </AnimatedPage>
  );
};

interface IngredientRow {
  productId: string;
  productName: string;
  /** Testo digitato nella ricerca e non scelto dall'elenco. */
  query: string;
  quantity: number;
  unit: string;
}

export interface RecipeFormError {
  /** Riga dell'ingrediente (da 1), assente per gli errori della ricetta. */
  row?: number;
  field: 'yield' | 'ingredients' | 'product' | 'quantity' | 'unit';
  message: string;
}

/**
 * Controlli prima del salvataggio di una nuova ricetta: resa > 0, almeno un ingrediente e,
 * per ogni riga, prodotto scelto dall'elenco, quantità > 0 e unità. Nessuna riga si scarta.
 */
export function validateRecipeForm(
  expectedYield: number,
  rows: Array<Pick<IngredientRow, 'productId' | 'query' | 'quantity' | 'unit'>>,
): RecipeFormError[] {
  const errors: RecipeFormError[] = [];
  if (!(expectedYield > 0)) {
    errors.push({ field: 'yield', message: 'La resa prevista deve essere maggiore di 0.' });
  }
  if (rows.length === 0) {
    errors.push({ field: 'ingredients', message: 'Aggiungi almeno un ingrediente.' });
  }
  rows.forEach((r, i) => {
    const row = i + 1;
    if (!r.productId) {
      const typed = r.query.trim();
      errors.push({
        row,
        field: 'product',
        message: typed
          ? `Riga ${row}: «${typed}» non è un prodotto dell'elenco. Sceglilo tra i risultati della ricerca, crealo con l'ultima voce dei risultati o rimuovi la riga.`
          : `Riga ${row}: scegli un prodotto dall'elenco o rimuovi la riga.`,
      });
    }
    if (!(Number(r.quantity) > 0)) {
      errors.push({ row, field: 'quantity', message: `Riga ${row}: la quantità deve essere maggiore di 0.` });
    }
    if (!r.unit) {
      errors.push({ row, field: 'unit', message: `Riga ${row}: scegli l'unità.` });
    }
  });
  return errors;
}

/** Unità proposte dal modulo; una ricetta importata può averne un'altra, che resta selezionabile. */
const UNITS = ['kg', 'g', 'l', 'ml', 'pz'];

/**
 * Finestra di una ricetta: nuova oppure, con `recipe`, la modifica di quella esistente (D53).
 * Le etichette già create hanno il loro snapshot e non cambiano. Con dati non salvati Esc, il tocco
 * fuori, ✕ e "Annulla" chiedono conferma prima di chiudere.
 */
export function CreateRecipeModal({
  open,
  recipe,
  onClose,
  onSaved,
  onReload,
}: {
  open: boolean;
  /** Ricetta da modificare; assente = ricetta nuova. */
  recipe?: RecipeDetailView;
  onClose: () => void;
  onSaved: (saved: RecipeDetailView) => void;
  /** Solo in modifica: la ricetta è cambiata sul server, si chiude e si rilegge. */
  onReload?: () => void;
}) {
  const [name, setName] = useState(recipe?.name ?? '');
  const [expectedYield, setExpectedYield] = useState(recipe?.expectedYield ?? 0);
  const [yieldUnit, setYieldUnit] = useState(recipe?.yieldUnit ?? '');
  const [ingredients, setIngredients] = useState<IngredientRow[]>(() =>
    (recipe?.ingredients ?? []).map((i) => ({
      productId: String(i.productId), productName: i.productName, query: '', quantity: i.quantity, unit: i.unit,
    })),
  );
  // Versione dei dati copiati qui sopra: `recipe` può essere riletta mentre il modulo è aperto, e con la
  // versione nuova il server accetterebbe i dati vecchi cancellando le modifiche degli altri.
  const [openedVersion] = useState(recipe?.updatedAt);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [formErrors, setFormErrors] = useState<RecipeFormError[]>([]);
  const [saving, setSaving] = useState(false);
  /** Il server ha rifiutato la modifica: ricetta cambiata da altri dopo l'apertura. */
  const [changedElsewhere, setChangedElsewhere] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);

  // Contenuto del modulo, senza le righe ancora del tutto vuote: chiudendo non si perde nulla.
  const content = () =>
    JSON.stringify([name, expectedYield, yieldUnit, ingredients.filter((i) => i.productId || i.query.trim() || i.quantity || i.unit)]);
  const [initialContent] = useState(content);
  const dirty = content() !== initialContent;
  const requestClose = () => {
    if (saving) return;
    if (dirty) setConfirmClose(true);
    else onClose();
  };

  // Ingredienti = prodotti del magazzino, cercati nel backend riga per riga (D31): non si
  // scarica più l'intero catalogo all'apertura della finestra.
  const addIngredientLine = () => {
    setIngredients((prev) => [...prev, { productId: '', productName: '', query: '', quantity: 0, unit: '' }]);
  };

  const updateIngredient = (index: number, field: keyof typeof ingredients[0], value: string | number) => {
    setIngredients((prev) => {
      const copy = [...prev];
      (copy[index] as any)[field] = value;
      return copy;
    });
  };

  const removeIngredient = (index: number) => {
    setIngredients((prev) => prev.filter((_, i) => i !== index));
    setFormErrors([]); // i numeri di riga cambiano: gli errori si ricalcolano al prossimo salvataggio
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaveError(null);
    // Nessuna riga viene scartata in silenzio: ogni riga incompleta blocca il salvataggio
    // con un messaggio che la indica (prima una riga senza prodotto spariva dalla ricetta).
    const errors = validateRecipeForm(Number(expectedYield), ingredients);
    setFormErrors(errors);
    if (errors.length > 0) return;
    if (recipe && !dirty) return onClose();
    setSaving(true);
    try {
      const input = {
        name,
        // Il modulo non la mostra: si rimanda com'è, altrimenti la modifica la cancellerebbe.
        description: recipe?.description,
        expectedYield: Number(expectedYield),
        yieldUnit,
        ingredients: ingredients.map((ing) => ({
          productId: Number(ing.productId),
          quantity: Number(ing.quantity),
          unit: ing.unit,
        })),
      };
      onSaved(recipe ? await updateRecipeBackend(recipe.id, input, openedVersion) : await createRecipeBackend(input));
    } catch (err) {
      setChangedElsewhere(isRecipeChanged(err));
      setSaveError(describeApiError(err, recipe ? 'Impossibile salvare le modifiche' : 'Impossibile creare la ricetta'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal isOpen={open} onClose={requestClose} title={recipe ? 'Modifica ricetta' : 'Nuova ricetta'} size="lg">
      {confirmClose && (
        <div role="alertdialog" aria-label="Dati non salvati" data-testid="recipe-unsaved" className="space-y-4">
          <p className="text-gray-900 dark:text-white">
            Hai scritto dati non ancora salvati. Se chiudi adesso vanno persi.
          </p>
          <div className="flex flex-col gap-2 sm:flex-row-reverse">
            <Button type="button" variant="primary" className="min-h-[44px]" autoFocus onClick={() => setConfirmClose(false)}>
              Continua a modificare
            </Button>
            <Button type="button" variant="secondary" className="min-h-[44px]" onClick={onClose}>
              Chiudi senza salvare
            </Button>
          </div>
        </div>
      )}
      {/* Durante la domanda il modulo resta montato, solo nascosto: quanto scritto non si perde. */}
      <form onSubmit={handleSubmit} className="space-y-4" hidden={confirmClose}>
        {recipe && (
          <p data-testid="recipe-edit-note" className="text-sm text-gray-600 dark:text-gray-400">
            Le etichette già create non cambiano: le modifiche valgono per le prossime preparazioni.
          </p>
        )}
        <div>
          <label className="block text-sm font-medium mb-2 text-gray-700 dark:text-gray-300">Nome</label>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full px-3 py-2 border border-gray-300 dark:border-brand-600 rounded-xl bg-white dark:bg-brand-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500"
            required
          />
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium mb-2 text-gray-700 dark:text-gray-300">Resa prevista</label>
            <NumberStepper label="Resa prevista" value={expectedYield} onChange={setExpectedYield} unit="" />
          </div>
          <div>
            <label className="block text-sm font-medium mb-2 text-gray-700 dark:text-gray-300">Unità di resa</label>
            <select
              value={yieldUnit}
              onChange={(e) => setYieldUnit(e.target.value)}
              className="w-full px-3 py-2 border border-gray-300 dark:border-brand-600 rounded-xl bg-white dark:bg-brand-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500"
              required
            >
              <option value="">Unità</option>
              <option value="kg">kg</option>
              <option value="g">g</option>
              <option value="l">l</option>
              <option value="ml">ml</option>
              <option value="pz">pz</option>
              {yieldUnit && !UNITS.includes(yieldUnit) && <option value={yieldUnit}>{yieldUnit}</option>}
            </select>
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between mb-2">
            <h3 className="font-medium text-gray-900 dark:text-white">Ingredienti</h3>
            <Button type="button" variant="secondary" onClick={addIngredientLine} className="text-xs py-1 px-2">
              Aggiungi
            </Button>
          </div>
          {ingredients.length === 0 ? (
            <p className="text-sm text-gray-500 dark:text-gray-400">Nessun ingrediente aggiunto.</p>
          ) : (
            <div className="space-y-2">
              {ingredients.map((ing, idx) => (
                <div key={idx} className="flex gap-2 flex-wrap justify-between items-center">
                  <div className="flex-1 min-w-[12rem]">
                    <ProductSearchSelect
                      allowCreate
                      label={`Prodotto ingrediente ${idx + 1}`}
                      testId={`ingredient-product-${idx + 1}`}
                      value={ing.productId ? Number(ing.productId) : null}
                      selectedName={ing.productName || undefined}
                      invalid={formErrors.some((fe) => fe.row === idx + 1 && fe.field === 'product')}
                      onQueryChange={(q) => updateIngredient(idx, 'query', q)}
                      onChange={(p) => {
                        updateIngredient(idx, 'productId', p ? String(p.id) : '');
                        updateIngredient(idx, 'productName', p ? p.name : '');
                        // Quantità e unità erano del prodotto tolto: con la sola unità nuova 500 g
                        // diventavano 500 kg. La quantità a 0 ferma il salvataggio finché non si riscrive.
                        if (!p) {
                          updateIngredient(idx, 'unit', '');
                          updateIngredient(idx, 'quantity', 0);
                        }
                        if (p && !ing.unit && ['kg', 'g', 'l', 'ml', 'pz'].includes(p.defaultUnit)) {
                          updateIngredient(idx, 'unit', p.defaultUnit);
                        }
                      }}
                    />
                  </div>
                  <NumberStepper label={`Quantità ingrediente ${idx + 1}`} value={ing.quantity} onChange={(v) => updateIngredient(idx, 'quantity', v)} unit={ing.unit} />
                  <select
                    value={ing.unit}
                    onChange={(e) => updateIngredient(idx, 'unit', e.target.value)}
                    className="w-24 px-2 py-1.5 border border-gray-300 dark:border-brand-600 rounded-lg bg-white dark:bg-brand-700 text-gray-900 dark:text-white text-sm"
                    required
                  >
                    <option value="">Unità</option>
                    <option value="kg">kg</option>
                    <option value="g">g</option>
                    <option value="l">l</option>
                    <option value="ml">ml</option>
                    <option value="pz">pz</option>
                    {ing.unit && !UNITS.includes(ing.unit) && <option value={ing.unit}>{ing.unit}</option>}
                  </select>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => removeIngredient(idx)}
                    className="px-2 py-1.5 text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20"
                  >
                    Rimuovi ingrediente
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>

        {formErrors.length > 0 && (
          <div role="alert" data-testid="recipe-form-errors" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
            <p className="font-medium">Ricetta non salvata: correggi queste righe.</p>
            <ul className="mt-1 list-disc pl-5">
              {formErrors.map((fe, i) => <li key={i}>{fe.message}</li>)}
            </ul>
          </div>
        )}
        {saveError && <p role="alert" data-testid="recipe-save-error" className="text-sm text-red-600 dark:text-red-400">{saveError}</p>}
        {changedElsewhere && (
          <div className="text-sm text-gray-700 dark:text-gray-300">
            <p>Ricarica la ricetta per vedere la versione attuale, poi rifai le modifiche che servono. Quelle scritte qui vanno perse.</p>
            <Button type="button" variant="secondary" className="mt-2 min-h-[44px]" onClick={onReload}>Ricarica la ricetta</Button>
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="secondary" onClick={requestClose}>
            Annulla
          </Button>
          <Button type="submit" variant="primary" disabled={saving || changedElsewhere}>
            {saving ? 'Salvataggio…' : recipe ? 'Salva modifiche' : 'Crea'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export default Recipes;