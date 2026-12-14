/**
 * Apre in una nuova scheda un file scaricato con le API autenticate (D41).
 *
 * Una navigazione a `/api/...` non porta l'intestazione Authorization e, con il service worker
 * attivo, riceveva `index.html` invece del file. Qui il file arriva con `fetch` + Bearer (refresh
 * compreso) e la scheda mostra un URL `blob:`.
 *
 * La scheda si apre SUBITO, nel gesto dell'utente: dopo un `await` iOS Safari e i blocchi popup
 * rifiutano `window.open`. Se la scheda non si apre, si usa un link temporaneo.
 */
export async function openBlobInNewTab(load: () => Promise<Blob>, fileName?: string): Promise<void> {
  const tab = window.open('', '_blank');
  if (tab) {
    try {
      tab.opener = null;
      tab.document.title = 'Caricamento…';
      tab.document.body.textContent = 'Caricamento del documento…';
    } catch {
      // Scheda di un'altra origine o già chiusa: si prosegue senza messaggio.
    }
  }
  let url: string | null = null;
  try {
    const blob = await load();
    url = URL.createObjectURL(blob);
    if (tab && !tab.closed) {
      tab.location.href = url;
    } else {
      const a = document.createElement('a');
      a.href = url;
      a.target = '_blank';
      a.rel = 'noopener';
      if (fileName) a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
    }
  } catch (err) {
    if (tab && !tab.closed) tab.close();
    throw err;
  } finally {
    // La scheda ha già iniziato a caricare il blob: l'URL si libera dopo un minuto.
    if (url) {
      const toRevoke = url;
      setTimeout(() => URL.revokeObjectURL(toRevoke), 60_000);
    }
  }
}
