import React from 'react';
import { Link } from 'react-router-dom';

type TraceLinkProps = {
  /** Numero mostrato accanto, per distinguere il collegamento da quelli delle altre righe. */
  number: string;
  onClick?: React.MouseEventHandler;
} & ({ lot: number } | { preparation: number });

/**
 * Collegamento alla pagina Tracciabilità (D69) da un lotto o da una preparazione. Il tocco non arriva alla
 * scheda che lo contiene: su una preparazione aprirebbe l'anteprima dell'etichetta.
 */
export const TraceLink: React.FC<TraceLinkProps> = ({ number, onClick, ...target }) => {
  const [text, to] =
    'lot' in target
      ? ['Dove è stato usato', `/traceability?lot=${target.lot}`]
      : ['Lotti usati', `/traceability?preparation=${target.preparation}`];
  return (
    <Link
      to={to}
      aria-label={`${text}: ${number}`}
      onClick={(e) => {
        e.stopPropagation();
        onClick?.(e);
      }}
      className="inline-flex min-h-[44px] items-center text-sm font-medium text-primary-600 hover:underline dark:text-primary-400"
    >
      {text}
    </Link>
  );
};
