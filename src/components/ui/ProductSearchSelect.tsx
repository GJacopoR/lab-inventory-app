import React, { useState } from 'react';
import { getProductFromBackend, listProductsFromBackend } from '../../repositories/productRepository';
import { getSupplierFromBackend, listSuppliersFromBackend } from '../../repositories/supplierRepository';
import { getLotFromBackend, listLotsFromBackend } from '../../repositories/lotRepository';
import { useCapabilities } from '../../auth/AuthContext';
import { QuickProductModal } from '../QuickProductModal';
import { RemoteSearchSelect, REMOTE_SEARCH_DEBOUNCE_MS, REMOTE_SEARCH_LIMIT, type RemoteOption, type RemoteSearchSelectProps } from './RemoteSearchSelect';

/** Attesa dopo l'ultimo tasto prima di interrogare il backend. */
export const PRODUCT_SEARCH_DEBOUNCE_MS = REMOTE_SEARCH_DEBOUNCE_MS;
/** Risultati per ricerca: si raffina scrivendo, senza scaricare tutto il catalogo. */
export const PRODUCT_SEARCH_LIMIT = REMOTE_SEARCH_LIMIT;

export interface ProductOption {
  id: number;
  name: string;
  defaultUnit: string;
}

interface CommonProps {
  value: number | null;
  /** Nome del valore scelto, se già noto (evita una richiesta). */
  selectedName?: string;
  label: string;
  placeholder?: string;
  /** Testo del pulsante che toglie la scelta (es. "Tutti" nei filtri). */
  clearLabel?: string;
  disabled?: boolean;
  testId?: string;
  /** Testo digitato e non ancora scelto. */
  onQueryChange?: (query: string) => void;
  /** Campo segnato come non valido. */
  invalid?: boolean;
}

const toOption = ({ id, name, defaultUnit }: ProductOption): RemoteOption<ProductOption> => ({ id, label: name, hint: defaultUnit, data: { id, name, defaultUnit } });

// Funzioni stabili (fuori dai componenti): RemoteSearchSelect le usa come dipendenze.
async function searchProducts(query: string): Promise<RemoteOption<ProductOption>[]> {
  const items = await listProductsFromBackend({ search: query || undefined, limit: PRODUCT_SEARCH_LIMIT });
  return items.map(toOption);
}
async function productName(id: number): Promise<string> {
  try {
    return (await getProductFromBackend(id)).name;
  } catch {
    return `Prodotto #${id}`;
  }
}

interface ProductSearchProps extends CommonProps {
  onChange: (product: ProductOption | null) => void;
}

/**
 * Scelta di un prodotto con ricerca lato server (D31): `GET /products?search=…&limit=20`
 * dopo una pausa di digitazione, invece delle sole prime 50 righe caricate in pagina.
 * Con `allowCreate` chi ha `canCreate` può creare dal campo il prodotto che manca (D53).
 */
export const ProductSearchSelect: React.FC<ProductSearchProps & { allowCreate?: boolean }> = ({ allowCreate, ...props }) =>
  allowCreate ? <CreatableProductSearch {...props} /> : <ProductSearch {...props} />;

const CreatableProductSearch: React.FC<ProductSearchProps> = (props) => {
  const { canCreate } = useCapabilities();
  const [creating, setCreating] = useState<{ name: string; choose: (o: RemoteOption<ProductOption>) => void } | null>(null);
  return (
    <>
      <ProductSearch
        {...props}
        create={canCreate ? {
          label: (query) => `Crea «${query}» come nuovo prodotto`,
          onCreate: (name, choose) => setCreating({ name, choose }),
        } : undefined}
      />
      {creating && (
        <QuickProductModal
          initialName={creating.name}
          onSelect={(p) => creating.choose(toOption(p))}
          onClose={() => setCreating(null)}
        />
      )}
    </>
  );
};

const ProductSearch: React.FC<ProductSearchProps & Pick<RemoteSearchSelectProps<ProductOption>, 'create'>> = ({
  selectedName,
  onChange,
  placeholder = 'Cerca prodotto…',
  ...rest
}) => (
  <RemoteSearchSelect<ProductOption>
    {...rest}
    selectedLabel={selectedName}
    placeholder={placeholder}
    emptyText="Nessun prodotto trovato."
    search={searchProducts}
    resolveLabel={productName}
    onChange={(o) => onChange(o ? o.data : null)}
  />
);

export interface SupplierOption {
  id: number;
  name: string;
}

async function searchSuppliers(query: string): Promise<RemoteOption<SupplierOption>[]> {
  const items = await listSuppliersFromBackend({ search: query || undefined, limit: REMOTE_SEARCH_LIMIT });
  return items.map((s) => ({ id: s.id, label: s.name, data: { id: s.id, name: s.name } }));
}
async function supplierName(id: number): Promise<string> {
  try {
    return (await getSupplierFromBackend(id)).name;
  } catch {
    return `Fornitore #${id}`;
  }
}

/** Scelta di un fornitore con ricerca lato server (D31): `GET /suppliers?search=…&limit=20`. */
export const SupplierSearchSelect: React.FC<CommonProps & { onChange: (supplier: SupplierOption | null) => void }> = ({
  selectedName,
  onChange,
  placeholder = 'Cerca fornitore…',
  ...rest
}) => (
  <RemoteSearchSelect<SupplierOption>
    {...rest}
    selectedLabel={selectedName}
    placeholder={placeholder}
    emptyText="Nessun fornitore trovato."
    search={searchSuppliers}
    resolveLabel={supplierName}
    onChange={(o) => onChange(o ? o.data : null)}
  />
);

export interface LotOption {
  id: number;
  lotNumber: string;
  productId: number;
  expiryDate?: string;
}

async function lotNumber(id: number): Promise<string> {
  try {
    return (await getLotFromBackend(id)).lot_number;
  } catch {
    return `Lotto #${id}`;
  }
}

/**
 * Scelta di un lotto con ricerca lato server (D31): `GET /lots?search=<numero>&product_id=…&limit=20`.
 * Con `productId` mostra solo i lotti di quel prodotto.
 */
export const LotSearchSelect: React.FC<CommonProps & { productId?: number; onChange: (lot: LotOption | null) => void }> = ({
  selectedName,
  onChange,
  productId,
  placeholder = 'Cerca numero di lotto…',
  ...rest
}) => (
  <RemoteSearchSelect<LotOption>
    {...rest}
    selectedLabel={selectedName}
    placeholder={placeholder}
    emptyText="Nessun lotto trovato."
    scopeKey={productId ?? 'tutti'}
    search={async (query) => {
      const items = await listLotsFromBackend({ search: query || undefined, product_id: productId, limit: REMOTE_SEARCH_LIMIT });
      return items.map((l) => ({
        id: l.id,
        label: l.lot_number,
        hint: l.expiry_date ? `scad. ${new Date(l.expiry_date).toLocaleDateString('it-IT')}` : undefined,
        data: { id: l.id, lotNumber: l.lot_number, productId: l.product_id, expiryDate: l.expiry_date },
      }));
    }}
    resolveLabel={lotNumber}
    onChange={(o) => onChange(o ? o.data : null)}
  />
);
