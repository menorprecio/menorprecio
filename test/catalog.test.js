import test from "node:test";
import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { importCatalogCSV, mergeOffers, offerIdentity } from "../js/catalog/importer.js";
import { IMPORT_DTO_SCHEMA_VERSION } from "../js/catalog/schema.js";
import { canonicalCatalogItemKey, canonicalProductKey, canonicalStoreKey, createVerifiedStoreAliasResolver } from "../js/catalog/identity.js";
import { createShippingQuote, HISTORY_SCHEMA_VERSION } from "../js/catalog/history.js";
import { offersWithActiveCatalogSupport } from "../js/catalog/reconciliation.js";
import { formatEuro, groupOffersByProduct, normalizeAvailability, normalizeGTIN, normalizeShipping, offerTotal, parseAmount, productKey, sortOffersByTotal } from "../js/catalog/normalize.js";
import { decodeCSVBuffer, parseCSV } from "../js/catalog/csv.js";
import { createCatalogPersistence } from "../js/catalog/persistence.js";

const fixture = (name) => readFile(new URL(`../fixtures/${name}`, import.meta.url), "utf8");

function memoryIndexedDB({ beforeDelete, failFirstOpen = false } = {}) {
  let openCalls = 0;
  const records = new Map();
  const database = {
    objectStoreNames: { contains: () => true },
    onversionchange: null,
    onclose: null,
    close() { this.onclose?.(); },
    createObjectStore() {},
    transaction() {
      let aborted = false;
      let finished = false;
      let active = true;
      let inFlight = 0;
      const writes = [];
      const tx = {
        error: null,
        oncomplete: null,
        onabort: null,
        onerror: null,
        abort() {
          if (finished) return;
          aborted = true;
          finished = true;
          active = false;
          writes.length = 0;
          setTimeout(() => tx.onabort?.(), 0);
        },
      };
      const maybeFinish = () => {
        if (finished || aborted || inFlight > 0) return;
        finished = true;
        active = false;
        writes.forEach((write) => write());
        writes.length = 0;
        tx.oncomplete?.();
      };
      const assertActive = () => {
        if (!active || finished || aborted) {
          const error = new Error("TransactionInactiveError: The transaction has finished.");
          error.name = "TransactionInactiveError";
          throw error;
        }
      };
      tx.objectStore = () => ({
        get(key) {
          assertActive();
          inFlight += 1;
          const request = {};
          setTimeout(() => {
            if (aborted) return;
            inFlight -= 1;
            active = true;
            request.result = records.has(key) ? structuredClone(records.get(key)) : undefined;
            request.onsuccess?.();
            queueMicrotask(() => { active = false; maybeFinish(); });
          }, 0);
          return request;
        },
        put(record) {
          assertActive();
          inFlight += 1;
          const cloned = structuredClone(record);
          const request = {};
          setTimeout(() => {
            if (aborted) return;
            writes.push(() => records.set(cloned.key, cloned));
            inFlight -= 1;
            active = true;
            request.onsuccess?.();
            queueMicrotask(() => { active = false; maybeFinish(); });
          }, 0);
          return request;
        },
        delete(key) {
          assertActive();
          inFlight += 1;
          const request = {};
          const finishDelete = () => {
            if (aborted) return;
            writes.push(() => records.delete(key));
            inFlight -= 1;
            active = true;
            request.onsuccess?.();
            queueMicrotask(() => { active = false; maybeFinish(); });
          };
          setTimeout(() => {
            if (beforeDelete) {
              Promise.resolve(beforeDelete()).then(finishDelete);
              return;
            }
            finishDelete();
          }, 0);
          return request;
        },
      });
      return tx;
    },
  };
  return {
    records,
    open() {
      openCalls += 1;
      const request = { result: database, error: null };
      setTimeout(() => {
        if (failFirstOpen && openCalls === 1) {
          request.error = new Error("open failed");
          request.onerror?.();
          return;
        }
        request.onupgradeneeded?.();
        request.onsuccess?.();
      }, 0);
      return request;
    },
  };
}

function createElements() {
  const elements = new Map();
  const document = {
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, { textContent: "", innerHTML: "", value: "", listeners: {}, classList: { toggle() {} }, addEventListener(name, callback) { this.listeners[name] = callback; } });
      return elements.get(id);
    },
  };
  return { elements, document };
}

async function waitForPersistenceReady(elements, timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const text = elements.get("persistenceStatus")?.textContent ?? "";
    if (text && text !== "Recuperando el catálogo local…") return text;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error("Timed out waiting for catalog initialization.");
}

test("versioned import DTO keeps the legacy contract for all four importer sources", async () => {
  const inputs = [
    [await fixture("ficticio-generico.csv"), "generic", "generic"],
    [await fixture("ficticio-awin.csv"), "auto", "awin"],
    [await fixture("ficticio-tradedoubler.csv"), "auto", "tradedoubler"],
    [`offer_id,name,price,currencyId,url,store\na1,Producto ficticio,10,EUR,https://shop.example.test/p,Tienda ficticia\n`, "admitad", "admitad"],
  ];

  for (const [csv, source, expectedSource] of inputs) {
    const result = importCatalogCSV(csv, { source, defaultCurrency: "EUR" });
    assert.equal(result.source, expectedSource);
    assert.equal(result.schemaVersion, IMPORT_DTO_SCHEMA_VERSION);
    assert.ok(result.offers.length > 0);
    assert.equal(result.priceObservations.length, result.offers.length);
    assert.equal(result.catalogItems.length, result.offers.length);
    for (const offer of result.offers) {
      assert.equal(offer.schemaVersion, IMPORT_DTO_SCHEMA_VERSION);
      assert.equal(typeof offer.source, "string");
      assert.equal(typeof offer.title, "string");
      assert.equal(typeof offer.store, "string");
      assert.equal(typeof offer.price, "number");
      assert.equal(offer.currency, "EUR");
      assert.ok(Object.hasOwn(offer, "shipping"));
      assert.ok(Object.hasOwn(offer, "shippingStatus"));
      assert.ok(Object.hasOwn(offer, "productKey"));
    }
  }

  const empty = importCatalogCSV("");
  assert.equal(empty.schemaVersion, IMPORT_DTO_SCHEMA_VERSION);
  assert.deepEqual(empty.offers, []);
});

test("canonical store and product keys are deterministic and use exact normalized identities", () => {
  assert.equal(canonicalStoreKey("  TIENDA Ágil, S.L. "), canonicalStoreKey("Tienda agil s l"));
  assert.notEqual(canonicalStoreKey("Tienda Norte"), canonicalStoreKey("Tienda Sur"));
  assert.equal(canonicalStoreKey(""), "");
  assert.equal(
    canonicalProductKey({ gtin: "4006381333931", model: "Aurora 8", capacity: "128 GB" }),
    canonicalProductKey({ gtin: "4006381333931", model: "Aurora 8", capacity: "128GB" }),
  );
  assert.notEqual(
    canonicalProductKey({ gtin: "4006381333931", model: "Aurora 8", capacity: "128 GB" }),
    canonicalProductKey({ gtin: "4006381333931", model: "Aurora 8", capacity: "256 GB" }),
  );
});

test("external catalog item identity is namespaced by network, store, program, catalog and source ID", () => {
  const base = { source: "awin", storeKey: canonicalStoreKey("Tienda ficticia"), sourceProgramId: "program:1", sourceCatalogId: "catalog:2", sourceProductId: "item:3" };
  const key = canonicalCatalogItemKey(base);
  assert.equal(key, canonicalCatalogItemKey({ ...base }));
  assert.notEqual(key, canonicalCatalogItemKey({ ...base, source: "admitad" }));
  assert.notEqual(key, canonicalCatalogItemKey({ ...base, sourceProgramId: "program:2" }));
  assert.notEqual(key, canonicalCatalogItemKey({ ...base, sourceCatalogId: "catalog:3" }));
  assert.notEqual(key, canonicalCatalogItemKey({ ...base, sourceProductId: "item:4" }));
  assert.notEqual(
    canonicalCatalogItemKey({ ...base, sourceProgramId: "a|b", sourceCatalogId: "c" }),
    canonicalCatalogItemKey({ ...base, sourceProgramId: "a", sourceCatalogId: "b|c" }),
  );
  assert.equal(canonicalCatalogItemKey({ ...base, sourceProductId: " " }), "");
  assert.equal(canonicalCatalogItemKey({ ...base, sourceProgramId: "" }), "");
  assert.equal(canonicalCatalogItemKey({ ...base, sourceCatalogId: "" }), "");
});

test("import contexts scope external IDs without changing cross-network product identity", () => {
  const header = "id,title,model,capacity,price,currency,store,gtin\n";
  const row = "item-1,Aurora 8,Aurora 8,128 GB,10,EUR,Tienda ficticia,4006381333931\n";
  const awin = importCatalogCSV(header + row, { source: "generic", sourceProgramId: "p1", sourceCatalogId: "c1" }).offers[0];
  const admitad = importCatalogCSV(header + row, { source: "admitad", sourceProgramId: "p2", sourceCatalogId: "c2" }).offers[0];
  assert.equal(awin.storeKey, admitad.storeKey);
  assert.equal(awin.productKey, admitad.productKey);
  assert.notEqual(awin.catalogItemKey, admitad.catalogItemKey);
  assert.notEqual(offerIdentity(awin), offerIdentity(admitad));
  assert.equal(awin.sourceProgramId, "p1");
  assert.equal(awin.sourceCatalogId, "c1");

  const updated = importCatalogCSV(header + row, { source: "generic", sourceProgramId: "p1", sourceCatalogId: "c1", existing: [awin] });
  assert.equal(updated.duplicates, 1);
});

test("unknown catalog scope does not create a persistent external identity or deduplicate by source ID", () => {
  const csv = (title, url) => `id,title,price,currency,store,url\nitem-42,${title},10,EUR,Tienda ficticia,${url}\n`;
  const first = importCatalogCSV(csv("Producto uno", "https://shop.example.test/one"), { source: "generic" });
  const second = importCatalogCSV(csv("Producto dos", "https://shop.example.test/two"), { source: "generic", existing: first.offers });
  assert.equal(first.offers[0].catalogItemKey, "");
  assert.equal(first.offers[0].catalogItemIdentityStatus, "provisional");
  assert.equal(second.offers[0].catalogItemKey, "");
  assert.equal(second.duplicates, 0);
  assert.equal(second.offers.length, 1);
});

test("verified store aliases unify only explicitly configured names", () => {
  const resolve = createVerifiedStoreAliasResolver([{ alias: "Amazon.es", canonicalName: "Amazon" }]);
  assert.equal(resolve("Amazon.es"), resolve("Amazon"));
  assert.notEqual(canonicalStoreKey("Amazon.es"), canonicalStoreKey("Amazon"));
  assert.throws(() => createVerifiedStoreAliasResolver([
    { alias: "Amazon.es", canonicalName: "Amazon" },
    { alias: "Amazon.es", canonicalName: "Otra tienda" },
  ]), /más de una identidad/);

  const csv = "title,price,currency,store\nProducto ficticio,10,EUR,Amazon.es\n";
  const imported = importCatalogCSV(csv, { verifiedStoreAliases: [{ alias: "Amazon.es", canonicalName: "Amazon" }] });
  assert.equal(imported.offers[0].storeKey, canonicalStoreKey("Amazon"));
});

