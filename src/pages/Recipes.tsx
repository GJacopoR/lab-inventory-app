import React, { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useRecipes } from '../hooks/useRecipes';
import { Button } from '../components/ui/Button';
import { Modal } from '../components/ui/Modal';
import { NumberStepper } from '../components/ui/NumberStepper';
import { ProductSearchSelect } from '../components/ui/ProductSearchSelect';
import { createRecipeBackend, describeApiError } from '../repositories/recipeBackendRepository';
import { AnimatedPage } from '../components/ui/PageHeader';
import { useCapabilities } from '../auth/AuthContext';

/** Recipe list page with modal-based create form */
const Recipes: React.FC = () => {
  const { recipes, loading, error, refresh } = useRecipes();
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

// Modal-based create recipe form
function CreateRecipeModal({
  open,
  onClose,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState('');
  const [expectedYield, setExpectedYield] = useState(0);
  const [yieldUnit, setYieldUnit] = useState('');
  const [ingredients, setIngredients] = useState<IngredientRow[]>([]);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [formErrors, setFormErrors] = useState<RecipeFormError[]>([]);
  const [saving, setSaving] = useState(false);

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
    setSaving(true);
    try {
      await createRecipeBackend({
        name,
        expectedYield: Number(expectedYield),
        yieldUnit,
        ingredients: ingredients.map((ing) => ({
          productId: Number(ing.productId),
          quantity: Number(ing.quantity),
          unit: ing.unit,
        })),
      });
      onSaved();
    } catch (err) {
      setSaveError(describeApiError(err, 'Impossibile creare la ricetta'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal isOpen={open} onClose={onClose} title="Nuova ricetta" size="lg">
      <form onSubmit={handleSubmit} className="space-y-4">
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

        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Annulla
          </Button>
          <Button type="submit" variant="primary" disabled={saving}>
            {saving ? 'Salvataggio…' : 'Crea'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export default Recipes;