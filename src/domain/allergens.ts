import type { AllergenTag } from './inventoryTypes';

/**
 * Nomi italiani dei 14 allergeni dell'allegato II del Reg. UE 1169/2011: unico elenco per
 * l'etichetta (LabelPreviewModal) e per la finestra Allergeni (ProductLabelModal).
 */
export const ALLERGEN_NAMES: Record<AllergenTag, string> = {
  cereals_containing_gluten: 'Cereali contenenti glutine',
  crustaceans: 'Crostacei',
  eggs: 'Uova',
  fish: 'Pesce',
  peanuts: 'Arachidi',
  soybeans: 'Soia',
  milk: 'Latte',
  nuts: 'Frutta a guscio',
  celery: 'Sedano',
  mustard: 'Senape',
  sesame: 'Semi di sesamo',
  sulphites: 'Anidride solforosa e solfiti',
  lupin: 'Lupini',
  molluscs: 'Molluschi',
};

/** Elenco leggibile; un codice sconosciuto resta visibile com'è, mai nascosto. */
export function allergenNames(tags: readonly AllergenTag[]): string {
  return tags.map((t) => ALLERGEN_NAMES[t] ?? t).join(', ');
}