test("incompatible product under the same scoped external ID is recorded and does not replace the previous offer", () => {
  const header = "offer_id,title,model,capacity,color,price,currency,store,gtin\n";
  const options = { source: "admitad", sourceProgramId: "program-1", sourceCatalogId: "catalog-1" };
  const previous = importCatalogCSV(header + "item-42,Aurora 128,Aurora 8,128 GB,Negro,10,EUR,Tienda ficticia,4006381333931\n", options);
  const incoming = importCatalogCSV(header + "item-42,Aurora 256,Aurora 8,256 GB,Negro,9,EUR,Tienda ficticia,4006381333931\n", { ...options, existing: previous.offers });
  assert.equal(incoming.offers.length, 0);
  assert.equal(incoming.identityConflicts.length, 1);
  assert.ok(incoming.identityConflicts[0].fields.includes("capacity"));
  assert.equal(incoming.rejected[0], "fila 2: conflicto de identidad con un registro anterior; se conservó la identidad anterior");
  assert.equal(incoming.rejected[0].includes("item-42"), false);
  const merged = mergeOffers(previous.offers, incoming.offers);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].capacity, "128 GB");
});

test("imports append immutable price observations and point CatalogItem at the current observation", () => {
  const result = importCatalogCSV("id,title,price,currency,shipping,store,url\nitem-1,Producto ficticio,19.90,EUR,3,Comercio ficticio,https://shop.example.test/p\n", {
    source: "generic",
    observedAt: "2026-03-01T10:00:00Z",
    observationIdFactory: () => "observation-1",
  });
  assert.equal(result.priceObservations.length, 1);
  assert.equal(result.newObservations.length, 1);
  assert.equal(result.priceObservations[0].schemaVersion, HISTORY_SCHEMA_VERSION);
  assert.equal(result.priceObservations[0].catalogItemId, result.catalogItems[0].catalogItemId);
  assert.equal(result.catalogItems[0].currentObservationId, "observation-1");
  assert.equal(result.offers[0].currentObservationId, "observation-1");
  assert.equal(result.offers[0].price, 19.9);
  assert.equal(Object.isFrozen(result.priceObservations[0]), true);
  assert.equal(Object.isFrozen(result.priceObservations[0].shippingQuotes), true);
  assert.equal(Object.isFrozen(result.priceObservations[0].shippingQuotes[0]), true);
  assert.throws(() => { result.priceObservations[0].productPrice = 99; }, TypeError);
});

test("older source updates remain in history but cannot move the current CatalogItem pointer backwards", () => {
  const csv = (price, updatedAt) => `id,title,price,currency,shipping,store,url,updated_at\nitem-1,Producto ficticio,${price},EUR,2,Comercio ficticio,https://shop.example.test/p,${updatedAt}\n`;
  const options = { source: "generic", sourceProgramId: "program-1", sourceCatalogId: "catalog-1" };
  const newer = importCatalogCSV(csv("20", "2026-04-02T10:00:00Z"), {
    ...options,
    observedAt: "2026-04-03T10:00:00Z",
    observationIdFactory: () => "observation-newer",
  });
  const stale = importCatalogCSV(csv("15", "2026-04-01T10:00:00Z"), {
    ...options,
    existing: newer.offers,
    existingCatalogItems: newer.catalogItems,
    existingPriceObservations: newer.priceObservations,
    observedAt: "2026-04-04T10:00:00Z",
    observationIdFactory: () => "observation-stale",
  });
  assert.equal(stale.priceObservations.length, 2);
  assert.equal(stale.newObservations.length, 1);
  assert.equal(stale.catalogItems[0].currentObservationId, "observation-newer");
  assert.equal(stale.offers[0].currentObservationId, "observation-newer");
  assert.equal(stale.offers[0].price, 20);

  const fresher = importCatalogCSV(csv("21", "2026-04-05T10:00:00Z"), {
    ...options,
    existing: stale.offers,
    existingCatalogItems: stale.catalogItems,
    existingPriceObservations: stale.priceObservations,
    observedAt: "2026-04-06T10:00:00Z",
    observationIdFactory: () => "observation-fresher",
  });
  assert.equal(fresher.catalogItems[0].currentObservationId, "observation-fresher");
  assert.equal(fresher.offers[0].price, 21);
});

test("existing current offers retain stale protection when callers omit the separate history arrays", () => {
  const csv = (price, date) => `id,title,price,currency,shipping,store,url,updated_at\nitem-1,Producto ficticio,${price},EUR,2,Comercio ficticio,https://shop.example.test/p,${date}\n`;
  const options = { source: "generic", sourceProgramId: "program-1", sourceCatalogId: "catalog-1" };
  const current = importCatalogCSV(csv("20", "2026-04-02T10:00:00Z"), {
    ...options,
    observedAt: "2026-04-03T10:00:00Z",
    observationIdFactory: () => "current-observation",
  });
  const stale = importCatalogCSV(csv("15", "2026-04-01T10:00:00Z"), {
    ...options,
    existing: current.offers,
    observedAt: "2026-04-04T10:00:00Z",
    observationIdFactory: () => "stale-observation",
  });
  assert.equal(stale.catalogItems[0].currentObservationId, "current-observation");
  assert.equal(stale.offers[0].price, 20);
});

test("import time is used only when both source dates are absent; unknown incoming dates cannot replace a known current date", () => {
  const csv = (updatedAt = "") => `id,title,price,currency,shipping,store,url${updatedAt ? ",updated_at" : ""}\nitem-1,Producto ficticio,20,EUR,2,Comercio ficticio,https://shop.example.test/p${updatedAt ? `,${updatedAt}` : ""}\n`;
  const options = { source: "generic", sourceProgramId: "program-1", sourceCatalogId: "catalog-1" };
  const first = importCatalogCSV(csv(), { ...options, observedAt: "2026-03-01T10:00:00Z", observationIdFactory: () => "ingested-1" });
  const next = importCatalogCSV(csv(), {
    ...options,
    existing: first.offers,
    existingCatalogItems: first.catalogItems,
    existingPriceObservations: first.priceObservations,
    observedAt: "2026-03-02T10:00:00Z",
    observationIdFactory: () => "ingested-2",
  });
  assert.equal(next.catalogItems[0].currentObservationId, "ingested-2");

  const knownDate = importCatalogCSV(csv("2026-03-10T10:00:00Z"), {
    ...options,
    existing: next.offers,
    existingCatalogItems: next.catalogItems,
    existingPriceObservations: next.priceObservations,
    observedAt: "2026-03-11T10:00:00Z",
    observationIdFactory: () => "known-source-date",
  });
  const missingDate = importCatalogCSV(csv(), {
    ...options,
    existing: knownDate.offers,
    existingCatalogItems: knownDate.catalogItems,
    existingPriceObservations: knownDate.priceObservations,
    observedAt: "2026-03-12T10:00:00Z",
    observationIdFactory: () => "missing-source-date",
  });
  assert.equal(missingDate.priceObservations.length, 4);
  assert.equal(missingDate.catalogItems[0].currentObservationId, "known-source-date");
});

test("shipping observations preserve destination, delivery method and purchase minimum without claiming a total", () => {
  const csv = "title,price,currency,shipping,shipping_destination,shipping_method,shipping_minimum_purchase,store\n" +
    "Producto condicionado,100,EUR,5,España,Entrega a domicilio,50,Comercio ficticio\n";
  const result = importCatalogCSV(csv, { observedAt: "2026-03-01T10:00:00Z", observationIdFactory: () => "conditional-observation" });
  const quote = result.priceObservations[0].shippingQuotes[0];
  assert.equal(quote.amount, 5);
  assert.equal(quote.status, "paid");
  assert.equal(quote.destination, "España");
  assert.equal(quote.deliveryMethod, "Entrega a domicilio");
  assert.equal(quote.minimumPurchaseAmount, 50);
  assert.equal(quote.isConditional, true);
  assert.equal(result.offers[0].shipping, null);
  assert.equal(offerTotal(result.offers[0]), null);

  const unknown = createShippingQuote({ shippingQuoteId: "unknown-quote", amount: null, destination: "España" });
  assert.equal(unknown.amount, null);
  assert.equal(unknown.status, "unknown");
  assert.equal(unknown.isConditional, true);
  const explicitlyFree = createShippingQuote({ shippingQuoteId: "free-quote", amount: 0 });
  assert.equal(explicitlyFree.amount, 0);
  assert.equal(explicitlyFree.status, "free");
  assert.equal(createShippingQuote({ shippingQuoteId: "blank-quote", amount: " " }).status, "unknown");
});

test("legacy flat shipping remains compatible while unknown shipping stays unknown in observations", () => {
  const result = importCatalogCSV("title,price,currency,shipping,store\nProducto ficticio,10,EUR,,Comercio ficticio\n", {
    observedAt: "2026-03-01T10:00:00Z",
    observationIdFactory: () => "unknown-shipping-observation",
  });
  assert.equal(result.offers[0].shipping, null);
  assert.equal(result.priceObservations[0].shippingQuotes[0].amount, null);
  assert.equal(result.priceObservations[0].shippingQuotes[0].status, "unknown");
  assert.equal(offerTotal(result.offers[0]), null);
});

test("a valid full snapshot retires only absent items in its own catalog and preserves observations", () => {
  const csv = (...ids) => "id,title,price,currency,shipping,store,url\n" + ids.map((id) => `${id},Producto ${id},10,EUR,2,Tienda ficticia,https://shop.example.test/${id}\n`).join("");
  const base = { source: "generic", sourceProgramId: "program-1", sourceCatalogId: "catalog-1", feedMode: "full_snapshot" };
  const first = importCatalogCSV(csv("item-1", "item-2"), { ...base, snapshotIntegrity: { expectedRowCount: 2 }, catalogImportId: "full-1", importStartedAt: "2026-03-01T10:00:00Z", importCompletedAt: "2026-03-01T10:01:00Z", observedAt: "2026-03-01T10:00:30Z", observationIdFactory: (() => { let id = 0; return () => `full-observation-${++id}`; })() });
  const second = importCatalogCSV(csv("item-1"), {
    ...base,
    snapshotIntegrity: { expectedRowCount: 1 },
    existing: first.offers,
    existingCatalogItems: first.catalogItems,
    existingPriceObservations: first.priceObservations,
    existingCatalogImports: first.catalogImports,
    catalogImportId: "full-2",
    importStartedAt: "2026-03-02T10:00:00Z",
    importCompletedAt: "2026-03-02T10:01:00Z",
    observedAt: "2026-03-02T10:00:30Z",
    observationIdFactory: () => "full-observation-3",
  });
  const retired = second.catalogItems.find((item) => item.sourceProductId === "item-2");
  assert.equal(second.reconciliation.status, "applied");
  assert.equal(second.reconciliation.retiredCatalogItemIds.length, 1);
  assert.equal(retired.status, "inactive");
  assert.equal(retired.retiredByImportId, "full-2");
  assert.equal(second.priceObservations.length, 3);
  assert.equal(second.catalogImports.length, 2);
  assert.equal(second.catalogImports[1].rowsProcessed, 1);
  assert.deepEqual(offersWithActiveCatalogSupport(mergeOffers(first.offers, second.offers), second.catalogItems).map((offer) => offer.sourceProductId), ["item-1"]);
});

