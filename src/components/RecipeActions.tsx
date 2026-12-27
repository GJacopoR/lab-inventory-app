import React, { useState } from 'react';
import { Modal } from './ui/Modal';
import { Button } from './ui/Button';
import { useCapabilities } from '../auth/AuthContext';
import { CreateRecipeModal } from '../pages/Recipes';
import { RecipeDetailView, describeApiError, setRecipeArchivedBackend } from '../repositories/recipeBackendRepository';

/**
 * Modifica (canEdit), archiviazione e ripristino (canDelete) di una ricetta dal suo dettaglio (D53).
 * Le etichette già create non cambiano mai: hanno il loro snapshot e restano nell'archivio.
 */
export function RecipeActions({
  recipe,
  onChanged,
}: {
  recipe: RecipeDetailView;
  /** Ricetta da rileggere; `saved` è la versione appena scritta, assente se l'ha cambiata un altro. */
  onChanged: (saved?: RecipeDetailView) => void;
}) {
  const { canEdit, canDelete } = useCapabilities();
  const [editing, setEditing] = useState(false);
  const [askArchive, setAskArchive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const setArchived = async (archived: boolean) => {
    if (!canDelete || busy) return;
    setBusy(true);
    setError(null);
    try {
      const saved = await setRecipeArchivedBackend(recipe.id, archived);
      setAskArchive(false);
      onChanged(saved);
    } catch (err) {
      setError(describeApiError(err, archived ? 'Impossibile archiviare la ricetta' : 'Impossibile ripristinare la ricetta'));
    } finally {
      setBusy(false);
    }
  };
  const errorText = error && <p role="alert" className="mt-2 text-sm text-red-600 dark:text-red-400">{error}</p>;

  if (recipe.archivedAt) {
    return (
      <div data-testid="recipe-archived" className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-200">
        <p>
          <span className="font-semibold">Ricetta archiviata</span> il {new Date(recipe.archivedAt).toLocaleDateString('it-IT')}:
          non è nell'elenco e non si può modificare né preparare. Le etichette già create si possono ristampare.
          {!canDelete && ' Per ripristinarla chiedi a un amministratore.'}
        </p>
        {canDelete && (
          <Button type="button" variant="secondary" className="mt-3 min-h-[44px]" onClick={() => setArchived(false)} disabled={busy}>
            Ripristina ricetta
          </Button>
        )}
        {errorText}
      </div>
    );
  }

  return (
    <>
      {(canEdit || canDelete) && (
        <div className="flex flex-wrap gap-2">
          {canEdit && (
            <Button type="button" variant="secondary" className="min-h-[44px]" onClick={() => setEditing(true)}>
              Modifica ricetta
            </Button>
          )}
          {canDelete && (
            <Button type="button" variant="secondary" className="min-h-[44px]" onClick={() => { setError(null); setAskArchive(true); }}>
              Archivia ricetta
            </Button>
          )}
        </div>
      )}

      {editing && canEdit && (
        <CreateRecipeModal
          open
          recipe={recipe}
          onClose={() => setEditing(false)}
          onSaved={(saved) => {
            setEditing(false);
            onChanged(saved);
          }}
          onReload={() => {
            setEditing(false);
            onChanged();
          }}
        />
      )}

      <Modal isOpen={askArchive} onClose={() => setAskArchive(false)} title="Archiviare la ricetta?" size="sm">
        <div data-testid="recipe-archive-confirm" className="space-y-3 text-sm text-gray-700 dark:text-gray-300">
          <p>«{recipe.name}» non comparirà più nell'elenco delle ricette e non si potranno creare nuove etichette.</p>
          <p>Le etichette già create non cambiano: restano nella pagina Etichette e si possono ristampare.</p>
          <p>Per riaverla: in Ricette spunta «Mostra archiviate», aprila e tocca «Ripristina ricetta».</p>
          {errorText}
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" className="min-h-[44px]" onClick={() => setAskArchive(false)}>Annulla</Button>
            <Button type="button" variant="primary" className="min-h-[44px]" onClick={() => setArchived(true)} disabled={busy}>
              {busy ? 'Archiviazione…' : 'Archivia'}
            </Button>
          </div>
        </div>
      </Modal>
    </>
  );
}
