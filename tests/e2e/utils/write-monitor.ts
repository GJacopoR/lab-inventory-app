/**
 * Write Monitor for E2E Tests
 *
 * Instruments IndexedDB (IDBObjectStore) and Dexie Table methods to detect
 * any persistent writes during review actions. Also monitors HTTP mutative
 * requests (POST/PUT/PATCH/DELETE) to non-mocked endpoints.
 *
 * Usage:
 *   await page.addInitScript(writeMonitorScript);
 *   // ... perform actions ...
 *   const calls = await page.evaluate(() => window.__writeMonitor.getCalls());
 *   expect(calls.indexedDB).toHaveLength(0);
 *   expect(calls.http).toHaveLength(0);
 */

export const writeMonitorScript = `
(function() {
  'use strict';

  const calls = {
    indexedDB: [],
    http: []
  };

  // Helper to record a call
  function record(type, method, details) {
    calls[type].push({
      method,
      details,
      timestamp: Date.now(),
      stack: new Error().stack
    });
  }

  // ============================================================
  // IndexedDB Instrumentation (IDBObjectStore)
  // ============================================================
  const idbMethods = ['add', 'put', 'delete', 'clear'];
  const originalIDBObjectStore = window.IDBObjectStore;
  if (originalIDBObjectStore) {
    const proto = originalIDBObjectStore.prototype;
    for (const method of idbMethods) {
      const original = proto[method];
      if (original) {
        proto[method] = function(...args) {
          record('indexedDB', method, {
            storeName: this.name,
            args: args.map(a => {
              if (a instanceof IDBKeyRange) return '[IDBKeyRange]';
              if (a instanceof Array) return '[Array]';
              if (a && typeof a === 'object') return '[Object]';
              return a;
            })
          });
          return original.apply(this, args);
        };
      }
    }
  }

  // Also instrument IDBDatabase.createObjectStore to catch dynamic stores
  const originalCreateObjectStore = IDBDatabase.prototype.createObjectStore;
  IDBDatabase.prototype.createObjectStore = function(name, options) {
    const store = originalCreateObjectStore.call(this, name, options);
    // The store's methods are already wrapped via prototype
    return store;
  };

  // ============================================================
  // Dexie Table Instrumentation (if Dexie is loaded)
  // ============================================================
  // We wrap the common Dexie Table methods. This works whether
  // Dexie is loaded before or after this script.
  const dexieMethods = [
    'add', 'put', 'bulkAdd', 'bulkPut',
    'update', 'delete', 'bulkDelete', 'clear'
  ];

  function wrapDexieTable(table) {
    if (!table || table.__wrapped) return;
    for (const method of dexieMethods) {
      const original = table[method];
      if (typeof original === 'function') {
        table[method] = function(...args) {
          record('indexedDB', 'dexie.' + method, {
            tableName: table.name,
            args: args.map(a => {
              if (Array.isArray(a)) return '[Array(' + a.length + ')]';
              if (a && typeof a === 'object') return '[Object]';
              return a;
            })
          });
          return original.apply(this, args);
        };
      }
    }
    table.__wrapped = true;
  }

  // Hook into Dexie when it becomes available
  const checkDexie = setInterval(() => {
    if (window.Dexie && window.Dexie.Table) {
      const Table = window.Dexie.Table;
      for (const method of dexieMethods) {
        const original = Table.prototype[method];
        if (original && !Table.prototype[method].__wrapped) {
          Table.prototype[method] = function(...args) {
            record('indexedDB', 'dexie.' + method, {
              tableName: this.name,
              args: args.map(a => {
                if (Array.isArray(a)) return '[Array(' + a.length + ')]';
                if (a && typeof a === 'object') return '[Object]';
                return a;
              })
            });
            return original.apply(this, args);
          };
          Table.prototype[method].__wrapped = true;
        }
      }
      clearInterval(checkDexie);
    }
  }, 50);

  // ============================================================
  // HTTP Mutative Request Monitoring (fetch)
  // ============================================================
  const mutativeMethods = ['POST', 'PUT', 'PATCH', 'DELETE'];
  const originalFetch = window.fetch;
  window.fetch = function(input, init) {
    const method = (init?.method || 'GET').toUpperCase();
    const url = typeof input === 'string' ? input : input?.url || '';
    if (mutativeMethods.includes(method) && !url.includes('/ocr/extract')) {
      record('http', method, {
        url,
        body: init?.body ? (typeof init.body === 'string' ? init.body.substring(0, 200) : '[FormData/Blob]') : null
      });
    }
    return originalFetch.apply(this, arguments);
  };

  // ============================================================
  // HTTP Mutative Request Monitoring (XMLHttpRequest)
  // ============================================================
  const originalXHROpen = XMLHttpRequest.prototype.open;
  const originalXHRSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function(method, url) {
    this._writeMonitorMethod = method.toUpperCase();
    this._writeMonitorUrl = url;
    return originalXHROpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function(body) {
    const method = this._writeMonitorMethod;
    const url = this._writeMonitorUrl;
    if (method && mutativeMethods.includes(method) && !url.includes('/ocr/extract')) {
      record('http', method, {
        url,
        body: body ? (typeof body === 'string' ? body.substring(0, 200) : '[FormData/Blob]') : null
      });
    }
    return originalXHRSend.apply(this, arguments);
  };

  // ============================================================
  // Public API
  // ============================================================
  window.__writeMonitor = {
    getCalls: () => ({
      indexedDB: [...calls.indexedDB],
      http: [...calls.http]
    }),
    reset: () => {
      calls.indexedDB = [];
      calls.http = [];
    },
    hasWrites: () => calls.indexedDB.length > 0 || calls.http.length > 0
  };

  // Expose for debugging
  console.log('[WriteMonitor] Initialized');
})();
`;

