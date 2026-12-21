import test from "node:test";
import assert from "node:assert/strict";
import {
  CATALOG_DATABASE_NAME,
  CATALOG_DATABASE_VERSION,
  CATALOG_SNAPSHOT_SCHEMA_VERSION,
  createCatalogPersistence,
  emptyCatalogSnapshot,
  validateCatalogSnapshot,
} from "../js/catalog/persistence.js";

function validSnapshot() {
  return {
    ...emptyCatalogSnapshot(),
    savedAt: "2026-12-21T12:00:00.000Z",
    offers: [{ productKey: "product:1", catalogItemId: "item:1" }],
    catalogItems: [{ catalogItemId: "item:1", currentObservationId: "observation:1", status: "active" }],
    priceObservations: [{ observationId: "observation:1", catalogItemId: "item:1", productPrice: 12.5, shippingQuotes: [{ amount: null, status: "unknown" }] }],
    catalogImports: [{ importId: "import:1", feedMode: "delta" }],
    identityConflicts: [{ catalogItemKey: "item:1", reason: "test" }],
  };
}

function fakeIndexedDB() {
  const records = new Map();
  let failWrite = false;
  let openBehavior = "ok";
  const database = {
    objectStoreNames: { contains: () => true },
    onversionchange: null,
    onclose: null,
    close() { this.onclose?.(); },
    createObjectStore() {},
    transaction(_store, mode) {
      let aborted = false;
      let finished = false;
      let active = true;
      let inFlight = 0;
      const pending = [];
      const transaction = {
        error: null,
        oncomplete: null,
        onerror: null,
        onabort: null,
        abort() {
          if (finished) return;
          aborted = true;
          finished = true;
          active = false;
          pending.length = 0;
          setTimeout(() => { transaction.onabort?.(); }, 0);
        },
      };
      const maybeFinish = () => {
        if (finished || aborted || inFlight > 0) return;
        finished = true;
        active = false;
        for (const apply of pending) apply();
        pending.length = 0;
        transaction.oncomplete?.();
      };
      const assertActive = () => {
        if (!active || finished || aborted) {
          const error = new Error("TransactionInactiveError: The transaction has finished.");
          error.name = "TransactionInactiveError";
          throw error;
        }
      };
      transaction.objectStore = () => ({
        get(key) {
          assertActive();
          inFlight += 1;
          const request = { result: undefined, error: null, onsuccess: null, onerror: null };
          setTimeout(() => {
            if (aborted) return;
            inFlight -= 1;
            active = true;
            request.result = records.has(key) ? structuredClone(records.get(key)) : undefined;
            request.onsuccess?.();
            // Simulate browser auto-commit: once onsuccess returns, no more requests can be issued after a microtask turn.
            queueMicrotask(() => { active = false; maybeFinish(); });
          }, 0);
          return request;
        },
        put(record) {
          assertActive();
          if (mode !== "readwrite") throw new Error("ReadOnlyError");
          inFlight += 1;
          const cloned = structuredClone(record);
          const request = { result: record.key, error: null, onsuccess: null, onerror: null };
          setTimeout(() => {
            if (aborted) return;
            if (failWrite) {
              failWrite = false;
              inFlight -= 1;
              transaction.error = new Error("quota exceeded");
              transaction.abort();
              return;
            }
            pending.push(() => records.set(cloned.key, cloned));
            inFlight -= 1;
            active = true;
            request.onsuccess?.();
            queueMicrotask(() => { active = false; maybeFinish(); });
          }, 0);
          return request;
        },
        delete(key) {
          assertActive();
          if (mode !== "readwrite") throw new Error("ReadOnlyError");
          inFlight += 1;
          const request = { result: undefined, error: null, onsuccess: null, onerror: null };
          setTimeout(() => {
            if (aborted) return;
            pending.push(() => records.delete(key));
            inFlight -= 1;
            active = true;
            request.onsuccess?.();
            queueMicrotask(() => { active = false; maybeFinish(); });
          }, 0);
          return request;
        },
      });
      return transaction;
    },
  };
  return {
    api: {
      open(name, version) {
        assert.equal(name, CATALOG_DATABASE_NAME);
        assert.equal(version, CATALOG_DATABASE_VERSION);
        const request = { result: database, error: null, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
        setTimeout(() => {
          if (openBehavior === "blocked") {
            openBehavior = "ok";
            request.onblocked?.();
            return;
          }
          if (openBehavior === "error") {
            openBehavior = "ok";
            request.error = new Error("open failed");
            request.onerror?.();
            return;
          }
          request.onupgradeneeded?.();
          request.onsuccess?.();
        }, 0);
        return request;
      },
    },
    failNextWrite() { failWrite = true; },
    blockNextOpen() { openBehavior = "blocked"; },
    failNextOpen() { openBehavior = "error"; },
    records,
  };
}

test("versioned catalog snapshot validation preserves the full history and provenance", () => {
  const snapshot = validSnapshot();
  const result = validateCatalogSnapshot(snapshot);
  assert.equal(result.schemaVersion, CATALOG_SNAPSHOT_SCHEMA_VERSION);
  assert.deepEqual(result.offers, snapshot.offers);
  assert.deepEqual(result.catalogItems, snapshot.catalogItems);
  assert.deepEqual(result.priceObservations, snapshot.priceObservations);
  assert.deepEqual(result.catalogImports, snapshot.catalogImports);
  assert.deepEqual(result.identityConflicts, snapshot.identityConflicts);
});

test("corrupted snapshots, duplicate canonical IDs and dangling observation pointers are rejected", () => {
  assert.throws(() => validateCatalogSnapshot({ ...validSnapshot(), schemaVersion: 999 }), /versión/);
  assert.throws(() => validateCatalogSnapshot({ ...validSnapshot(), revision: -1 }), /revisión/);
  assert.throws(() => validateCatalogSnapshot({ ...validSnapshot(), offers: {} }), /lista dañada/);
  const duplicate = validSnapshot();
  duplicate.catalogItems.push({ catalogItemId: "item:1" });
  assert.throws(() => validateCatalogSnapshot(duplicate), /artículos canónicos duplicados/);
  assert.throws(() => validateCatalogSnapshot({ ...validSnapshot(), catalogItems: [{ catalogItemId: "item:2", currentObservationId: "missing" }] }), /observación que no existe/);
});

test("snapshot validation requires valid unique IDs and observations owned by their item", () => {
  const invalidIds = [
    { field: "catalogItemId", mutate: (snapshot) => { snapshot.catalogItems[0].catalogItemId = ""; } },
    { field: "catalogItemId", mutate: (snapshot) => { delete snapshot.catalogItems[0].catalogItemId; } },
    { field: "observationId", mutate: (snapshot) => { snapshot.priceObservations[0].observationId = "  "; } },
    { field: "importId", mutate: (snapshot) => { snapshot.catalogImports[0].importId = 42; } },
  ];
  for (const { field, mutate } of invalidIds) {
    const snapshot = validSnapshot();
    mutate(snapshot);
    assert.throws(() => validateCatalogSnapshot(snapshot), /sin identificador válido/, field);
  }

  const duplicateObservation = validSnapshot();
  duplicateObservation.priceObservations.push({ ...duplicateObservation.priceObservations[0] });
  assert.throws(() => validateCatalogSnapshot(duplicateObservation), /observaciones duplicad/);
  const duplicateImport = validSnapshot();
  duplicateImport.catalogImports.push({ ...duplicateImport.catalogImports[0] });
  assert.throws(() => validateCatalogSnapshot(duplicateImport), /importaciones duplicad/);

  const twoItems = validSnapshot();
  twoItems.catalogItems.push({ catalogItemId: "item:2", currentObservationId: "observation:2", status: "active" });
  twoItems.priceObservations.push({ observationId: "observation:2", catalogItemId: "item:2", productPrice: 20 });
  assert.equal(validateCatalogSnapshot(twoItems).catalogItems.length, 2);
  twoItems.catalogItems[0].currentObservationId = "observation:2";
  assert.throws(() => validateCatalogSnapshot(twoItems), /no pertenece al artículo/);

  const missingOwner = validSnapshot();
  delete missingOwner.priceObservations[0].catalogItemId;
  assert.throws(() => validateCatalogSnapshot(missingOwner), /no pertenece al artículo/);
  const missingPointer = validSnapshot();
  missingPointer.catalogItems[0].currentObservationId = "";
  assert.throws(() => validateCatalogSnapshot(missingPointer), /observación que no existe/);
});

test("IndexedDB snapshot writes are atomic and load across persistence instances", async () => {
  const fake = fakeIndexedDB();
  const firstTab = createCatalogPersistence(fake.api);
  const snapshot = validSnapshot();
  const saved = await firstTab.save(snapshot, { expectedRevision: 0 });
  assert.equal(saved.revision, 1);
  const restored = await createCatalogPersistence(fake.api).load();
  assert.equal(restored.revision, 1);
  assert.deepEqual(restored.offers, snapshot.offers);
  assert.deepEqual(restored.priceObservations, snapshot.priceObservations);
  assert.deepEqual(restored.catalogImports, snapshot.catalogImports);
  assert.ok(restored.savedAt);

  fake.failNextWrite();
  await assert.rejects(
    firstTab.save({ ...snapshot, offers: [{ productKey: "partial" }] }, { expectedRevision: saved.revision }),
    /quota exceeded/,
  );
  const afterFailure = await createCatalogPersistence(fake.api).load();
  assert.equal(afterFailure.revision, 1);
  assert.deepEqual(afterFailure.offers, snapshot.offers);
});

test("optimistic revision checks prevent stale tabs from overwriting or clearing newer snapshots", async () => {
  const fake = fakeIndexedDB();
  const tabA = createCatalogPersistence(fake.api);
  const tabB = createCatalogPersistence(fake.api);
  const first = await tabA.save(validSnapshot(), { expectedRevision: 0 });
  assert.equal(first.revision, 1);

  const tabBSnapshot = await tabB.load();
  assert.equal(tabBSnapshot.revision, 1);

  const updatedSnapshot = { ...validSnapshot(), offers: [{ productKey: "product:from-tab-a", catalogItemId: "item:1" }] };
  const second = await tabA.save(updatedSnapshot, { expectedRevision: first.revision });
  assert.equal(second.revision, 2);

  await assert.rejects(
    tabB.save({ ...validSnapshot(), offers: [{ productKey: "product:stale-tab-b", catalogItemId: "item:1" }] }, { expectedRevision: tabBSnapshot.revision }),
    /Otra pestaña modificó el catálogo/,
  );
  await assert.rejects(
    tabB.clear({ expectedRevision: tabBSnapshot.revision }),
    /Otra pestaña modificó el catálogo/,
  );

  const persisted = await createCatalogPersistence(fake.api).load();
  assert.equal(persisted.revision, 2);
  assert.deepEqual(persisted.offers, updatedSnapshot.offers);
});

test("load rejects mismatched revision metadata and openDatabase retries after transient errors", async () => {
  const fake = fakeIndexedDB();
  const persistence = createCatalogPersistence(fake.api);

  fake.blockNextOpen();
  await assert.rejects(persistence.load(), /Cierra otras pestañas/);

  fake.failNextOpen();
  await assert.rejects(persistence.load(), /open failed/);

  const saved = await persistence.save(validSnapshot(), { expectedRevision: 0 });
  assert.equal(saved.revision, 1);

  const record = fake.records.get("current");
  record.revision = 99;
  await assert.rejects(persistence.load(), /no es coherente/);
});

test("clear removes the complete persisted snapshot and missing IndexedDB fails clearly", async () => {
  const fake = fakeIndexedDB();
  const persistence = createCatalogPersistence(fake.api);
  assert.deepEqual(await persistence.load(), emptyCatalogSnapshot());
  const saved = await persistence.save(validSnapshot(), { expectedRevision: 0 });
  await persistence.clear({ expectedRevision: saved.revision });
  assert.deepEqual(await persistence.load(), emptyCatalogSnapshot());
  await assert.rejects(persistence.save(validSnapshot(), { expectedRevision: -1 }), /revisión esperada/);
  await assert.rejects(persistence.clear({ expectedRevision: -1 }), /revisión esperada/);
  await assert.rejects(createCatalogPersistence(null).load(), /no ofrece almacenamiento local IndexedDB/);
});

test("incoherent record.revision values block load, save, and clear without modifying stored data", async () => {
  const cases = [
    {
      label: "missing record.revision with positive snapshot.revision",
      record: { key: "current", snapshot: { ...validSnapshot(), revision: 3 } },
      expectedMessage: /revisión.*no es válida/i,
      revisionsToTry: [0, 3],
    },
    {
      label: "mismatched record.revision and snapshot.revision",
      record: { key: "current", revision: 2, snapshot: { ...validSnapshot(), revision: 1 } },
      expectedMessage: /no es coherente/i,
      revisionsToTry: [0, 1, 2],
    },
    {
      label: "non-integer record.revision",
      record: { key: "current", revision: "1", snapshot: { ...validSnapshot(), revision: 1 } },
      expectedMessage: /revisión.*no es válida/i,
      revisionsToTry: [0, 1],
    },
    {
      label: "missing snapshot.revision",
      record: { key: "current", revision: 1, snapshot: { ...validSnapshot(), revision: undefined } },
      expectedMessage: /revisión.*no es válida/i,
      revisionsToTry: [0, 1],
    },
    {
      label: "corrupted snapshot body",
      record: { key: "current", revision: 1, snapshot: null },
      expectedMessage: /revisión.*no es válida/i,
      revisionsToTry: [0, 1],
    },
  ];

  for (const testCase of cases) {
    const fake = fakeIndexedDB();
    const persistence = createCatalogPersistence(fake.api);
    fake.records.set("current", structuredClone(testCase.record));
    const originalRecord = structuredClone(fake.records.get("current"));

    await assert.rejects(persistence.load(), testCase.expectedMessage, `${testCase.label}: load`);
    for (const expectedRevision of testCase.revisionsToTry) {
      await assert.rejects(
        persistence.save(validSnapshot(), { expectedRevision }),
        testCase.expectedMessage,
        `${testCase.label}: save(${expectedRevision})`,
      );
      await assert.rejects(
        persistence.clear({ expectedRevision }),
        testCase.expectedMessage,
        `${testCase.label}: clear(${expectedRevision})`,
      );
      assert.deepEqual(fake.records.get("current"), originalRecord, `${testCase.label}: record unchanged after ${expectedRevision}`);
    }
  }
});

test("late onsuccess after onblocked closes the stale database connection without affecting later opens", async () => {
  let openCount = 0;
  let staleClosedCount = 0;
  let activeClosedCount = 0;
  let triggerLateSuccess;
  let staleOnCloseCalled = false;
  const activeDatabase = {
    objectStoreNames: { contains: () => true },
    onversionchange: null,
    onclose: null,
    close() {
      activeClosedCount += 1;
      this.onclose?.();
    },
    createObjectStore() {},
    transaction() {
      const tx = {
        error: null,
        oncomplete: null,
        onerror: null,
        onabort: null,
      };
      tx.objectStore = () => ({
        get() {
          const request = { result: undefined, onsuccess: null, onerror: null };
          setTimeout(() => {
            request.onsuccess?.();
            queueMicrotask(() => tx.oncomplete?.());
          }, 0);
          return request;
        },
      });
      return tx;
    },
  };
  const staleDatabase = {
    objectStoreNames: { contains: () => true },
    onversionchange: null,
    onclose: null,
    close() {
      staleClosedCount += 1;
      this.onclose?.();
    },
    createObjectStore() {},
  };
  const api = {
    open() {
      openCount += 1;
      const request = { result: undefined, error: null, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
      if (openCount === 1) {
        triggerLateSuccess = () => {
          request.result = staleDatabase;
          request.onsuccess?.();
        };
        setTimeout(() => {
          request.onblocked?.();
        }, 0);
      } else {
        setTimeout(() => {
          request.result = activeDatabase;
          request.onupgradeneeded?.();
          request.onsuccess?.();
        }, 0);
      }
      return request;
    },
  };

  const persistence = createCatalogPersistence(api);
  await assert.rejects(persistence.load(), /Cierra otras pestañas/);
  assert.deepEqual(await persistence.load(), emptyCatalogSnapshot());
  assert.equal(openCount, 2);

  // Late success on the previously blocked request must immediately close staleDatabase
  // and must not attach handlers that disturb the newer active connection.
  triggerLateSuccess();
  assert.equal(staleClosedCount, 1);
  staleDatabase.onclose?.();
  staleOnCloseCalled = true;
  assert.equal(staleOnCloseCalled, true);

  // Verify persistence continues reusing activeDatabase without reopening.
  assert.deepEqual(await persistence.load(), emptyCatalogSnapshot());
  assert.equal(openCount, 2);
  assert.equal(activeClosedCount, 0);
});

test("late onupgradeneeded after onblocked aborts the upgrade transaction without creating stores", async () => {
  let upgradeTxAborted = 0;
  let createObjectStoreCalls = 0;
  let staleClosedCount = 0;
  let triggerLateUpgrade;
  const staleDatabase = {
    objectStoreNames: { contains: () => false },
    onversionchange: null,
    onclose: null,
    close() { staleClosedCount += 1; },
    createObjectStore() { createObjectStoreCalls += 1; },
  };
  const api = {
    open() {
      const request = {
        result: staleDatabase,
        error: null,
        transaction: { abort() { upgradeTxAborted += 1; } },
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
        onblocked: null,
      };
      triggerLateUpgrade = () => {
        request.onupgradeneeded?.();
        request.onsuccess?.();
      };
      setTimeout(() => {
        request.onblocked?.();
      }, 0);
      return request;
    },
  };

  const persistence = createCatalogPersistence(api);
  await assert.rejects(persistence.load(), /Cierra otras pestañas/);

  triggerLateUpgrade();
  assert.equal(upgradeTxAborted, 1);
  assert.equal(createObjectStoreCalls, 0);
  assert.equal(staleClosedCount, 1);
});
