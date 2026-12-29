import { expect } from 'vitest';
import { waitFor } from '@testing-library/react';

/** La finestra si è appena aperta o ha cambiato contenuto (D69): aspetta che i tocchi e Invio contino di nuovo. */
export const settled = () => waitFor(() => expect(document.querySelector('.pointer-events-none')).toBeNull());