test("empty, invalid and unexpectedly reduced full snapshots never retire catalog items", () => {
  const csv = (...ids) => "id,title,price,currency,shipping,store,url\n" + ids.map((id) => `${id},Producto ${id},10,EUR,2,Tienda ficticia,https://shop.example.test/${id}\n`).join("");
  const base = { source: "generic", sourceProgramId: "program-1", sourceCatalogId: "catalog-guard", feedMode: "full_snapshot" };
  const initial = importCatalogCSV(csv("item-1", "item-2", "item-3", "item-4"), {
    ...base,
    snapshotIntegrity: { expectedRowCount: 4 },
    catalogImportId: "guard-1",
    observationIdFactory: (() => { let id = 0; return () => `guard-observation-${++id}`; })(),
  });
  const unverified = importCatalogCSV(csv("item-1"), {
    ...base,
    existing: initial.offers,
    existingCatalogItems: initial.catalogItems,
    existingPriceObservations: initial.priceObservations,
    catalogImportId: "guard-unverified",
    observationIdFactory: () => "guard-unverified-observation",
  });
  assert.equal(unverified.reconciliation.status, "blocked");
  assert.ok(unverified.reconciliation.reasons.some((reason) => /confirmar la integridad/.test(reason)));
  assert.equal(unverified.reconciliation.retiredCatalogItemIds.length, 0);
  assert.equal(unverified.offers.length, 0);
  assert.equal(unverified.newObservations.length, 0);
  assert.equal(unverified.priceObservations.length, initial.priceObservations.length);
  const empty = importCatalogCSV("", {
    ...base,
    snapshotIntegrity: { complete: true },
    existing: initial.offers,
    existingCatalogItems: initial.catalogItems,
    existingPriceObservations: initial.priceObservations,
    existingCatalogImports: initial.catalogImports,
    catalogImportId: "guard-empty",
  });
  assert.equal(empty.reconciliation.status, "blocked");
  assert.equal(empty.reconciliation.retiredCatalogItemIds.length, 0);
  assert.equal(empty.catalogItems.filter((item) => item.status === "active").length, 4);

  const missingScope = importCatalogCSV(csv("item-1"), {
    source: "generic",
    feedMode: "full_snapshot",
    snapshotIntegrity: { expectedRowCount: 1 },
    catalogImportId: "guard-missing-scope",
  });
  assert.equal(missingScope.reconciliation.status, "blocked");
  assert.ok(missingScope.reconciliation.reasons.some((reason) => /ámbito completo/.test(reason)));

  const lowVolume = importCatalogCSV(csv("item-1"), {
    ...base,
    snapshotIntegrity: { complete: true },
    existing: initial.offers,
    existingCatalogItems: initial.catalogItems,
    existingPriceObservations: initial.priceObservations,
    existingCatalogImports: initial.catalogImports,
    catalogImportId: "guard-low-volume",
    observationIdFactory: () => "guard-stale-observation",
  });
  assert.equal(lowVolume.reconciliation.status, "blocked");
  assert.ok(lowVolume.reconciliation.reasons.some((reason) => /volumen cayó/.test(reason)));
  assert.equal(lowVolume.reconciliation.retiredCatalogItemIds.length, 0);
  assert.equal(lowVolume.catalogItems.filter((item) => item.status === "active").length, 4);

  const partiallyRejected = importCatalogCSV(csv("item-1") + "item-5,Producto item-5,10,USD,2,Tienda ficticia,https://shop.example.test/item-5\n", {
    ...base,
    snapshotIntegrity: { complete: true },
    existing: initial.offers,
    existingCatalogItems: initial.catalogItems,
    existingPriceObservations: initial.priceObservations,
    catalogImportId: "guard-rejected-row",
    observationIdFactory: () => "guard-rejected-observation",
  });
  assert.equal(partiallyRejected.reconciliation.status, "blocked");
  assert.ok(partiallyRejected.reconciliation.reasons.some((reason) => /filas rechazadas/.test(reason)));
  assert.equal(partiallyRejected.reconciliation.retiredCatalogItemIds.length, 0);
  assert.equal(partiallyRejected.offers.length, 0);
  assert.equal(partiallyRejected.newObservations.length, 0);
  assert.equal(partiallyRejected.priceObservations.length, initial.priceObservations.length);
  assert.equal(partiallyRejected.catalogItems.find((item) => item.sourceProductId === "item-1").lastSeenImportId, initial.catalogItems.find((item) => item.sourceProductId === "item-1").lastSeenImportId);

  const wrongCount = importCatalogCSV(csv("item-1"), {
    ...base,
    existing: initial.offers,
    existingCatalogItems: initial.catalogItems,
    existingPriceObservations: initial.priceObservations,
    catalogImportId: "guard-wrong-count",
    snapshotIntegrity: { expectedRowCount: 2 },
    observationIdFactory: () => "guard-count-observation",
  });
  assert.ok(wrongCount.reconciliation.reasons.some((reason) => /recuento esperado/.test(reason)));

  assert.throws(() => importCatalogCSV("id,title,price,currency,store\nitem-1,Producto,10,EUR,Tienda,extra\n", { ...base, existingCatalogItems: initial.catalogItems }), /más columnas/);
  assert.equal(initial.catalogItems.filter((item) => item.status === "active").length, 4);
});

test("delta feeds never retire absent items unless they include an explicit scoped deletion", () => {
  const csv = (...ids) => "id,title,price,currency,shipping,store,url\n" + ids.map((id) => `${id},Producto ${id},10,EUR,2,Tienda ficticia,https://shop.example.test/${id}\n`).join("");
  const base = { source: "generic", sourceProgramId: "program-1", sourceCatalogId: "delta-catalog" };
  const initial = importCatalogCSV(csv("item-1", "item-2"), { ...base, catalogImportId: "delta-1" });
  const update = importCatalogCSV(csv("item-1"), {
    ...base,
    existing: initial.offers,
    existingCatalogItems: initial.catalogItems,
    existingPriceObservations: initial.priceObservations,
    existingCatalogImports: initial.catalogImports,
    catalogImportId: "delta-2",
  });
  assert.equal(update.reconciliation.status, "not_applicable");
  assert.equal(update.catalogItems.find((item) => item.sourceProductId === "item-2").status, "active");

  const unscopedDelete = importCatalogCSV("", {
    source: "generic",
    existing: update.offers,
    existingCatalogItems: update.catalogItems,
    existingPriceObservations: update.priceObservations,
    feedMode: "delta",
    catalogImportId: "delta-unscoped",
    deletions: [{ sourceProductId: "item-2" }],
  });
  assert.equal(unscopedDelete.reconciliation.status, "blocked");
  assert.equal(unscopedDelete.catalogItems.find((item) => item.sourceProductId === "item-2").status, "active");

  const removed = importCatalogCSV("", {
    ...base,
    existing: update.offers,
    existingCatalogItems: update.catalogItems,
    existingPriceObservations: update.priceObservations,
    existingCatalogImports: update.catalogImports,
    catalogImportId: "delta-3",
    deletions: [{ sourceProductId: "item-2" }],
  });
  const item2 = removed.catalogItems.find((item) => item.sourceProductId === "item-2");
  assert.equal(removed.reconciliation.status, "applied");
  assert.equal(item2.status, "inactive");
  assert.equal(item2.retirementReason, "explicit_delta_delete");
  assert.deepEqual(removed.catalogImports.at(-1).deletedItemIds, ["item-2"]);
  assert.equal(removed.priceObservations.length, 3);
});

test("a full snapshot cannot retire the same product's active support from another catalog", () => {
  const csv = (...ids) => "id,title,model,capacity,price,currency,shipping,store,url,gtin\n" + ids.map((id) => `${id},Aurora 8,Aurora 8,128 GB,10,EUR,2,Tienda ficticia,https://shop.example.test/${id},4006381333931\n`).join("");
  const catalogA = importCatalogCSV(csv("a-1", "a-2"), { source: "generic", sourceProgramId: "program-1", sourceCatalogId: "catalog-A", feedMode: "full_snapshot", snapshotIntegrity: { expectedRowCount: 2 }, catalogImportId: "support-a1" });
  const catalogB = importCatalogCSV(csv("a-2"), {
    source: "generic", sourceProgramId: "program-1", sourceCatalogId: "catalog-B", feedMode: "full_snapshot", snapshotIntegrity: { expectedRowCount: 1 }, catalogImportId: "support-b1",
    existing: catalogA.offers, existingCatalogItems: catalogA.catalogItems, existingPriceObservations: catalogA.priceObservations, existingCatalogImports: catalogA.catalogImports,
  });
  const refreshA = importCatalogCSV(csv("a-1"), {
    source: "generic", sourceProgramId: "program-1", sourceCatalogId: "catalog-A", feedMode: "full_snapshot", snapshotIntegrity: { expectedRowCount: 1 }, catalogImportId: "support-a2",
    existing: mergeOffers(catalogA.offers, catalogB.offers), existingCatalogItems: catalogB.catalogItems, existingPriceObservations: catalogB.priceObservations, existingCatalogImports: catalogB.catalogImports,
  });
  const itemB = refreshA.catalogItems.find((item) => item.sourceCatalogId === "catalog-B" && item.sourceProductId === "a-2");
  assert.equal(itemB.status, "active");
  const active = offersWithActiveCatalogSupport(mergeOffers(mergeOffers(catalogA.offers, catalogB.offers), refreshA.offers), refreshA.catalogItems);
  assert.equal(active.filter((offer) => offer.sourceProductId === "a-2").length, 1);
  assert.deepEqual(new Set(active.map((offer) => offer.sourceCatalogId)), new Set(["catalog-A", "catalog-B"]));
  assert.equal(groupOffersByProduct(active).groups.length, 1);
});

test("CSV parser detects delimiters, BOM, quoted delimiters and escaped quotes", () => {
  const parsed = parseCSV('\uFEFFname;description;price\r\n"Aurora; 8";"Pantalla ""demo""";1.234,56\r\n');
  assert.equal(parsed.delimiter, ";");
  assert.equal(parsed.rows[0].name, "Aurora; 8");
  assert.equal(parsed.rows[0].description, 'Pantalla "demo"');
  assert.equal(parseCSV("name|store|price\nDemo|Shop|1\n").delimiter, "|");
  assert.equal(parseCSV("name\tstore\tprice\nDemo\tShop\t1\n").delimiter, "\t");
  const admitad = parseCSV('offer_id--name--price--store\n"offer--1"--"Demo--producto"--1,25--Shop\n');
  assert.equal(admitad.delimiter, "--");
  assert.equal(admitad.rows[0].offer_id, "offer--1");
  assert.equal(admitad.rows[0].name, "Demo--producto");
});

