import { useEffect, useState } from 'react';

/** Più dell'intervallo tra i due tocchi di un doppio tocco, meno del tempo per leggere e rispondere. */
export const SETTLE_MS = 500;

const NOTHING = {};

/**
 * true per un attimo quando cambia ciò che si vede (`view`): sotto il dito compare un altro comando, e il
 * secondo tocco di un doppio tocco lo premerebbe senza che nessuno l'abbia guardato (D69). Con `fromStart`
 * anche appena compare.
 */
export function useSettling(view: unknown, fromStart = false): boolean {
  const [settled, setSettled] = useState(fromStart ? NOTHING : view);
  const settling = view !== settled;
  useEffect(() => {
    if (!settling) return;
    const timer = setTimeout(() => setSettled(view), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [view]);
  return settling;
}
