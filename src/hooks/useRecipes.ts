import { useEffect, useRef, useState, useCallback } from 'react';
import {
  RecipeDetailView,
  RecipeSummary,
  NewPreparationInput,
  createPreparationBackend,
  describeApiError,
  getRecipeBackend,
  listPreparationsBackend,
  listRecipesBackend,
} from '../repositories/recipeBackendRepository';
import { RecipePreparation } from '../domain/recipeTypes';

/** Lista delle ricette (con `includeArchived` anche le archiviate) e dettaglio di una ricetta, dal backend (PR-12b). */
export function useRecipes(includeArchived = false) {
  const [recipes, setRecipes] = useState<RecipeSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<RecipeDetailView | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);

  // Solo l'ultima richiesta conta: cambiando filtro in fretta una risposta vecchia può arrivare dopo.
  const lastRequest = useRef(0);
  const loadRecipes = useCallback(async () => {
    const request = ++lastRequest.current;
    setLoading(true);
    setError(null);
    try {
      const list = await listRecipesBackend(includeArchived);
      if (request === lastRequest.current) setRecipes(list);
    } catch (err) {
      if (request === lastRequest.current) setError(describeApiError(err, 'Impossibile caricare le ricette'));
    } finally {
      if (request === lastRequest.current) setLoading(false);
    }
  }, [includeArchived]);

  useEffect(() => {
    loadRecipes();
  }, [loadRecipes]);

  const loadDetail = useCallback(async (id: number) => {
    setDetailError(null);
    try {
      setDetail(await getRecipeBackend(id));
    } catch (err) {
      setDetail(null);
      setDetailError(describeApiError(err, 'Impossibile caricare la ricetta'));
    }
  }, []);

  return { recipes, loading, error, loadDetail, detail, detailError, refresh: loadRecipes };
}

/** Preparazioni di una ricetta (etichette), dal backend (PR-12b). */
export function usePreparations() {
  const [preparations, setPreparations] = useState<RecipePreparation[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadPreparations = useCallback(async (recipeId?: number) => {
    setLoading(true);
    setError(null);
    try {
      setPreparations((await listPreparationsBackend(recipeId)).map((p) => p.label));
    } catch (err) {
      setError(describeApiError(err, 'Impossibile caricare le preparazioni'));
    } finally {
      setLoading(false);
    }
  }, []);

  /** Crea la preparazione sul server; gli errori (409, 422, 401…) arrivano al chiamante. */
  const createPreparation = async (recipeId: number, input: NewPreparationInput): Promise<RecipePreparation> => {
    const preparation = (await createPreparationBackend(recipeId, input)).label;
    setPreparations((prev) => [preparation, ...prev]);
    return preparation;
  };

  return { preparations, loading, error, loadPreparations, createPreparation, refresh: loadPreparations };
}