/**
 * TypeScript types for write monitor results
 */
export interface IndexedDBCall {
  method: string;
  details: {
    storeName?: string;
    tableName?: string;
    args: unknown[];
  };
  timestamp: number;
  stack?: string;
}

export interface HTTPCall {
  method: string;
  details: {
    url: string;
    body: string | null;
  };
  timestamp: number;
  stack?: string;
}

export interface WriteMonitorResult {
  indexedDB: IndexedDBCall[];
  http: HTTPCall[];
}

/**
 * Helper to get write monitor results from page
 */
export async function getWriteMonitorCalls(page): Promise<WriteMonitorResult> {
  return page.evaluate(() => window.__writeMonitor.getCalls());
}

/**
 * Helper to reset write monitor
 */
export async function resetWriteMonitor(page): Promise<void> {
  await page.evaluate(() => window.__writeMonitor.reset());
}

/**
 * Helper to assert no writes occurred
 */
export async function assertNoWrites(page, actionDescription: string): Promise<void> {
  const calls = await getWriteMonitorCalls(page);
  const indexedDBWrites = calls.indexedDB.filter(c =>
    ['add', 'put', 'delete', 'clear', 'dexie.add', 'dexie.put', 'dexie.bulkAdd', 'dexie.bulkPut', 'dexie.update', 'dexie.delete', 'dexie.bulkDelete', 'dexie.clear'].includes(c.method)
  );
  const httpWrites = calls.http.filter(c =>
    ['POST', 'PUT', 'PATCH', 'DELETE'].includes(c.method)
  );

  if (indexedDBWrites.length > 0) {
    const details = indexedDBWrites.map(c =>
      `${c.method} on ${c.details.storeName || c.details.tableName} with args: ${JSON.stringify(c.details.args)}`
    ).join('\n  ');
    throw new Error(`${actionDescription}: Unexpected IndexedDB writes detected:\n  ${details}`);
  }

  if (httpWrites.length > 0) {
    const details = httpWrites.map(c =>
      `${c.method} ${c.details.url}${c.details.body ? ' body: ' + c.details.body : ''}`
    ).join('\n  ');
    throw new Error(`${actionDescription}: Unexpected HTTP writes detected:\n  ${details}`);
  }
}