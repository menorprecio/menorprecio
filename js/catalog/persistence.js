export const CATALOG_SNAPSHOT_SCHEMA_VERSION = 1;
export const CATALOG_DATABASE_NAME = "menorprecio-local-catalog";
export const CATALOG_DATABASE_VERSION = 1;
const STORE_NAME = "snapshots";
const SNAPSHOT_KEY = "current";

export function emptyCatalogSnapshot() {
  return {
    schemaVersion: CATALOG_SNAPSHOT_SCHEMA_VERSION,
    revision: 0,
    savedAt: null,
    offers: [],
    catalogItems: [],
    priceObservations: [],
    catalogImports: [],
    identityConflicts: [],
  };
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function assertUniqueIds(items, field, label) {
  const ids = new Set();
  for (const item of items) {
    const id = item[field];
    if (typeof id !== "string" || !id.trim()) throw new Error(`La instantánea contiene ${label} sin identificador válido.`);
    if (ids.has(id)) throw new Error(`La instantánea contiene ${label} duplicados.`);
    ids.add(id);
  }
}

function assertValidRevision(value, message = "La revisión del catálogo guardado no es válida.") {
  if (!Number.isInteger(value) || value < 0) throw new Error(message);
}

/** Validates the whole persisted state before it can replace the live catalog. */
export function validateCatalogSnapshot(value) {
  if (!isRecord(value) || value.schemaVersion !== CATALOG_SNAPSHOT_SCHEMA_VERSION) {
    throw new Error("La versión del catálogo guardado no es compatible.");
  }
  assertValidRevision(value.revision ?? 0);
  const arrayFields = ["offers", "catalogItems", "priceObservations", "catalogImports", "identityConflicts"];
  for (const field of arrayFields) {
    if (!Array.isArray(value[field]) || value[field].some((item) => !isRecord(item))) {
      throw new Error(`El catálogo guardado contiene una lista dañada: ${field}.`);
    }
  }
  assertUniqueIds(value.catalogItems, "catalogItemId", "artículos canónicos");
  assertUniqueIds(value.priceObservations, "observationId", "observaciones");
  assertUniqueIds(value.catalogImports, "importId", "importaciones");
  const observationsById = new Map(value.priceObservations.map((observation) => [observation.observationId, observation]));
  for (const item of value.catalogItems) {
    const observation = observationsById.get(item.currentObservationId);
    if (!observation) throw new Error("El catálogo guardado referencia una observación que no existe.");
    if (observation.catalogItemId !== item.catalogItemId) {
      throw new Error("El catálogo guardado referencia una observación que no pertenece al artículo.");
    }
  }
  return {
    schemaVersion: CATALOG_SNAPSHOT_SCHEMA_VERSION,
    revision: value.revision ?? 0,
    savedAt: typeof value.savedAt === "string" ? value.savedAt : null,
    offers: value.offers,
    catalogItems: value.catalogItems,
    priceObservations: value.priceObservations,
    catalogImports: value.catalogImports,
    identityConflicts: value.identityConflicts,
  };
}

function validateStoredRecord(record) {
  if (!isRecord(record)) {
    throw new Error("El registro del catálogo guardado está dañado.");
  }
  assertValidRevision(record.revision, "La revisión del catálogo guardado no es válida.");
  if (!isRecord(record.snapshot) || !Number.isInteger(record.snapshot.revision) || record.snapshot.revision < 0) {
    throw new Error("La revisión del catálogo guardado no es válida.");
  }
  const snapshot = validateCatalogSnapshot(record.snapshot);
  if (record.revision !== snapshot.revision) {
    throw new Error("La revisión del catálogo guardado no es coherente.");
  }
  return snapshot;
}

function resolveCurrentRevision(current, expectedRevision, conflictMessage) {
  const currentRevision = current === undefined ? 0 : validateStoredRecord(current).revision;
  if (currentRevision !== expectedRevision) {
    throw new Error(conflictMessage);
  }
  return currentRevision;
}

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Falló el acceso al catálogo local."));
  });
}

function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error || new Error("No se pudo completar la escritura del catálogo."));
    transaction.onerror = () => reject(transaction.error || new Error("Falló la transacción del catálogo."));
  });
}