test("CSV parser rejects broken quoting and mismatched row width", () => {
  assert.throws(() => parseCSV('name,price\n"demo,1\n'), /sin cerrar/);
  assert.throws(() => parseCSV("name,price\na,1,extra\n"), /más columnas/);
  assert.throws(() => parseCSV('name,price\nDemo "quote",1\n'), /comillas dentro/);
  assert.throws(() => parseCSV("product_id,product-id\np1,p2\n"), /encabezados repetidos/);
  assert.equal(parseCSV("name,price,\nDemo,1,\n").rows[0].price, "1");
  assert.throws(() => parseCSV("name,price,\nDemo,1,extra\n"), /columna sin encabezado/);
  assert.throws(() => parseCSV("name,price,\nDemo,1,,extra\n"), /más columnas/);
});

test("CSV byte decoding accepts UTF-8 and rejects invalid encoding", () => {
  assert.equal(decodeCSVBuffer(new TextEncoder().encode("marca;modelo\nFicticia;Uno\n")), "marca;modelo\nFicticia;Uno\n");
  assert.throws(() => decodeCSVBuffer(new Uint8Array([0xc3, 0x28])), /encoded data|encoding/i);
});

test("Awin CSV adapter normalizes its headers and keeps unknown shipping unknown", async () => {
  const result = importCatalogCSV(await fixture("ficticio-awin.csv"));
  assert.equal(result.source, "awin");
  assert.equal(result.offers.length, 3);
  assert.equal(result.offers[0].shipping, 0);
  assert.equal(result.offers[2].shipping, null);
  assert.equal(result.offers[2].shippingStatus, "unknown");
  assert.equal(result.offers[2].availability, "in_stock");
  assert.equal(result.offers[0].gtin, "4006381333931");
});

test("TradeDoubler CSV adapter recognizes semicolon and explicit free shipping", async () => {
  const result = importCatalogCSV(await fixture("ficticio-tradedoubler.csv"));
  assert.equal(result.source, "tradedoubler");
  assert.equal(result.delimiter, ";");
  assert.equal(result.offers.length, 2);
  assert.equal(result.offers[1].shipping, 0);
  assert.equal(result.offers[1].shippingStatus, "free");
});

test("Admitad source maps documented aliases and preserves EUR and unknown shipping rules", () => {
  const csv = "offer_id,name,vendor,picture,photo,available,price,currencyId,url,store,shipping\n" +
    "a1,Producto ficticio,Marca ficticia,https://images.example.test/p1.jpg,,true,10.50,EUR,https://shop.example.test/p1,Tienda ficticia,\n" +
    "a2,Otro producto ficticio,Otra marca,,https://images.example.test/p2.jpg,false,12.00,EUR,https://shop.example.test/p2,Tienda ficticia,\n";
  const result = importCatalogCSV(csv);
  assert.equal(result.source, "admitad");
  assert.equal(result.offers.length, 2);
  assert.equal(result.offers[0].sourceProductId, "a1");
  assert.equal(result.offers[0].brand, "Marca ficticia");
  assert.equal(result.offers[0].image, "https://images.example.test/p1.jpg");
  assert.equal(result.offers[1].image, "https://images.example.test/p2.jpg");
  assert.equal(result.offers[0].availability, "in_stock");
  assert.equal(result.offers[1].availability, "out_of_stock");
  assert.equal(result.offers[0].currency, "EUR");
  assert.equal(result.offers[0].shipping, null);
  assert.equal(offerTotal(result.offers[0]), null);
});

test("Admitad rejects non-EUR offers and rows without a store", () => {
  const csv = "offer_id,name,price,currencyId,url,store\n" +
    "a1,Producto dólar ficticio,10,USD,https://shop.example.test/p1,Tienda ficticia\n" +
    "a2,Producto sin tienda ficticio,10,EUR,https://shop.example.test/p2,\n";
  const result = importCatalogCSV(csv);
  assert.equal(result.source, "admitad");
  assert.equal(result.offers.length, 0);
  assert.equal(result.rejected.length, 2);
  assert.ok(result.rejected.some((message) => /USD no está admitida/.test(message)));
  assert.ok(result.rejected.some((message) => /falta la tienda/.test(message)));
});

test("Admitad adapter can be selected explicitly", () => {
  const result = importCatalogCSV("id,name,price,currencyId,url,store\na1,Producto ficticio,10,EUR,https://shop.example.test/p,Tienda ficticia\n", { source: "admitad" });
  assert.equal(result.source, "admitad");
  assert.equal(result.offers.length, 1);
});

test("generic CSV supports the canonical aliases and rejects invalid prices", async () => {
  const result = importCatalogCSV(await fixture("ficticio-generico.csv"));
  assert.equal(result.source, "generic");
  assert.equal(result.offers.length, 2);
  const bad = importCatalogCSV("title,store,price,shipping\nTest,Shop,abc,0\n", { defaultCurrency: "EUR" });
  assert.equal(bad.offers.length, 0);
  assert.match(bad.rejected[0], /precio no es un importe válido/);
});

test("optional store fallback preserves CSV stores, fills missing stores, and keeps missing-store rejection", () => {
  const withFallback = importCatalogCSV("title,store,price,currency\nProducto uno,Nombre del CSV,10,EUR\nProducto dos,,12,EUR\n", { storeFallback: "  Banggood  " });
  assert.equal(withFallback.offers.length, 2);
  assert.equal(withFallback.offers[0].store, "Nombre del CSV");
  assert.equal(withFallback.offers[1].store, "Banggood");

  const withoutFallback = importCatalogCSV("title,store,price,currency\nProducto sin tienda,,10,EUR\n");
  assert.equal(withoutFallback.offers.length, 0);
  assert.match(withoutFallback.rejected[0], /falta la tienda/);
});

test("URL, image and update timestamps normalize without making a network request", () => {
  const result = importCatalogCSV("title,brand,model,store,price,shipping,image,url,updated_at\nProducto ficticio,Marca ficticia,Modelo ficticio,Comercio ficticio,10,0,https://images.example.test/p.jpg,https://shop.example.test/p,2026-04-02T10:30:00Z\n", { defaultCurrency: "EUR" });
  assert.equal(result.offers[0].image, "https://images.example.test/p.jpg");
  assert.equal(result.offers[0].url, "https://shop.example.test/p");
  assert.equal(result.offers[0].updatedAt, "2026-04-02T10:30:00.000Z");
  assert.equal(importCatalogCSV("title,store,price,url\nProducto,Comercio,10,javascript:alert(1)\n", { defaultCurrency: "EUR" }).offers[0].url, "");
});

test("money parsing handles Spanish and international grouped amounts", () => {
  assert.equal(parseAmount("1.234,56 €"), 1234.56);
  assert.equal(parseAmount("1,234.56 EUR"), 1234.56);
  assert.equal(parseAmount("AED 1,234.56"), 1234.56);
  assert.equal(parseAmount("239,90"), 239.9);
  assert.equal(parseAmount("not a price"), null);
  assert.equal(parseAmount("12,34,56"), null);
  assert.equal(parseAmount("1.23.4"), null);
  assert.equal(parseAmount(".99"), 0.99);
  assert.equal(parseAmount("(12,50)"), -12.5);
  assert.equal(parseAmount("12-50"), null);
  assert.equal(parseAmount("--12"), null);
});

test("amounts with a zero whole part keep decimal separators and do not become thousands", () => {
  assert.equal(parseAmount("0,123"), 0.123);
  assert.equal(parseAmount("0.123"), 0.123);
  assert.equal(parseAmount("0,500"), 0.5);
  assert.equal(parseAmount("00,500"), 0.5);
  assert.equal(parseAmount("000.500"), 0.5);
  assert.equal(parseAmount("0.123.456"), null);
  assert.equal(parseAmount("0,123,456"), null);
  assert.equal(parseAmount("0.123,456"), null);
  assert.equal(parseAmount("1,234"), 1234);
  assert.equal(parseAmount("1.234.567"), 1234567);
  assert.deepEqual(normalizeShipping("0,500"), { amount: 0.5, status: "paid" });
  assert.deepEqual(normalizeShipping("0.123 €"), { amount: 0.123, status: "paid" });

  const imported = importCatalogCSV('title,store,price,currency,shipping\nProducto,Tienda A,"0,123",EUR,"0,500"\n');
  assert.equal(imported.offers.length, 1);
  assert.equal(imported.offers[0].price, 0.123);
  assert.equal(imported.offers[0].shipping, 0.5);
});

test("shipping never defaults to free and only explicit free values become zero", () => {
  assert.deepEqual(normalizeShipping(""), { amount: null, status: "unknown" });
  assert.deepEqual(normalizeShipping("gratis"), { amount: 0, status: "free" });
  assert.deepEqual(normalizeShipping("5,50"), { amount: 5.5, status: "paid" });
  assert.equal(offerTotal({ price: 20, shipping: null, currency: "EUR" }), null);
  assert.equal(offerTotal({ price: 20, shipping: 0, currency: "EUR" }), 20);
});

test("totals are sorted within currency and unknown shipping stays after known totals", () => {
  const usd = { currency: "USD", price: 10, shipping: 0, store: "USD" };
  const eurUnknown = { currency: "EUR", price: 1, shipping: null, store: "unknown" };
  const eurHigh = { currency: "EUR", price: 20, shipping: 3, store: "high" };
  const eurLow = { currency: "EUR", price: 15, shipping: 1, store: "low" };
  assert.deepEqual(sortOffersByTotal([usd, eurUnknown, eurHigh, eurLow]).map((offer) => offer.store), ["low", "high", "unknown", "USD"]);
});

test("GTIN check digit validation and strict product keys avoid merging variants", () => {
  assert.equal(normalizeGTIN("EAN-13: 4006381333931"), "4006381333931");
  assert.equal(normalizeGTIN("EAN 4006381333931 extra"), "");
  assert.equal(normalizeGTIN("4006381333931"), "4006381333931");
  assert.equal(normalizeGTIN("036000291452"), "036000291452");
  assert.equal(normalizeGTIN("96385074"), "96385074");
  assert.equal(normalizeGTIN("04006381333931"), "04006381333931");
  assert.equal(normalizeGTIN("4006381333932"), "");
  assert.notEqual(
    productKey({ gtin: "4006381333931", brand: "North", model: "Aurora 8", variant: "128 GB negro" }),
    productKey({ gtin: "4006381333931", brand: "North", model: "Aurora 8", variant: "256 GB blanco" }),
  );
  assert.notEqual(
    productKey({ brand: "North", model: "Aurora 8", title: "Aurora 8 128 GB" }),
    productKey({ brand: "North", model: "Aurora 8", title: "Aurora 8 256 GB" }),
  );
  assert.notEqual(
    productKey({ brand: "North", model: "Aurora 8", variant: "negro | 128 GB", title: "Aurora 8" }),
    productKey({ brand: "North", model: "Aurora 8", variant: "negro | 256 GB", title: "Aurora 8" }),
  );
});

