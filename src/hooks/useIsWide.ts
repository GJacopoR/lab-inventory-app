import { useEffect, useState } from 'react';

const WIDE_QUERY = '(min-width: 768px)';

/** Da `md` in su la tabella, sotto le schede: una sola delle due è nel DOM (come in Movimenti, D52). */
export function useIsWide(): boolean {
  const [wide, setWide] = useState(() => window.matchMedia?.(WIDE_QUERY).matches ?? true);
  useEffect(() => {
    const query = window.matchMedia?.(WIDE_QUERY);
    if (!query) return;
    const onChange = () => setWide(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);
  return wide;
}