export function createCatalogPersistence(indexedDB = globalThis.indexedDB) {
  let databasePromise = null;
  function openDatabase() {
    if (!indexedDB) return Promise.reject(new Error("Este navegador no ofrece almacenamiento local IndexedDB."));
    if (!databasePromise) {
      databasePromise = new Promise((resolve, reject) => {
        let settled = false;
        let request;
        try {
          request = indexedDB.open(CATALOG_DATABASE_NAME, CATALOG_DATABASE_VERSION);
        } catch (error) {
          settled = true;
          databasePromise = null;
          reject(error);
          return;
        }
        request.onupgradeneeded = () => {
          if (settled) {
            request.transaction?.abort?.();
            return;
          }
          const database = request.result;
          if (!database.objectStoreNames.contains(STORE_NAME)) database.createObjectStore(STORE_NAME, { keyPath: "key" });
        };
        request.onsuccess = () => {
          const database = request.result;
          if (settled) {
            database?.close?.();
            return;
          }
          settled = true;
          database.onversionchange = () => {
            database.close?.();
            databasePromise = null;
          };
          database.onclose = () => {
            databasePromise = null;
          };
          resolve(database);
        };
        request.onerror = () => {
          if (settled) return;
          settled = true;
          databasePromise = null;
          reject(request.error || new Error("No se pudo abrir el catálogo local."));
        };
        request.onblocked = () => {
          if (settled) return;
          settled = true;
          databasePromise = null;
          reject(new Error("Cierra otras pestañas de MenorPrecio para actualizar el almacenamiento local."));
        };
      });
    }
    return databasePromise;
  }

  return {
    async load() {
      const database = await openDatabase();
      const transaction = database.transaction(STORE_NAME, "readonly");
      const done = transactionDone(transaction);
      const record = await requestResult(transaction.objectStore(STORE_NAME).get(SNAPSHOT_KEY));
      await done;
      if (record === undefined) return emptyCatalogSnapshot();
      return validateStoredRecord(record);
    },
    async save(state, { expectedRevision = 0 } = {}) {
      assertValidRevision(expectedRevision, "La revisión esperada no es válida.");
      const snapshot = validateCatalogSnapshot({
        ...state,
        schemaVersion: CATALOG_SNAPSHOT_SCHEMA_VERSION,
        revision: expectedRevision,
        savedAt: new Date().toISOString(),
      });
      const database = await openDatabase();
      const transaction = database.transaction(STORE_NAME, "readwrite");
      const done = transactionDone(transaction);
      const store = transaction.objectStore(STORE_NAME);
      let nextRevision = expectedRevision;
      let transactionError = null;
      const getRequest = store.get(SNAPSHOT_KEY);
      getRequest.onsuccess = () => {
        let currentRevision;
        try {
          currentRevision = resolveCurrentRevision(
            getRequest.result,
            expectedRevision,
            "Otra pestaña modificó el catálogo. Recarga la página para evitar sobrescribir esos cambios.",
          );
        } catch (error) {
          transactionError = error;
          transaction.abort();
          return;
        }
        nextRevision = currentRevision + 1;
        snapshot.revision = nextRevision;
        try {
          store.put({ key: SNAPSHOT_KEY, revision: nextRevision, snapshot });
        } catch (error) {
          transactionError = error;
          transaction.abort();
        }
      };
      getRequest.onerror = () => {
        transactionError = getRequest.error || new Error("Falló el acceso al catálogo local.");
      };
      try {
        await done;
      } catch (error) {
        throw transactionError || error;
      }
      return { savedAt: snapshot.savedAt, revision: nextRevision };
    },
    async clear({ expectedRevision = 0 } = {}) {
      assertValidRevision(expectedRevision, "La revisión esperada no es válida.");
      const database = await openDatabase();
      const transaction = database.transaction(STORE_NAME, "readwrite");
      const done = transactionDone(transaction);
      const store = transaction.objectStore(STORE_NAME);
      let transactionError = null;
      const getRequest = store.get(SNAPSHOT_KEY);
      getRequest.onsuccess = () => {
        try {
          resolveCurrentRevision(
            getRequest.result,
            expectedRevision,
            "Otra pestaña modificó el catálogo. Recarga la página antes de vaciarlo.",
          );
        } catch (error) {
          transactionError = error;
          transaction.abort();
          return;
        }
        try {
          store.delete(SNAPSHOT_KEY);
        } catch (error) {
          transactionError = error;
          transaction.abort();
        }
      };
      getRequest.onerror = () => {
        transactionError = getRequest.error || new Error("Falló el acceso al catálogo local.");
      };
      try {
        await done;
      } catch (error) {
        throw transactionError || error;
      }
    },
  };
}