test("valid GTIN groups title wording differences and normalizes unambiguous capacity spacing", () => {
  const csv = "offer_id,title,model,capacity,color,price,currency,store,gtin\n" +
    "p1,Aurora 8 128 GB negro, Aurora 8,128 GB,Negro,10,EUR,Tienda A,4006381333931\n" +
    "p2,Aurora8 negro 128GB, Aurora 8,128GB,Negro,11,EUR,Tienda B,4006381333931\n";
  const result = importCatalogCSV(csv);
  assert.equal(result.offers.length, 2);
  assert.equal(result.offers[0].capacity, "128 GB");
  assert.equal(result.offers[1].capacity, "128GB");
  const grouped = groupOffersByProduct(result.offers);
  assert.equal(grouped.groups.length, 1);
  assert.equal(grouped.groups[0].offers.length, 2);
  assert.equal(grouped.discrepancies.length, 0);
});

test("known model, capacity, color and variant conflicts split GTIN groups and are reported", () => {
  const csv = "id,title,model,capacity,color,variant,price,currency,store,gtin\n" +
    "p1,Aurora base,Aurora 8,128 GB,Negro,Edición normal,10,EUR,Tienda A,4006381333931\n" +
    "p2,Aurora modelo distinto,Aurora 9,128 GB,Negro,Edición normal,11,EUR,Tienda B,4006381333931\n" +
    "p3,Aurora capacidad distinta,Aurora 8,256 GB,Negro,Edición normal,12,EUR,Tienda C,4006381333931\n" +
    "p4,Aurora color distinto,Aurora 8,128 GB,Blanco,Edición normal,13,EUR,Tienda D,4006381333931\n" +
    "p5,Aurora variante distinta,Aurora 8,128 GB,Negro,Edición pro,14,EUR,Tienda E,4006381333931\n";
  const result = importCatalogCSV(csv);
  const grouped = groupOffersByProduct(result.offers);
  assert.equal(grouped.groups.length, 5);
  assert.deepEqual(new Set(grouped.discrepancies.flatMap((item) => item.fields)), new Set(["model", "capacity", "color", "variant"]));
  assert.ok(result.discrepancies.length >= 4);
});

test("missing GTIN attributes are unknown; a uniquely compatible offer joins, an ambiguous one stays unresolved", () => {
  const oneVariant = importCatalogCSV("id,title,model,capacity,color,price,currency,store,gtin\n" +
    "p1,Aurora 128,Aurora 8,128 GB,Negro,10,EUR,Tienda A,4006381333931\n" +
    "p2,Aurora sin capacidad,Aurora 8,,Negro,11,EUR,Tienda B,4006381333931\n");
  const oneGrouped = groupOffersByProduct(oneVariant.offers);
  assert.equal(oneGrouped.groups.length, 1);
  assert.equal(oneGrouped.groups[0].offers.length, 2);
  assert.equal(oneGrouped.unresolved.length, 0);

  const ambiguous = importCatalogCSV("id,title,model,capacity,color,price,currency,store,gtin\n" +
    "p1,Aurora 128,Aurora 8,128 GB,Negro,10,EUR,Tienda A,4006381333931\n" +
    "p2,Aurora 256,Aurora 8,256 GB,Negro,11,EUR,Tienda B,4006381333931\n" +
    "p3,Aurora sin capacidad,Aurora 8,,Negro,12,EUR,Tienda C,4006381333931\n");
  const ambiguousGroups = groupOffersByProduct(ambiguous.offers);
  assert.equal(ambiguousGroups.groups.length, 3);
  assert.equal(ambiguousGroups.unresolved.length, 1);
});

test("products without GTIN retain their existing title-based identity behavior", () => {
  const offers = [
    { title: "Aurora 8 128 GB", brand: "Marca", model: "Aurora 8", variant: "128 GB" },
    { title: "Aurora 8 256 GB", brand: "Marca", model: "Aurora 8", variant: "256 GB" },
  ];
  const grouped = groupOffersByProduct(offers);
  assert.equal(grouped.groups.length, 2);
  assert.equal(grouped.discrepancies.length, 0);
});

test("duplicate rows are detected; re-importing the same listing updates its values", () => {
  const csv = "product_id,product_name,brand,price,shipping,store,url\np1,Demo,Brand,10,2,Shop,https://example.test/p1\np1,Demo,Brand,11,3,Shop,https://example.test/p1\n";
  const imported = importCatalogCSV(csv, { defaultCurrency: "EUR" });
  assert.equal(imported.offers.length, 1);
  assert.equal(imported.duplicates, 1);
  assert.equal(imported.offers[0].price, 11);
  const updated = importCatalogCSV(csv.replace("11,3", "12,4"), { existing: imported.offers, defaultCurrency: "EUR" });
  assert.equal(updated.duplicates, 2); // Una repetición dentro del archivo y una coincidencia con el catálogo existente.
  const merged = mergeOffers(imported.offers, updated.offers);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].price, 12);
  assert.equal(offerIdentity(merged[0]), offerIdentity(imported.offers[0]));
});

test("URL and text fallback identities stay stable across tracking changes and price updates", () => {
  const first = importCatalogCSV("title,brand,model,store,price,shipping,url\nAurora 8,North,Aurora 8,Shop,10,2,https://example.test/a?utm_source=x&sku=1\n", { defaultCurrency: "EUR" }).offers[0];
  const trackingChanged = importCatalogCSV("title,brand,model,store,price,shipping,url\nAurora 8,North,Aurora 8,Shop,11,3,https://example.test/a?sku=1&utm_source=y\n", { existing: [first], defaultCurrency: "EUR" });
  assert.equal(trackingChanged.duplicates, 1);
  assert.equal(mergeOffers([first], trackingChanged.offers).length, 1);
  assert.equal(trackingChanged.offers[0].price, 11);

  const noUrl = importCatalogCSV("title,brand,model,store,price,shipping\nAurora 8,North,Aurora 8,Shop,10,2\n", { defaultCurrency: "EUR" }).offers[0];
  const noUrlUpdate = importCatalogCSV("title,brand,model,store,price,shipping\nAurora 8,North,Aurora 8,Shop,12,4\n", { existing: [noUrl], defaultCurrency: "EUR" });
  assert.equal(noUrlUpdate.duplicates, 1);
  assert.equal(mergeOffers([noUrl], noUrlUpdate.offers).length, 1);
});

test("EUR offers are accepted and every non-EUR or ambiguous-currency offer is rejected", () => {
  const csv = "title,store,price,shipping,currency\nOferta euro,Comercio ficticio,1299.99,0,EUR\nOferta dólar,Comercio ficticio,12.50,0,USD\nOferta libra,Comercio ficticio,12.50,0,GBP\nOferta dólar ambiguo,Comercio ficticio,$12.50,0,\n";
  const result = importCatalogCSV(csv);
  assert.equal(result.offers.length, 1);
  assert.equal(result.offers[0].currency, "EUR");
  assert.equal(result.rejected.length, 3);
  assert.ok(result.rejected.some((message) => message.includes("USD no está admitida")));
  assert.ok(result.rejected.some((message) => message.includes("GBP no está admitida")));
  assert.ok(result.rejected.some((message) => message.includes("moneda no se puede identificar")));
});

test("currency-free feeds are rejected by default and accepted only after explicit EUR confirmation", () => {
  const csv = "title,store,price,shipping\nOferta,Comercio ficticio,19.99,0\n";
  const rejected = importCatalogCSV(csv);
  assert.equal(rejected.offers.length, 0);
  assert.match(rejected.rejected[0], /moneda no se puede identificar/);
  const confirmed = importCatalogCSV(csv, { defaultCurrency: "EUR" });
  assert.equal(confirmed.offers.length, 1);
  assert.equal(confirmed.offers[0].currency, "EUR");
  assert.throws(() => importCatalogCSV(csv, { defaultCurrency: "USD" }), /solo admite EUR/);
});

test("EUR prices always use Spanish thousands, decimal and euro formatting", () => {
  assert.equal(formatEuro(1299.99), "1.299,99 €");
  assert.equal(formatEuro(1299.9), "1.299,90 €");
  assert.equal(formatEuro(0), "0,00 €");
});

test("variant fields from separate columns are combined instead of dropping one", () => {
  const csv = "id,name,brand,model,colour,capacity,price,store\np1,Aurora,North,Aurora 8,black,128 GB,10,Shop\np2,Aurora,North,Aurora 8,black,256 GB,11,Shop\n";
  const result = importCatalogCSV(csv, { defaultCurrency: "EUR" });
  assert.equal(result.offers.length, 2);
  assert.match(result.offers[0].variant, /black/);
  assert.match(result.offers[0].variant, /128 GB/);
  assert.notEqual(result.offers[0].productKey, result.offers[1].productKey);
});

test("GTIN mapper prefers a valid identifier when another code column is malformed", () => {
  const result = importCatalogCSV("title,store,price,ean,upc\nProducto ficticio,Comercio ficticio,12,1234567890123,036000291452\n", { defaultCurrency: "EUR" });
  assert.equal(result.offers[0].gtin, "036000291452");
});

test("availability is explicit and numeric stock is normalized", () => {
  assert.equal(normalizeAvailability(""), "unknown");
  assert.equal(normalizeAvailability("5"), "in_stock");
  assert.equal(normalizeAvailability("0"), "out_of_stock");
});

test("static page loads the modular app from an existing relative path", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /<script type="module" src="\.\/js\/app\.js"><\/script>/);
  assert.doesNotMatch(html, /<script[^>]+src="https?:\/\//i);
  await access(new URL("../js/app.js", import.meta.url));
  assert.doesNotMatch(html, /<script>(?!\s*<\/script>)/i);
  const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");
  assert.match(app, /from "\.\/catalog\/view-model\.js"/);
  await access(new URL("../js/catalog/view-model.js", import.meta.url));
  assert.doesNotMatch(app, /\bfetch\s*\(|XMLHttpRequest/);
});

