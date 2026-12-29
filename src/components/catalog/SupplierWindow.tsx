import React, { useId, useState } from 'react';
import { Button } from '../ui/Button';
import { sameName } from '../ui/RemoteSearchSelect';
import { readableError } from '../../hooks/usePagedList';
import { createSupplierBackend, listSuppliersFromBackend, updateSupplierBackend } from '../../repositories/supplierRepository';
import type { SupplierListItem } from '../../models';
import { FIELD_CLASS, FormWindow, LABEL_CLASS, WARNING_CLASS, cleanName, findSameName } from './shared';

/**
 * Fornitore nuovo (canCreate) o, con `supplier`, da correggere (canEdit). Un nome già in elenco: per un
 * fornitore nuovo si propone quello, senza doppioni; per una correzione è un avviso da confermare.
 */
export function SupplierWindow({
  supplier,
  onClose,
  onSaved,
  onOpen,
}: {
  supplier?: SupplierListItem;
  onClose: () => void;
  onSaved: (saved: SupplierListItem) => void;
  /** Apre il fornitore già in elenco al posto di quello nuovo. */
  onOpen: (existing: SupplierListItem) => void;
}) {
  const id = useId();
  const [name, setName] = useState(supplier?.name ?? '');
  const [contact, setContact] = useState(supplier?.contact ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [twins, setTwins] = useState<SupplierListItem[]>([]);

  const nameChanged = name !== (supplier?.name ?? '');
  const contactChanged = contact !== (supplier?.contact ?? '');

  const save = async (acceptTwins: boolean) => {
    if (busy) return;
    const wanted = cleanName(name);
    setTwins([]);
    setError(wanted ? null : 'Scrivi il nome del fornitore.');
    if (!wanted) return;
    if (supplier && !nameChanged && !contactChanged) return onClose();
    setBusy(true);
    try {
      if (!acceptTwins && !(supplier && sameName(wanted, supplier.name))) {
        const same = await findSameName((word) => listSuppliersFromBackend({ search: word, limit: 100 }), wanted, supplier?.id);
        if (same.length > 0) return setTwins(same);
      }
      onSaved(
        supplier
          ? await updateSupplierBackend(supplier.id, {
              ...(nameChanged && { name: wanted }),
              ...(contactChanged && { contact: contact.trim() || null }),
            })
          : await createSupplierBackend({ name: wanted, contact: contact.trim() || undefined }),
      );
    } catch (err) {
      setError(readableError(err, 'Impossibile salvare il fornitore'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormWindow title={supplier ? 'Modifica fornitore' : 'Nuovo fornitore'} dirty={nameChanged || contactChanged} busy={busy} onClose={onClose}>
      {(requestClose) => (
        <form
          className="space-y-4"
          data-testid="supplier-form"
          onSubmit={(e) => {
            e.preventDefault();
            save(false);
          }}
        >
          <div>
            <label htmlFor={`${id}-name`} className={LABEL_CLASS}>Nome</label>
            <input
              id={`${id}-name`}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setTwins([]);
              }}
              maxLength={200}
              required
              disabled={busy}
              className={FIELD_CLASS}
            />
          </div>
          <div>
            <label htmlFor={`${id}-contact`} className={LABEL_CLASS}>Contatto (facoltativo)</label>
            <input
              id={`${id}-contact`}
              value={contact}
              onChange={(e) => setContact(e.target.value)}
              maxLength={500}
              disabled={busy}
              placeholder="Telefono, email o persona"
              className={FIELD_CLASS}
            />
          </div>
          {twins.length > 0 && (
            <div role="alert" data-testid="supplier-twins" className={WARNING_CLASS}>
              {supplier ? (
                <>
                  <p>Un altro fornitore si chiama già così. Se salvi, nell&apos;elenco ce ne saranno due con lo stesso nome.</p>
                  <Button type="button" variant="secondary" className="min-h-[44px]" onClick={() => save(true)}>
                    Salva lo stesso
                  </Button>
                </>
              ) : (
                <>
                  <p>Questo fornitore è già in elenco: non serve aggiungerlo di nuovo.</p>
                  {twins.map((t) => (
                    <Button key={t.id} type="button" variant="secondary" className="min-h-[44px] max-w-full [overflow-wrap:anywhere]" onClick={() => onOpen(t)}>
                      Apri «{t.name}»
                    </Button>
                  ))}
                </>
              )}
            </div>
          )}
          {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>}
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" className="min-h-[44px]" onClick={requestClose} disabled={busy}>Annulla</Button>
            <Button type="submit" variant="primary" className="min-h-[44px]" disabled={busy}>
              {busy ? 'Salvataggio…' : supplier ? 'Salva' : 'Aggiungi fornitore'}
            </Button>
          </div>
        </form>
      )}
    </FormWindow>
  );
}