test("professional pages exist, keep static relative links, and clearly label pending legal details", async () => {
  const paths = ["index.html", "colabora.html", "legal/aviso-legal.html", "legal/privacidad.html", "legal/cookies.html", "legal/condiciones.html", "styles.css"];
  for (const path of paths) await access(new URL(`../${path}`, import.meta.url));
  const home = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const styles = await readFile(new URL("../styles.css", import.meta.url), "utf8");
  assert.match(home, /id="q"/);
  assert.match(home, /id="csv"/);
  assert.match(home, /id="csvSource"[\s\S]*<option value="auto" selected>Automático<\/option>[\s\S]*<option value="awin">Awin<\/option>[\s\S]*<option value="generic">Genérico<\/option>/);
  assert.match(home, /id="currencyDefault"/);
  assert.match(home, /id="storeFallback"/);
  assert.match(home, /Solo euros/);
  assert.match(home, /Sin posiciones pagadas/);
  assert.match(home, /Categorías previstas/);
  assert.match(home, /oferta disponible entre los datos incorporados/);
  assert.match(styles, /max-width:\s*680px/);
  assert.match(styles, /max-width:\s*390px/);
  assert.match(styles, /prefers-reduced-motion:\s*reduce/);
  assert.doesNotMatch(styles, /@import\s+url\(/i);
  for (const path of paths.filter((item) => item.endsWith(".html"))) {
    const pageUrl = new URL(`../${path}`, import.meta.url);
    const page = await readFile(pageUrl, "utf8");
    for (const [, href] of page.matchAll(/href="([^"#]+)(?:#[^"]*)?"/g)) {
      if (/^(?:https?:|mailto:)/i.test(href) || !/\.(?:html|css)$/i.test(href)) continue;
      await access(new URL(href, pageUrl));
    }
  }
  for (const path of paths.filter((item) => item.startsWith("legal/"))) {
    const page = await readFile(new URL(`../${path}`, import.meta.url), "utf8");
    assert.match(page, /Borrador incompleto|Revisión pendiente/);
    assert.match(page, /PENDIENTE DE COMPLETAR|PENDIENTE DE REVISIÓN/);
    assert.doesNotMatch(page, /cumple legalmente|cumplimiento legal garantizado/i);
    assert.doesNotMatch(page, /src="https?:\/\//i);
  }
});

test("relative pages and assets resolve inside the GitHub Pages /menorprecio/ base path", async () => {
  const pages = ["index.html", "colabora.html", "legal/aviso-legal.html", "legal/privacidad.html", "legal/cookies.html", "legal/condiciones.html"];
  const base = new URL("https://pages.example/menorprecio/");
  for (const path of pages) {
    const pageUrl = new URL(path, base);
    const html = await readFile(new URL(`../${path}`, import.meta.url), "utf8");
    const localRefs = [...html.matchAll(/(?:href|src)="([^"#]+)(#[^"]*)?"/g)];
    for (const [, reference, hash = ""] of localRefs) {
      if (/^(?:https?:|mailto:)/i.test(reference)) continue;
      const resolved = new URL(reference + hash, pageUrl);
      assert.ok(resolved.pathname.startsWith("/menorprecio/"), `${path} escapes the Pages base path via ${reference}`);
      const relativePath = resolved.pathname.slice("/menorprecio/".length) || "index.html";
      if (/\.(?:html|css|js)$/i.test(relativePath)) await access(new URL(`../${relativePath}`, import.meta.url));
      if (resolved.hash) {
        const targetPath = /\.(?:html)$/i.test(relativePath) ? relativePath : "index.html";
        const target = await readFile(new URL(`../${targetPath}`, import.meta.url), "utf8");
        assert.ok(target.includes(`id="${decodeURIComponent(resolved.hash.slice(1))}"`), `missing target ${resolved.hash} from ${path}`);
      }
    }
  }
});

test("cookie and privacy pages describe local IndexedDB storage and remote image requests", async () => {
  const cookies = await readFile(new URL("../legal/cookies.html", import.meta.url), "utf8");
  const privacy = await readFile(new URL("../legal/privacidad.html", import.meta.url), "utf8");
  assert.match(cookies, /no llama a las API de cookies/);
  assert.match(cookies, /utiliza IndexedDB/);
  assert.match(cookies, /no se envían a un servidor de MenorPrecio/i);
  assert.match(cookies, /imagen remota/);
  assert.match(cookies, /GitHub Pages/);
  assert.match(privacy, /El buscador, el diagnóstico y la importación CSV se ejecutan en el navegador/);
  assert.match(privacy, /el navegador puede solicitar esas imágenes/i);
});

test("interface demo retains separate variants and does not rank unknown shipping as free", async () => {
  const { elements, document } = createElements();
  globalThis.indexedDB = memoryIndexedDB();
  globalThis.document = document;
  try {
    await import("../js/app.js?ui-smoke-test");
    await elements.get("sampleBtn").onclick();
    assert.equal(elements.get("countProducts").textContent, 2);
    assert.equal(elements.get("countOffers").textContent, 4);
    const html = elements.get("results").innerHTML;
    assert.equal((html.match(/<article class="product">/g) || []).length, 2);
    assert.match(html, /Mejor total conocido/);
    assert.match(html, /incluye envío/);
    assert.match(html, /Modelo:/);
    assert.match(await readFile(new URL("../index.html", import.meta.url), "utf8"), /Ordenadas por precio total conocido, de menor a mayor/);
    assert.ok(html.indexOf("244,89") < html.indexOf("249,90"));
    assert.match(html, /No calculable/);
    assert.match(html, /Desconocido/);
    await elements.get("clearBtn").onclick();
    assert.equal(elements.get("countOffers").textContent, 0);
    const file = { name: "monedas.csv", arrayBuffer: async () => new TextEncoder().encode("title,store,price,shipping,currency\nProducto euro,Comercio ficticio,1299.99,0,EUR\nProducto dólar,Comercio ficticio,12.50,0,USD\nProducto ambiguo,Comercio ficticio,$12.50,0,\n").buffer };
    document.getElementById("currencyDefault").value = "EUR";
    await elements.get("csv").listeners.change({ target: { files: [file], value: "selected" } });
    assert.equal(elements.get("countOffers").textContent, 1);
    assert.match(elements.get("results").innerHTML, /1\.299,99 €/);
    assert.doesNotMatch(elements.get("results").innerHTML, /Producto dólar|Producto ambiguo|USD/);
    document.getElementById("storeFallback").value = "Tienda desde el formulario";
    const missingStoreFile = { name: "sin-tienda.csv", arrayBuffer: async () => new TextEncoder().encode("title,price,currency\nProducto sin tienda,10,EUR\n").buffer };
    await elements.get("csv").listeners.change({ target: { files: [missingStoreFile], value: "selected" } });
    assert.equal(elements.get("countOffers").textContent, 2);
    assert.match(elements.get("results").innerHTML, /Tienda desde el formulario/);
  } finally {
    delete globalThis.document;
    delete globalThis.indexedDB;
  }
});

test("interface groups GTIN title differences and keeps incompatible variants separate", async () => {
  const { elements, document } = createElements();
  globalThis.indexedDB = memoryIndexedDB();
  globalThis.document = document;
  try {
    await import("../js/app.js?gtin-group-ui-test");
    const csv = "offer_id,name,model,capacity,color,price,shipping,currencyId,url,gtin,store\n" +
      "p1,Aurora 8 128 GB,Aurora 8,128 GB,Negro,120,5,EUR,https://shop.example.test/p1,4006381333931,Tienda A\n" +
      "p2,Aurora8 128GB,Aurora 8,128GB,Negro,122,0,EUR,https://shop.example.test/p2,4006381333931,Tienda B\n" +
      "p3,Aurora 8 256 GB,Aurora 8,256 GB,Negro,130,0,EUR,https://shop.example.test/p3,4006381333931,Tienda C\n";
    const file = { name: "variantes-gtin.csv", arrayBuffer: async () => new TextEncoder().encode(csv).buffer };
    await elements.get("csv").listeners.change({ target: { files: [file], value: "selected" } });
    assert.equal(elements.get("countProducts").textContent, 2);
    assert.equal(elements.get("countOffers").textContent, 3);
    const html = elements.get("results").innerHTML;
    assert.equal((html.match(/<article class="product">/g) || []).length, 2);
    assert.equal((html.match(/<article class="offer /g) || []).length, 3);
    assert.match(elements.get("status").textContent, /discrepancias de atributos/);
    const incompleteCSV = "offer_id,name,model,capacity,color,price,shipping,currencyId,url,gtin,store\n" +
      "p4,Aurora 8 capacidad ausente,Aurora 8,,Negro,131,0,EUR,https://shop.example.test/p4,4006381333931,Tienda D\n";
    const incompleteFile = { name: "atributos-incompletos.csv", arrayBuffer: async () => new TextEncoder().encode(incompleteCSV).buffer };
    await elements.get("csv").listeners.change({ target: { files: [incompleteFile], value: "selected" } });
    assert.match(elements.get("status").textContent, /1 oferta con GTIN ambiguo separada/);
    assert.equal(elements.get("countProducts").textContent, 3);
  } finally {
    delete globalThis.document;
    delete globalThis.indexedDB;
  }
});

test("product card summary does not rank an offer when its shipping cost is unknown", async () => {
  const { elements, document } = createElements();
  globalThis.indexedDB = memoryIndexedDB();
  globalThis.document = document;
  try {
    await import("../js/app.js?unknown-shipping-card-ui-test");
    const csv = "title,model,price,currency,store,shipping,image\nAurora de prueba,Aurora X,49.99,EUR,Tienda de prueba,,https://images.example.test/aurora.jpg\n";
    const file = { name: "envio-desconocido.csv", arrayBuffer: async () => new TextEncoder().encode(csv).buffer };
    await elements.get("csv").listeners.change({ target: { files: [file], value: "selected" } });
    const html = elements.get("results").innerHTML;
    assert.match(html, /Aurora de prueba/);
    assert.match(html, /Modelo: Aurora X/);
    assert.match(html, /product-thumb/);
    assert.match(html, /49,99 €/);
    assert.match(html, /Desconocido/);
    assert.match(html, /No calculable/);
    assert.match(html, /envío desconocido/);
    assert.doesNotMatch(html, /Mejor total conocido|MENOR TOTAL/);
  } finally {
    delete globalThis.document;
    delete globalThis.indexedDB;
  }
});

test("CSV source selector uses automatic by default and supports explicit Awin and generic profiles for import and diagnosis", async () => {
  const { elements, document } = createElements();
  const indexedDB = memoryIndexedDB();
  globalThis.indexedDB = indexedDB;
  globalThis.document = document;
  try {
    await import("../js/app.js?csv-source-profile-ui-test");
    const csvSource = document.getElementById("csvSource");
    csvSource.value = "auto";
    const sourceCSV = "product_id,product_name,aw_deep_link,price,currency,merchant_name,delivery_cost,stock_status,merchant_image_url,ean\n" +
      "auto-1,Producto Awin automático,https://shop.example.test/auto,10,EUR,Tienda Awin,2,in stock,https://images.example.test/auto.jpg,4006381333931\n";
    const autoFile = { name: "auto.csv", arrayBuffer: async () => new TextEncoder().encode(sourceCSV).buffer };
    await elements.get("csv").listeners.change({ target: { files: [autoFile], value: "selected" } });
    assert.match(elements.get("status").textContent, /Adaptador: generic/);

    csvSource.value = "awin";
    const awinCSV = sourceCSV.replace("auto-1", "awin-1").replace("Producto Awin automático", "Producto Awin explícito");
    const awinFile = { name: "awin.csv", arrayBuffer: async () => new TextEncoder().encode(awinCSV).buffer };
    await elements.get("diagnosticCsv").listeners.change({ target: { files: [awinFile], value: "selected" } });
    assert.match(elements.get("diagnosticReport").innerHTML, /Adaptador estimado: awin/);
    await elements.get("csv").listeners.change({ target: { files: [awinFile], value: "selected" } });
    assert.match(elements.get("status").textContent, /Adaptador: awin/);
    assert.ok((await createCatalogPersistence(indexedDB).load()).offers.some((offer) => offer.source === "awin"));

    csvSource.value = "generic";
    const genericCSV = sourceCSV.replace("auto-1", "generic-1").replace("automático", "genérico explícito");
    const genericFile = { name: "generic.csv", arrayBuffer: async () => new TextEncoder().encode(genericCSV).buffer };
    await elements.get("csv").listeners.change({ target: { files: [genericFile], value: "selected" } });
    assert.match(elements.get("status").textContent, /Adaptador: generic/);
    const snapshot = await createCatalogPersistence(indexedDB).load();
    assert.ok(snapshot.offers.some((offer) => offer.source === "generic"));
    assert.ok(snapshot.offers.some((offer) => offer.source === "awin"));
  } finally {
    delete globalThis.document;
    delete globalThis.indexedDB;
  }
});

test("interface restores imported offers and history, while diagnosis leaves saved catalog untouched", async () => {
  const { elements, document } = createElements();
  const indexedDB = memoryIndexedDB();
  globalThis.indexedDB = indexedDB;
  globalThis.document = document;
  try {
    await import("../js/app.js?catalog-persistence-ui-test");
    const file = { name: "catalogo-local.csv", arrayBuffer: async () => new TextEncoder().encode("title,price,currency,shipping,store,url\nProducto local,20,EUR,,Tienda local,https://example.test/p\n").buffer };
    await elements.get("csv").listeners.change({ target: { files: [file], value: "selected" } });
    const persistence = createCatalogPersistence(indexedDB);
    const savedBeforeDiagnosis = await persistence.load();
    assert.equal(savedBeforeDiagnosis.offers.length, 1);
    assert.equal(savedBeforeDiagnosis.priceObservations.length, 1);
    assert.equal(savedBeforeDiagnosis.catalogItems.length, 1);

    const diagnosticFile = { name: "diagnostico.csv", arrayBuffer: async () => new TextEncoder().encode("title,price,currency,store\nSolo diagnóstico,invalid,GBP,\n").buffer };
    await elements.get("diagnosticCsv").listeners.change({ target: { files: [diagnosticFile], value: "selected" } });
    assert.deepEqual(await persistence.load(), savedBeforeDiagnosis);
    assert.equal(elements.get("countOffers").textContent, 1);

    await elements.get("clearBtn").onclick();
    assert.deepEqual(await persistence.load(), { schemaVersion: 1, revision: 0, savedAt: null, offers: [], catalogItems: [], priceObservations: [], catalogImports: [], identityConflicts: [] });
  } finally {
    delete globalThis.document;
    delete globalThis.indexedDB;
  }
});

test("interface restores saved state across reloads, serializes rapid imports, and protects against stale-tab overwrites", async () => {
  const indexedDB = memoryIndexedDB();
  const mountApp = async (tag) => {
    const { elements, document } = createElements();
    globalThis.indexedDB = indexedDB;
    globalThis.document = document;
    await import(`../js/app.js?${tag}`);
    return elements;
  };
  try {
    const tabA = await mountApp("reload-tab-a");
    const fileA = { name: "uno.csv", arrayBuffer: async () => new TextEncoder().encode("title,price,currency,shipping,store,url\nUno,10,EUR,0,Tienda A,https://example.test/1\n").buffer };
    const fileB = { name: "dos.csv", arrayBuffer: async () => new TextEncoder().encode("title,price,currency,shipping,store,url\nDos,20,EUR,0,Tienda B,https://example.test/2\n").buffer };
    await Promise.all([
      tabA.get("csv").listeners.change({ target: { files: [fileA], value: "selected" } }),
      tabA.get("csv").listeners.change({ target: { files: [fileB], value: "selected" } }),
    ]);
    const persistence = createCatalogPersistence(indexedDB);
    const afterTabA = await persistence.load();
    assert.equal(afterTabA.offers.length, 2);
    assert.equal(afterTabA.revision, 2);

    // Fresh reload restores offers and history from IndexedDB.
    const tabB = await mountApp("reload-tab-b");
    await waitForPersistenceReady(tabB);
    assert.equal(tabB.get("countOffers").textContent, 2);
    assert.match(tabB.get("persistenceStatus").textContent, /recuperados/i);

    // Simulate another tab updating the catalog directly, then verify tabB refuses to overwrite.
    await persistence.save({ ...afterTabA, offers: [{ productKey: "product:externo", store: "Otra tienda", title: "Externo", price: 5, currency: "EUR", shipping: 0 }] }, { expectedRevision: afterTabA.revision });
    const staleFile = { name: "obsoleto.csv", arrayBuffer: async () => new TextEncoder().encode("title,price,currency,shipping,store,url\nObsoleto,30,EUR,0,Tienda C,https://example.test/3\n").buffer };
    await tabB.get("csv").listeners.change({ target: { files: [staleFile], value: "selected" } });
    assert.match(tabB.get("persistenceStatus").textContent, /Otra pestaña modificó el catálogo/);
    assert.match(tabB.get("persistenceStatus").textContent, /no guardados/i);
    assert.match(tabB.get("status").textContent, /solo en esta sesión; no se guardaron/i);
    assert.doesNotMatch(tabB.get("persistenceStatus").textContent, /\.\./);
    await tabB.get("clearBtn").onclick();
    assert.match(tabB.get("persistenceStatus").textContent, /Recarga la página antes de vaciarlo/);
    assert.match(tabB.get("persistenceStatus").textContent, /copia guardada.*no se modificó/i);
    assert.doesNotMatch(tabB.get("persistenceStatus").textContent, /\.\./);
    const finalSnapshot = await persistence.load();
    assert.equal(finalSnapshot.revision, 3);
    assert.equal(finalSnapshot.offers[0].title, "Externo");
  } finally {
    delete globalThis.document;
    delete globalThis.indexedDB;
  }
});

test("sample demo button asks for confirmation before replacing a saved catalog and changes nothing when cancelled", async () => {
  const { elements, document } = createElements();
  const indexedDB = memoryIndexedDB();
  const confirmCalls = [];
  const originalConfirm = globalThis.confirm;
  globalThis.indexedDB = indexedDB;
  globalThis.document = document;
  try {
    await import("../js/app.js?sample-confirm-ui-test");
    const file = { name: "catalogo-real.csv", arrayBuffer: async () => new TextEncoder().encode("title,price,currency,shipping,store,url\nProducto guardado,49.90,EUR,0,Tienda real,https://example.test/guardado\n").buffer };
    await elements.get("csv").listeners.change({ target: { files: [file], value: "selected" } });

    const persistence = createCatalogPersistence(indexedDB);
    const beforeCancel = await persistence.load();
    const statusBeforeCancel = elements.get("status").textContent;
    const persistenceStatusBeforeCancel = elements.get("persistenceStatus").textContent;
    const resultsBeforeCancel = elements.get("results").innerHTML;
    const countOffersBeforeCancel = elements.get("countOffers").textContent;

    globalThis.confirm = (message) => {
      confirmCalls.push(message);
      return false;
    };
    await elements.get("sampleBtn").onclick();
    assert.equal(confirmCalls.length, 1);
    assert.match(confirmCalls[0], /catálogo guardado/i);
    assert.deepEqual(await persistence.load(), beforeCancel);
    assert.equal(elements.get("countOffers").textContent, countOffersBeforeCancel);
    assert.equal(elements.get("results").innerHTML, resultsBeforeCancel);
    assert.equal(elements.get("status").textContent, statusBeforeCancel);
    assert.equal(elements.get("persistenceStatus").textContent, persistenceStatusBeforeCancel);

    globalThis.confirm = (message) => {
      confirmCalls.push(message);
      return true;
    };
    await elements.get("sampleBtn").onclick();
    assert.equal(confirmCalls.length, 2);
    const afterConfirm = await persistence.load();
    assert.equal(afterConfirm.revision, beforeCancel.revision + 1);
    assert.equal(afterConfirm.offers.length, 4);
    assert.equal(elements.get("countOffers").textContent, 4);
    assert.match(elements.get("status").textContent, /demostración ficticio cargado/i);
    assert.doesNotMatch(elements.get("results").innerHTML, /Producto guardado/);
  } finally {
    if (originalConfirm === undefined) delete globalThis.confirm;
    else globalThis.confirm = originalConfirm;
    delete globalThis.document;
    delete globalThis.indexedDB;
  }
});

test("clear serializes with concurrent CSV import and sample demo load without losing new data", async () => {
  let deleteStartedResolve;
  const deleteStarted = new Promise((resolve) => { deleteStartedResolve = resolve; });
  let releaseDelete;
  let holdNextDelete = false;
  const indexedDB = memoryIndexedDB({
    beforeDelete: () => {
      if (!holdNextDelete) return undefined;
      holdNextDelete = false;
      deleteStartedResolve();
      return new Promise((resolve) => { releaseDelete = resolve; });
    },
  });
  const { elements, document } = createElements();
  const originalConfirm = globalThis.confirm;
  globalThis.indexedDB = indexedDB;
  globalThis.document = document;
  try {
    await import("../js/app.js?clear-race-ui-test");
    const seedFile = { name: "inicial.csv", arrayBuffer: async () => new TextEncoder().encode("title,price,currency,shipping,store,url\nInicial,15,EUR,0,Tienda I,https://example.test/i\n").buffer };
    await elements.get("csv").listeners.change({ target: { files: [seedFile], value: "selected" } });

    const persistence = createCatalogPersistence(indexedDB);
    assert.equal((await persistence.load()).offers.length, 1);

    // Hold clear() in flight, then enqueue a CSV import while delete is pending.
    holdNextDelete = true;
    const clearPromise = elements.get("clearBtn").onclick();
    await deleteStarted;

    const afterClearFile = { name: "posterior.csv", arrayBuffer: async () => new TextEncoder().encode("title,price,currency,shipping,store,url\nPosterior,25,EUR,0,Tienda P,https://example.test/p\n").buffer };
    const importPromise = elements.get("csv").listeners.change({ target: { files: [afterClearFile], value: "selected" } });
    // Release delete after the import has been queued.
    await new Promise((resolve) => setTimeout(resolve, 0));
    releaseDelete();
    await Promise.all([clearPromise, importPromise]);

    const afterClearAndImport = await persistence.load();
    assert.equal(afterClearAndImport.revision, 1);
    assert.equal(afterClearAndImport.offers.length, 1);
    assert.equal(afterClearAndImport.offers[0].title, "Posterior");
    assert.equal(elements.get("countOffers").textContent, 1);
    assert.match(elements.get("results").innerHTML, /Posterior/);

    // Repeat with sampleBtn queued behind an in-flight clear().
    holdNextDelete = true;
    const deleteStarted2 = new Promise((resolve) => { deleteStartedResolve = resolve; });
    const clearPromise2 = elements.get("clearBtn").onclick();
    await deleteStarted2;

    const confirmCalls = [];
    globalThis.confirm = (message) => {
      confirmCalls.push(message);
      return true;
    };
    const samplePromise = elements.get("sampleBtn").onclick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    releaseDelete();
    await Promise.all([clearPromise2, samplePromise]);

    const afterClearAndSample = await persistence.load();
    assert.equal(confirmCalls.length, 0);
    assert.equal(afterClearAndSample.revision, 1);
    assert.equal(afterClearAndSample.offers.length, 4);
    assert.equal(elements.get("countOffers").textContent, 4);
  } finally {
    if (originalConfirm === undefined) delete globalThis.confirm;
    else globalThis.confirm = originalConfirm;
    delete globalThis.document;
    delete globalThis.indexedDB;
  }
});

test("initial load reports recovered history/metadata when no offers are present", async () => {
  const indexedDB = memoryIndexedDB();
  const persistence = createCatalogPersistence(indexedDB);
  await persistence.save({
    offers: [],
    catalogItems: [{ catalogItemId: "item:retired", currentObservationId: "obs:1", status: "retired" }],
    priceObservations: [{ observationId: "obs:1", catalogItemId: "item:retired", productPrice: 99, shippingQuotes: [] }],
    catalogImports: [{ importId: "imp:1", feedMode: "full" }],
    identityConflicts: [],
  }, { expectedRevision: 0 });

  const { elements, document } = createElements();
  globalThis.indexedDB = indexedDB;
  globalThis.document = document;
  try {
    await import("../js/app.js?history-only-ui-test");
    const statusText = await waitForPersistenceReady(elements);
    assert.match(statusText, /Historial o metadatos recuperados.*sin ofertas activas/i);
    assert.doesNotMatch(statusText, /está preparado/i);
  } finally {
    delete globalThis.document;
    delete globalThis.indexedDB;
  }
});

test("sample demo refuses to overwrite local data when initial load fails", async () => {
  const indexedDB = memoryIndexedDB();
  indexedDB.records.set("current", {
    key: "current",
    snapshot: {
      schemaVersion: 1,
      revision: 2,
      savedAt: "2026-12-21T10:00:00.000Z",
      offers: [{ productKey: "product:protegido", title: "Protegido", store: "Tienda", price: 10, currency: "EUR", shipping: 0 }],
      catalogItems: [],
      priceObservations: [],
      catalogImports: [],
      identityConflicts: [],
    },
  });
  const storedBefore = structuredClone(indexedDB.records.get("current"));
  const { elements, document } = createElements();
  const originalConfirm = globalThis.confirm;
  let confirmCalled = false;
  globalThis.confirm = () => {
    confirmCalled = true;
    return true;
  };
  globalThis.indexedDB = indexedDB;
  globalThis.document = document;
  try {
    await import("../js/app.js?load-failure-sample-guard-test");
    const initialStatus = await waitForPersistenceReady(elements);
    assert.match(initialStatus, /No se pudo recuperar el catálogo local/i);

    await elements.get("sampleBtn").onclick();
    assert.equal(confirmCalled, false);
    assert.equal(elements.get("countOffers").textContent, 0);
    assert.match(elements.get("persistenceStatus").textContent, /No se puede cargar la demo/i);
    assert.match(elements.get("status").textContent, /proteger el catálogo local/i);
    assert.deepEqual(indexedDB.records.get("current"), storedBefore);
  } finally {
    if (originalConfirm === undefined) delete globalThis.confirm;
    else globalThis.confirm = originalConfirm;
    delete globalThis.document;
    delete globalThis.indexedDB;
  }
});

test("empty CSV with headers only does not modify catalogImports, memory, or IndexedDB", async () => {
  const indexedDB = memoryIndexedDB();
  const { elements, document } = createElements();
  const originalConfirm = globalThis.confirm;
  let confirmCalls = 0;
  globalThis.confirm = () => {
    confirmCalls += 1;
    return true;
  };
  globalThis.indexedDB = indexedDB;
  globalThis.document = document;
  try {
    await import("../js/app.js?empty-csv-no-mutation-test");
    await waitForPersistenceReady(elements);

    const emptyFile = { name: "vacio.csv", arrayBuffer: async () => new TextEncoder().encode("title,price,currency,store\n").buffer };
    await elements.get("csv").listeners.change({ target: { files: [emptyFile], value: "selected" } });

    assert.equal(elements.get("status").textContent, "El CSV no contiene filas de datos.");
    assert.equal(elements.get("countOffers").textContent, 0);
    const persistence = createCatalogPersistence(indexedDB);
    assert.deepEqual(await persistence.load(), {
      schemaVersion: 1,
      revision: 0,
      savedAt: null,
      offers: [],
      catalogItems: [],
      priceObservations: [],
      catalogImports: [],
      identityConflicts: [],
    });

    // If catalogImports had been mutated in memory, sampleBtn would ask for confirmation.
    await elements.get("sampleBtn").onclick();
    assert.equal(confirmCalls, 0);
    assert.equal(elements.get("countOffers").textContent, 4);
    assert.equal((await persistence.load()).catalogImports.length, 1);
  } finally {
    if (originalConfirm === undefined) delete globalThis.confirm;
    else globalThis.confirm = originalConfirm;
    delete globalThis.document;
    delete globalThis.indexedDB;
  }
});

test("successful subsequent save clears catalogLoadFailed after a transient initial load failure", async () => {
  const indexedDB = memoryIndexedDB({ failFirstOpen: true });
  const { elements, document } = createElements();
  const originalConfirm = globalThis.confirm;
  let confirmCalls = 0;
  globalThis.confirm = () => {
    confirmCalls += 1;
    return true;
  };
  globalThis.indexedDB = indexedDB;
  globalThis.document = document;
  try {
    await import("../js/app.js?transient-load-recovery-test");
    const initialStatus = await waitForPersistenceReady(elements);
    assert.match(initialStatus, /No se pudo recuperar el catálogo local/i);

    // Blocked while recovery has not succeeded yet.
    await elements.get("sampleBtn").onclick();
    assert.equal(confirmCalls, 0);
    assert.match(elements.get("persistenceStatus").textContent, /No se puede cargar la demo/i);

    // Importing a valid CSV opens the empty DB and saves cleanly, resetting catalogLoadFailed.
    const file = { name: "recuperado.csv", arrayBuffer: async () => new TextEncoder().encode("title,price,currency,shipping,store,url\nRecuperado,12,EUR,0,Tienda R,https://example.test/r\n").buffer };
    await elements.get("csv").listeners.change({ target: { files: [file], value: "selected" } });
    const persistence = createCatalogPersistence(indexedDB);
    assert.equal((await persistence.load()).revision, 1);
    assert.match(elements.get("persistenceStatus").textContent, /guardados en este navegador/i);

    // Demo load is no longer blocked by the old transient failure; it asks confirmation normally.
    await elements.get("sampleBtn").onclick();
    assert.equal(confirmCalls, 1);
    const afterDemo = await persistence.load();
    assert.equal(afterDemo.revision, 2);
    assert.equal(afterDemo.offers.length, 4);
    assert.match(elements.get("status").textContent, /guardado en este navegador/i);
  } finally {
    if (originalConfirm === undefined) delete globalThis.confirm;
    else globalThis.confirm = originalConfirm;
    delete globalThis.document;
    delete globalThis.indexedDB;
  }
});

test("sample demo status clearly warns when IndexedDB save fails due to a stale-tab conflict", async () => {
  const indexedDB = memoryIndexedDB();
  const { elements, document } = createElements();
  const originalConfirm = globalThis.confirm;
  globalThis.confirm = () => true;
  globalThis.indexedDB = indexedDB;
  globalThis.document = document;
  try {
    await import("../js/app.js?sample-conflict-message-test");
    const file = { name: "base.csv", arrayBuffer: async () => new TextEncoder().encode("title,price,currency,shipping,store,url\nBase,10,EUR,0,Tienda B,https://example.test/b\n").buffer };
    await elements.get("csv").listeners.change({ target: { files: [file], value: "selected" } });

    const persistence = createCatalogPersistence(indexedDB);
    const saved = await persistence.load();
    await persistence.save({
      ...saved,
      offers: [{ productKey: "product:remoto", store: "Otra", title: "Remoto", price: 5, currency: "EUR", shipping: 0 }],
    }, { expectedRevision: saved.revision });

    await elements.get("sampleBtn").onclick();
    assert.match(elements.get("status").textContent, /solo en esta sesión; no se pudo guardar/i);
    assert.match(elements.get("persistenceStatus").textContent, /Otra pestaña modificó el catálogo/);
    assert.match(elements.get("persistenceStatus").textContent, /no guardados/i);
    const persisted = await persistence.load();
    assert.equal(persisted.revision, 2);
    assert.equal(persisted.offers[0].title, "Remoto");
  } finally {
    if (originalConfirm === undefined) delete globalThis.confirm;
    else globalThis.confirm = originalConfirm;
    delete globalThis.document;
    delete globalThis.indexedDB;
  }
});

test("successful clear resets catalogLoadFailed after a transient initial load failure on an empty DB", async () => {
  const indexedDB = memoryIndexedDB({ failFirstOpen: true });
  const { elements, document } = createElements();
  const originalConfirm = globalThis.confirm;
  let confirmCalls = 0;
  globalThis.confirm = () => {
    confirmCalls += 1;
    return true;
  };
  globalThis.indexedDB = indexedDB;
  globalThis.document = document;
  try {
    await import("../js/app.js?transient-load-clear-recovery-test");
    const initialStatus = await waitForPersistenceReady(elements);
    assert.match(initialStatus, /No se pudo recuperar el catálogo local/i);

    // Demo stays blocked while IndexedDB recovery has not succeeded.
    await elements.get("sampleBtn").onclick();
    assert.equal(confirmCalls, 0);
    assert.match(elements.get("persistenceStatus").textContent, /No se puede cargar la demo/i);

    // Clearing the empty accessible DB succeeds and clears catalogLoadFailed.
    await elements.get("clearBtn").onclick();
    assert.match(elements.get("persistenceStatus").textContent, /eliminados de este navegador/i);

    // Demo now loads and saves cleanly without needing confirmation (DB is empty).
    await elements.get("sampleBtn").onclick();
    assert.equal(confirmCalls, 0);
    const persistence = createCatalogPersistence(indexedDB);
    const afterDemo = await persistence.load();
    assert.equal(afterDemo.revision, 1);
    assert.equal(afterDemo.offers.length, 4);
    assert.match(elements.get("status").textContent, /guardado en este navegador/i);
  } finally {
    if (originalConfirm === undefined) delete globalThis.confirm;
    else globalThis.confirm = originalConfirm;
    delete globalThis.document;
    delete globalThis.indexedDB;
  }
});
