import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { diagnoseCatalogBuffer, diagnoseCatalogCSV, diagnoseCatalogCSVBuffer, diagnoseCatalogText } from "../js/catalog/diagnostics.js";
import { mapCatalogBuffer, mapCatalogText, profileMetadata } from "../js/catalog/engine.js";
import { CatalogFormatError } from "../js/catalog/errors.js";
import { IDENTITY_CONFLICT_REASON } from "../js/catalog/identity.js";
import { importCatalogBuffer, importCatalogCSV, importCatalogText, mergeOffers } from "../js/catalog/importer.js";
import { offersWithActiveCatalogSupport } from "../js/catalog/reconciliation.js";

const fixtureBuffer = (name) => readFile(new URL(`../fixtures/${name}`, import.meta.url));
const fixtureText = async (name) => (await fixtureBuffer(name)).toString("utf8");

function fixedOptions(id, { observedAt = "2026-12-22T10:00:00.000Z", ...overrides } = {}) {
  let observationSequence = 0;
  return {
    sourceProgramId: "programa-ficticio",
    sourceCatalogId: "catalogo-ficticio",
    observedAt,
    catalogImportId: `multiformat-import-${id}`,
    importStartedAt: observedAt,
    importCompletedAt: observedAt,
    observationIdFactory: () => `multiformat-observation-${id}-${++observationSequence}`,
    ...overrides,
  };
}

const PRODUCTS = [
  {
    id: "eq-1",
    name: "Producto ficticio Alfa",
    brand: "Marca ficticia",
    model: "Alfa 1",
    gtin: "4006381333931",
    price: 249.9,
    shipping: 0,
    availability: "in_stock",
    store: "Comercio ficticio Uno",
    url: "https://shop.example.test/eq-1",
    updatedAt: "2026-01-15",
    image: "https://img.example.test/eq-1.jpg",
  },
  {
    id: "eq-2",
    name: "Producto ficticio Beta",
    brand: "Marca ficticia",
    model: "Beta 2",
    gtin: "96385074",
    price: 279.9,
    shipping: 4.99,
    availability: "in_stock",
    store: "Comercio ficticio Dos",
    url: "https://shop.example.test/eq-2",
    updatedAt: "2026-01-15",
    image: "https://img.example.test/eq-2.jpg",
  },
];

function csvCatalog(products = PRODUCTS) {
  const header = "id,title,brand,model,gtin,price,currency,shipping,availability,store,url,updated_at,image";
  const rows = products.map((product) => [
    product.id,
    product.name,
    product.brand,
    product.model,
    product.gtin,
    product.price.toFixed(2),
    product.currency ?? "EUR",
    product.shipping,
    product.availability,
    product.store,
    product.url,
    product.updatedAt,
    product.image,
  ].join(","));
  return [header, ...rows].join("\n") + "\n";
}

function jsonCatalog(products = PRODUCTS) {
  return JSON.stringify(products.map((product) => ({
    id: product.id,
    name: product.name,
    brand: product.brand,
    model: product.model,
    gtin: product.gtin,
    price: { amount: product.price, currency: product.currency ?? "EUR" },
    shipping: product.shipping,
    availability: product.availability,
    store: product.store,
    url: product.url,
    updated_at: product.updatedAt,
    image: product.image,
  })));
}

function xmlCatalog(products = PRODUCTS) {
  const items = products.map((product) => `  <producto id="${product.id}">
    <nombre>${product.name}</nombre>
    <marca>${product.brand}</marca>
    <modelo>${product.model}</modelo>
    <gtin>${product.gtin}</gtin>
    <precio moneda="${product.currency ?? "EUR"}">${product.price.toFixed(2)}</precio>
    <envio>${product.shipping}</envio>
    <disponibilidad>${product.availability}</disponibilidad>
    <tienda>${product.store}</tienda>
    <url>${product.url}</url>
    <actualizado>${product.updatedAt}</actualizado>
    <imagen>${product.image}</imagen>
  </producto>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<catalogo>\n${items}\n</catalogo>`;
}

function stateWith(result) {
  return {
    existing: result.offers,
    existingCatalogItems: result.catalogItems,
    existingPriceObservations: result.priceObservations,
    existingCatalogImports: result.catalogImports,
  };
}

test("equivalent CSV, JSON and XML catalogs produce identical canonical offers, items and observations", async () => {
  const csv = importCatalogText(csvCatalog(), fixedOptions("equivalencia"));
  const json = importCatalogText(jsonCatalog(), fixedOptions("equivalencia"));
  const xml = importCatalogText(xmlCatalog(), fixedOptions("equivalencia"));

  assert.equal(csv.format, "csv");
  assert.equal(csv.profile.id, "generico-csv");
  assert.equal(csv.delimiter, ",");
  assert.equal(json.format, "json");
  assert.equal(json.profile.id, "generico-json");
  assert.equal(json.delimiter, null);
  assert.equal(xml.format, "xml");
  assert.equal(xml.profile.id, "generico-xml");
  assert.equal(xml.delimiter, null);

  for (const result of [csv, json, xml]) {
    assert.equal(result.schemaVersion, 1);
    assert.equal(result.source, "generic");
    assert.equal(result.offers.length, 2);
    assert.equal(result.rejected.length, 0);
    assert.equal(result.duplicates, 0);
    assert.deepEqual(result.profile.version, 1);
    assert.ok(result.offers.every((offer) => offer.catalogItemKey.startsWith("catalog-item:v1:")));
  }

  assert.deepEqual(json.offers, csv.offers);
  assert.deepEqual(xml.offers, csv.offers);
  assert.deepEqual(json.catalogItems, csv.catalogItems);
  assert.deepEqual(xml.catalogItems, csv.catalogItems);
  assert.deepEqual(json.priceObservations, csv.priceObservations);
  assert.deepEqual(xml.priceObservations, csv.priceObservations);

  const buffers = {
    csv: importCatalogBuffer(new TextEncoder().encode(csvCatalog()), fixedOptions("equivalencia")),
    json: importCatalogBuffer(new TextEncoder().encode(jsonCatalog()), fixedOptions("equivalencia")),
    xml: importCatalogBuffer(new TextEncoder().encode(xmlCatalog()), fixedOptions("equivalencia")),
  };
  assert.deepEqual(buffers.csv.offers, csv.offers);
  assert.deepEqual(buffers.json.offers, json.offers);
  assert.deepEqual(buffers.xml.offers, xml.offers);
  assert.equal(buffers.csv.format, "csv");
  assert.equal(buffers.json.format, "json");
  assert.equal(buffers.xml.profile.id, "generico-xml");
});

test("multiformat import reads the fictional JSON and XML fixtures from text and buffers", async () => {
  const jsonText = await fixtureText("ficticio-catalogo.json");
  const xmlText = await fixtureText("ficticio-catalogo.xml");

  const fromJsonText = importCatalogText(jsonText, fixedOptions("fixture-json"));
  const fromJsonBuffer = importCatalogBuffer(await fixtureBuffer("ficticio-catalogo.json"), fixedOptions("fixture-json"));
  assert.equal(fromJsonText.format, "json");
  assert.deepEqual(fromJsonText.profile, { id: "generico-json", version: 1 });
  assert.equal(fromJsonText.source, "generic");
  assert.equal(fromJsonText.delimiter, null);
  assert.equal(fromJsonText.offers.length, 2);
  assert.equal(fromJsonText.offers[0].title, "Teléfono Aurora 8 128 GB negro");
  assert.equal(fromJsonText.offers[0].price, 249.9);
  assert.equal(fromJsonText.offers[1].shipping, 4.99);
  assert.deepEqual(fromJsonBuffer.offers, fromJsonText.offers);

  const fromXmlText = importCatalogText(xmlText, fixedOptions("fixture-xml"));
  const fromXmlBuffer = importCatalogBuffer(await fixtureBuffer("ficticio-catalogo.xml"), fixedOptions("fixture-xml"));
  assert.equal(fromXmlText.format, "xml");
  assert.deepEqual(fromXmlText.profile, { id: "generico-xml", version: 1 });
  assert.equal(fromXmlText.source, "generic");
  assert.equal(fromXmlText.delimiter, null);
  assert.equal(fromXmlText.offers.length, 2);
  assert.equal(fromXmlText.offers[0].store, "Comercio ficticio X");
  assert.equal(fromXmlText.offers[0].price, 249.9);
  assert.equal(fromXmlText.offers[1].shipping, 4.99);
  assert.deepEqual(fromXmlBuffer.offers, fromXmlText.offers);
});

test("CSV text and buffer imports preserve importCatalogCSV results apart from format metadata", async () => {
  const cases = [
    { id: "generico", source: "generic", csv: await fixtureText("ficticio-generico.csv"), profile: "generico-csv", delimiter: "," },
    { id: "awin", source: "auto", csv: await fixtureText("ficticio-awin.csv"), profile: "awin-csv", delimiter: "," },
    { id: "tradedoubler", source: "auto", csv: await fixtureText("ficticio-tradedoubler.csv"), profile: "tradedoubler-csv", delimiter: ";" },
    {
      id: "admitad",
      source: "admitad",
      csv: "offer_id,name,price,currencyId,url,store\nadm-1,Producto ficticio Admitad,10,EUR,https://shop.example.test/adm-1,Tienda ficticia Admitad\n",
      profile: "admitad-csv",
      delimiter: ",",
    },
  ];

  for (const item of cases) {
    const legacy = importCatalogCSV(item.csv, { source: item.source, ...fixedOptions(`legacy-${item.id}`) });
    const text = importCatalogText(item.csv, { source: item.source, ...fixedOptions(`legacy-${item.id}`) });
    const buffer = importCatalogBuffer(new TextEncoder().encode(item.csv), {
      source: item.source,
      ...fixedOptions(`legacy-${item.id}`),
    });

    const { format, profile, ...legacyShape } = text;
    assert.equal(format, "csv");
    assert.deepEqual(profile, { id: item.profile, version: 1 });
    assert.equal(text.delimiter, legacy.delimiter);
    assert.equal(text.delimiter, item.delimiter);
    assert.deepEqual(legacyShape, legacy);

    const { format: bufferFormat, profile: bufferProfile, ...bufferShape } = buffer;
    assert.equal(bufferFormat, "csv");
    assert.deepEqual(bufferProfile, { id: item.profile, version: 1 });
    assert.deepEqual(bufferShape, legacy);
  }
});

test("multiformat import supports explicit profile/source, recordsPath, delimiter and limits", async () => {
  const nested = JSON.stringify({
    payload: {
      items: [
        { id: "n1", name: "Producto anidado", price: { amount: 12.5, currency: "EUR" }, store: "Tienda ficticia" },
      ],
    },
  });
  const nestedImport = importCatalogText(nested, { recordsPath: "payload.items", ...fixedOptions("nested") });
  assert.equal(nestedImport.format, "json");
  assert.equal(nestedImport.profile.id, "generico-json");
  assert.equal(nestedImport.offers.length, 1);
  assert.equal(nestedImport.offers[0].price, 12.5);

  const semicolonCsv = "id;title;price;currency;store\ns1;Producto con punto y coma;10;EUR;Tienda ficticia\n";
  const csvImport = importCatalogText(semicolonCsv, { delimiter: ";", ...fixedOptions("semicolon") });
  assert.equal(csvImport.format, "csv");
  assert.equal(csvImport.delimiter, ";");
  assert.equal(csvImport.offers[0].title, "Producto con punto y coma");

  const awinCsv = await fixtureText("ficticio-awin.csv");
  const bySource = importCatalogText(awinCsv, { source: "awin", ...fixedOptions("source-awin") });
  const byProfile = importCatalogText(awinCsv, { profile: "awin", ...fixedOptions("source-awin") });
  assert.equal(bySource.profile.id, "awin-csv");
  assert.equal(bySource.source, "awin");
  assert.equal(byProfile.profile.id, "awin-csv");
  assert.deepEqual(byProfile.offers, bySource.offers);

  assert.throws(
    () => importCatalogText(nested, { profile: "generico-xml" }),
    (error) => error instanceof CatalogFormatError && error.code === "unknown_profile" && error.format === "json",
  );
  assert.throws(
    () => importCatalogText(nested, { source: "awin" }),
    (error) => error instanceof CatalogFormatError && error.code === "unknown_profile" && error.format === "json",
  );
  assert.throws(
    () => importCatalogText(nested, { format: "yaml" }),
    (error) => error instanceof CatalogFormatError && error.code === "unsupported_format",
  );
  assert.throws(
    () => importCatalogText(jsonCatalog(), { limits: { maxRecords: 1 } }),
    (error) => error instanceof CatalogFormatError && error.code === "record_limit_exceeded" && error.format === "json",
  );
  assert.throws(
    () => importCatalogBuffer(new TextEncoder().encode(jsonCatalog()), { limits: { maxBytes: 10 } }),
    (error) => error instanceof CatalogFormatError && error.code === "file_too_large",
  );
  assert.throws(() => importCatalogText(jsonCatalog(), { source: "desconocido" }), /Adaptador desconocido/);
  assert.throws(() => importCatalogText(jsonCatalog(), { feedMode: "desconocido" }), /Modo de feed desconocido/);
  assert.throws(() => importCatalogText(jsonCatalog(), { defaultCurrency: "USD" }), /solo admite EUR/);
});

test("malformed catalogs are rejected without mutating existing state or exposing content", () => {
  const secret = "https://private.example.test/feed?token=SECRET-TOKEN";
  const existing = [{ id: "keep" }];
  const existingCatalogItems = [{ catalogItemId: "keep-item" }];
  const snapshot = JSON.stringify({ existing, existingCatalogItems });
  const cases = [
    { text: `{"secret":"${secret}"`, code: "invalid_json", format: "json" },
    { text: `<catalogo><producto url="${secret}" precio=10></producto></catalogo>`, code: "invalid_xml", format: "xml" },
    { text: `name,price,url\n"Producto secreto,10,${secret}\n`, code: "invalid_csv", format: "csv" },
    { text: `{"id":1,"secret":"${secret}"}\n{"id":2}\n`, code: "unsupported_jsonl", format: "jsonl" },
    { text: '<!DOCTYPE catalogo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><catalogo/>', code: "unsupported_doctype", format: "xml" },
  ];

  for (const item of cases) {
    assert.throws(
      () => importCatalogText(item.text, { existing, existingCatalogItems }),
      (error) => {
        assert.ok(error instanceof CatalogFormatError);
        assert.equal(error.code, item.code);
        assert.equal(error.format, item.format);
        assert.equal(error.message.includes("SECRET-TOKEN"), false);
        assert.equal(error.message.includes("private.example.test"), false);
        assert.equal(error.message.includes("Producto secreto"), false);
        return true;
      },
    );
  }
  assert.equal(JSON.stringify({ existing, existingCatalogItems }), snapshot);

  const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00]);
  assert.throws(() => importCatalogBuffer(zip), (error) => error instanceof CatalogFormatError && error.code === "unsupported_zip");
  const utf16 = new Uint8Array([0xff, 0xfe, 0x41, 0x00]);
  assert.throws(() => importCatalogBuffer(utf16), (error) => error instanceof CatalogFormatError && error.code === "unsupported_encoding");
  const invalidUtf8 = new Uint8Array([0x7b, 0x22, 0xff, 0x22, 0x7d]);
  assert.throws(() => importCatalogBuffer(invalidUtf8), (error) => error instanceof CatalogFormatError && error.code === "invalid_encoding");
  assert.throws(() => importCatalogText(""), (error) => error instanceof CatalogFormatError && error.code === "empty_file");
});

test("invalid records are reported individually with row and reason in every format", () => {
  const cases = [
    { format: "csv", text: csvCatalog([PRODUCTS[0], { ...PRODUCTS[1], name: "" }]) },
    { format: "json", text: jsonCatalog([PRODUCTS[0], { ...PRODUCTS[1], name: "" }]) },
    { format: "xml", text: xmlCatalog([PRODUCTS[0], { ...PRODUCTS[1], name: "" }]) },
  ];
  for (const item of cases) {
    const result = importCatalogText(item.text, fixedOptions(`invalid-${item.format}`));
    assert.equal(result.offers.length, 1, `${item.format}: una oferta válida`);
    assert.equal(result.rejected.length, 1, `${item.format}: un rechazo individual`);
    assert.equal(result.rejected[0], "fila 3: falta el nombre del producto");
    assert.equal(result.offers[0].sourceProductId, "eq-1");
  }

  const usdCases = [
    { format: "csv", text: csvCatalog([PRODUCTS[0], { ...PRODUCTS[1], currency: "USD" }]) },
    { format: "json", text: jsonCatalog([PRODUCTS[0], { ...PRODUCTS[1], currency: "USD" }]) },
    { format: "xml", text: xmlCatalog([PRODUCTS[0], { ...PRODUCTS[1], currency: "USD" }]) },
  ];
  for (const item of usdCases) {
    const result = importCatalogText(item.text, fixedOptions(`usd-invalid-${item.format}`));
    assert.equal(result.offers.length, 1, `${item.format}: una oferta válida`);
    assert.equal(result.rejected.length, 1, `${item.format}: un rechazo individual`);
    assert.match(result.rejected[0], /^fila 3: la moneda USD no está admitida; solo se acepta EUR$/);
  }
});

test("reimporting across formats keeps product identity, deduplicates and appends immutable history", () => {
  const first = importCatalogText(csvCatalog(), fixedOptions("history-csv", { observedAt: "2026-12-22T10:00:00.000Z" }));
  assert.equal(first.offers.length, 2);
  assert.equal(first.duplicates, 0);
  assert.equal(first.priceObservations.length, 2);
  assert.equal(first.catalogImports.length, 1);
  const originalItem = first.catalogItems.find((item) => item.sourceProductId === "eq-1");
  assert.ok(originalItem);
  assert.equal(originalItem.status, "active");

  const updated = PRODUCTS.map((product, index) => (index === 0 ? { ...product, price: 239.9 } : product));
  const second = importCatalogText(jsonCatalog(updated), {
    ...fixedOptions("history-json", { observedAt: "2026-12-23T10:00:00.000Z" }),
    ...stateWith(first),
  });
  assert.equal(second.format, "json");
  assert.equal(second.offers.length, 2);
  assert.equal(second.duplicates, 2);
  assert.equal(second.offers.find((offer) => offer.sourceProductId === "eq-1").price, 239.9);
  assert.equal(second.priceObservations.length, 4);
  assert.equal(second.catalogImports.length, 2);
  const updatedItem = second.catalogItems.find((item) => item.sourceProductId === "eq-1");
  assert.equal(updatedItem.catalogItemId, originalItem.catalogItemId);
  assert.equal(updatedItem.productKey, originalItem.productKey);
  assert.equal(updatedItem.firstSeenImportId, "multiformat-import-history-csv");
  assert.equal(updatedItem.lastSeenImportId, "multiformat-import-history-json");
  assert.equal(updatedItem.currentObservationId, "multiformat-observation-history-json-1");
  assert.ok(second.priceObservations.some((observation) => observation.observationId === originalItem.currentObservationId));
  assert.equal(second.catalogItems.length, 2);

  const duplicated = importCatalogText(
    jsonCatalog([PRODUCTS[0], { ...PRODUCTS[0], price: 229.9 }, PRODUCTS[1]]),
    fixedOptions("history-duplicate"),
  );
  assert.equal(duplicated.offers.length, 2);
  assert.equal(duplicated.duplicates, 1);
  assert.equal(duplicated.offers.find((offer) => offer.sourceProductId === "eq-1").price, 229.9);
});

test("delta keeps absent items and full_snapshot retires them only with complete scope and integrity", () => {
  const first = importCatalogText(csvCatalog(), fixedOptions("reconcile-csv", { observedAt: "2026-12-22T10:00:00.000Z" }));
  const onlyFirst = PRODUCTS.slice(0, 1);

  const deltaAbsent = importCatalogText(xmlCatalog(onlyFirst), {
    ...fixedOptions("reconcile-delta", { observedAt: "2026-12-23T10:00:00.000Z" }),
    ...stateWith(first),
  });
  assert.equal(deltaAbsent.offers.length, 1);
  assert.equal(deltaAbsent.reconciliation.status, "not_applicable");
  assert.equal(deltaAbsent.catalogItems.find((item) => item.sourceProductId === "eq-2").status, "active");
  assert.equal(deltaAbsent.catalogItems.length, 2);

  const deltaDelete = importCatalogText(jsonCatalog(onlyFirst), {
    ...fixedOptions("reconcile-delete", { observedAt: "2026-12-23T11:00:00.000Z" }),
    ...stateWith(deltaAbsent),
    deletions: [{ sourceProductId: "eq-2" }],
  });
  assert.equal(deltaDelete.reconciliation.status, "applied");
  assert.deepEqual(deltaDelete.reconciliation.deletedItemIds, ["eq-2"]);
  const deleted = deltaDelete.catalogItems.find((item) => item.sourceProductId === "eq-2");
  assert.equal(deleted.status, "inactive");
  assert.equal(deleted.retirementReason, "explicit_delta_delete");

  const blocked = importCatalogText(xmlCatalog(onlyFirst), {
    ...fixedOptions("reconcile-blocked", { observedAt: "2026-12-24T10:00:00.000Z" }),
    ...stateWith(first),
    feedMode: "full_snapshot",
  });
  assert.equal(blocked.reconciliation.status, "blocked");
  assert.ok(blocked.reconciliation.reasons.some((reason) => reason.includes("integridad")));
  assert.equal(blocked.catalogItems.find((item) => item.sourceProductId === "eq-2").status, "active");
  assert.equal(blocked.importRecord.feedMode, "full_snapshot");
  assert.equal(blocked.importRecord.reconciliationStatus, "blocked");

  const full = importCatalogText(jsonCatalog(onlyFirst), {
    ...fixedOptions("reconcile-full", { observedAt: "2026-12-25T10:00:00.000Z" }),
    ...stateWith(first),
    feedMode: "full_snapshot",
    snapshotIntegrity: { expectedRowCount: 1 },
  });
  assert.equal(full.offers.length, 1);
  assert.equal(full.reconciliation.status, "applied");
  assert.equal(full.importRecord.rowsProcessed, 1);
  assert.equal(full.importRecord.acceptedRows, 1);
  const retired = full.catalogItems.find((item) => item.sourceProductId === "eq-2");
  assert.equal(retired.status, "inactive");
  assert.equal(retired.retiredByImportId, "multiformat-import-reconcile-full");
  assert.equal(retired.retirementReason, "absent_from_valid_full_snapshot");
  assert.ok(full.reconciliation.retiredCatalogItemIds.includes(retired.catalogItemId));
  assert.equal(full.catalogItems.find((item) => item.sourceProductId === "eq-1").status, "active");
  assert.equal(full.priceObservations.length, 3);
  assert.equal(full.catalogImports.length, 2);
  assert.equal(full.catalogImports[1].feedMode, "full_snapshot");
});

test("blocked full_snapshot is an atomic no-op across CSV, JSON and XML", () => {
  const initial = importCatalogText(csvCatalog(), fixedOptions("atomic-base", { observedAt: "2026-12-22T10:00:00.000Z" }));
  const updated = PRODUCTS.map((product, index) => (
    index === 0 ? { ...product, price: 11 } : { ...product, currency: "USD" }
  ));
  const cases = [
    { format: "csv", text: csvCatalog(updated) },
    { format: "json", text: jsonCatalog(updated) },
    { format: "xml", text: xmlCatalog(updated) },
  ];
  for (const item of cases) {
    let observationCalls = 0;
    const blocked = importCatalogText(item.text, {
      ...fixedOptions(`atomic-${item.format}`, { observedAt: "2026-12-23T10:00:00.000Z" }),
      ...stateWith(initial),
      feedMode: "full_snapshot",
      snapshotIntegrity: { complete: true },
      observationIdFactory: () => {
        observationCalls += 1;
        return `blocked-observation-${item.format}-${observationCalls}`;
      },
    });
    assert.equal(blocked.reconciliation.status, "blocked", item.format);
    assert.ok(blocked.reconciliation.reasons.some((reason) => /filas rechazadas/.test(reason)), item.format);
    assert.equal(blocked.importRecord.reconciliationStatus, "blocked", item.format);
    assert.deepEqual(blocked.reconciliation.retiredCatalogItemIds, [], item.format);
    assert.deepEqual(blocked.offers, [], item.format);
    assert.deepEqual(blocked.newObservations, [], item.format);
    assert.equal(observationCalls, 0, item.format);
    assert.deepEqual(blocked.catalogItems, initial.catalogItems, item.format);
    assert.deepEqual(blocked.priceObservations, initial.priceObservations, item.format);
    assert.equal(blocked.rejected.length, 1, item.format);
    const merged = mergeOffers(initial.offers, blocked.offers);
    assert.equal(merged.find((offer) => offer.sourceProductId === "eq-1").price, 249.9, item.format);
    assert.deepEqual(
      new Set(offersWithActiveCatalogSupport(merged, blocked.catalogItems).map((offer) => offer.sourceProductId)),
      new Set(["eq-1", "eq-2"]),
      item.format,
    );
    assert.equal(blocked.catalogImports.length, initial.catalogImports.length + 1, item.format);
    assert.equal(blocked.catalogImports.at(-1).reconciliationStatus, "blocked", item.format);
  }

  let observationCalls = 0;
  const validUpdate = PRODUCTS.map((product, index) => (index === 0 ? { ...product, price: 11 } : product));
  const unverified = importCatalogText(csvCatalog(validUpdate), {
    ...fixedOptions("atomic-unverified", { observedAt: "2026-12-23T10:00:00.000Z" }),
    ...stateWith(initial),
    feedMode: "full_snapshot",
    observationIdFactory: () => {
      observationCalls += 1;
      return `unverified-observation-${observationCalls}`;
    },
  });
  assert.equal(unverified.reconciliation.status, "blocked");
  assert.ok(unverified.reconciliation.reasons.some((reason) => reason.includes("integridad")));
  assert.deepEqual(unverified.offers, []);
  assert.deepEqual(unverified.newObservations, []);
  assert.equal(observationCalls, 0);
  assert.deepEqual(unverified.catalogItems, initial.catalogItems);
  assert.deepEqual(unverified.priceObservations, initial.priceObservations);
  assert.deepEqual(unverified.reconciliation.retiredCatalogItemIds, []);
});

test("blocked delta still applies valid offers and blocks only deletion instructions", () => {
  const initial = importCatalogText(csvCatalog(), fixedOptions("delta-atomic-base", { observedAt: "2026-12-22T10:00:00.000Z" }));
  const updated = PRODUCTS.map((product, index) => (index === 0 ? { ...product, price: 199 } : product));
  const blockedDeletion = importCatalogText(jsonCatalog(updated), {
    ...fixedOptions("delta-atomic-blocked", { observedAt: "2026-12-23T10:00:00.000Z" }),
    ...stateWith(initial),
    feedMode: "delta",
    deletions: [{ sourceProductId: "" }],
  });
  assert.equal(blockedDeletion.reconciliation.status, "blocked");
  assert.ok(blockedDeletion.reconciliation.reasons.some((reason) => /sourceProductId/.test(reason)));
  assert.equal(blockedDeletion.offers.length, 2);
  assert.equal(blockedDeletion.offers.find((offer) => offer.sourceProductId === "eq-1").price, 199);
  assert.equal(blockedDeletion.newObservations.length, 2);
  assert.equal(blockedDeletion.priceObservations.length, initial.priceObservations.length + 2);
  assert.deepEqual(blockedDeletion.reconciliation.retiredCatalogItemIds, []);
  assert.ok(blockedDeletion.catalogItems.every((item) => item.status === "active"));
});

test("multiformat diagnostic and importer agree on identity conflicts in CSV, JSON and XML", () => {
  const secretId = "conflict-secret-id";
  const secretTitle = "Producto secreto en conflicto";
  const secretStore = "Tienda secreta en conflicto";
  const secretUrl = "https://private.example.test/conflict?token=SECRET-TOKEN";
  const scope = { sourceProgramId: "programa-conflicto", sourceCatalogId: "catalogo-conflicto" };
  const first = {
    ...PRODUCTS[0],
    id: secretId,
    title: "Producto ficticio Alfa",
    store: secretStore,
    url: secretUrl,
  };
  const conflicting = {
    ...first,
    title: secretTitle,
    gtin: "96385074",
    price: 19.9,
  };
  const build = {
    csv: (products) => csvCatalog(products),
    json: (products) => jsonCatalog(products),
    xml: (products) => xmlCatalog(products),
  };
  const prior = importCatalogText(build.csv([first]), fixedOptions("conflict-existing", scope));
  assert.equal(prior.offers.length, 1);

  for (const format of ["csv", "json", "xml"]) {
    const report = diagnoseCatalogText(build[format]([first, conflicting]), scope);
    assert.equal(report.format, format);
    assert.notEqual(report.status, "compatible", format);
    assert.equal(report.rowsProcessed, 2, format);
    assert.equal(report.validRows, 1, format);
    assert.equal(report.rowsWithErrors, 1, format);
    assert.equal(report.errors.length, 1, format);
    assert.equal(report.errors[0].row, 3, format);
    assert.equal(report.errors[0].blocking, true, format);
    assert.equal(report.errors[0].message, IDENTITY_CONFLICT_REASON, format);

    const imported = importCatalogText(build[format]([first, conflicting]), fixedOptions(`conflict-${format}`, scope));
    assert.equal(imported.offers.length, 1, format);
    assert.equal(imported.rejected.length, 1, format);
    assert.equal(imported.rejected[0], `fila 3: ${IDENTITY_CONFLICT_REASON}`, format);
    assert.equal(imported.identityConflicts.length, 1, format);
    assert.ok(imported.identityConflicts[0].fields.includes("gtin"), format);

    const existingReport = diagnoseCatalogText(build[format]([conflicting]), { ...scope, existing: prior.offers });
    assert.notEqual(existingReport.status, "compatible", format);
    assert.equal(existingReport.rowsProcessed, 1, format);
    assert.equal(existingReport.validRows, 0, format);
    assert.equal(existingReport.rowsWithErrors, 1, format);
    assert.equal(existingReport.errors[0].row, 2, format);
    assert.equal(existingReport.errors[0].message, IDENTITY_CONFLICT_REASON, format);

    const existingImport = importCatalogText(build[format]([conflicting]), {
      ...fixedOptions(`conflict-existing-${format}`, scope),
      existing: prior.offers,
    });
    assert.equal(existingImport.offers.length, 0, format);
    assert.equal(existingImport.rejected[0], `fila 2: ${IDENTITY_CONFLICT_REASON}`, format);
    assert.equal(existingImport.identityConflicts.length, 1, format);
  }

  const separated = diagnoseCatalogText(csvCatalog([first, { ...conflicting, store: "Comercio ficticio Dos" }]), scope);
  assert.equal(separated.status, "compatible");
  assert.equal(separated.validRows, 2);
  assert.equal(separated.rowsWithErrors, 0);

  const alias = { alias: "Tienda alias ficticia", canonicalName: "Tienda canónica ficticia" };
  const aliasedCsv = csvCatalog([
    { ...first, store: alias.alias },
    { ...conflicting, store: alias.canonicalName },
  ]);
  const aliased = diagnoseCatalogText(aliasedCsv, { ...scope, verifiedStoreAliases: [alias] });
  assert.notEqual(aliased.status, "compatible");
  assert.equal(aliased.errors[0].row, 3);
  assert.equal(aliased.errors[0].message, IDENTITY_CONFLICT_REASON);

  for (const format of ["csv", "json", "xml"]) {
    const bufferReport = diagnoseCatalogBuffer(
      new TextEncoder().encode(build[format]([first, conflicting])),
      { ...scope, existing: prior.offers },
    );
    assert.equal(bufferReport.format, format, `buffer ${format}`);
    assert.notEqual(bufferReport.status, "compatible", `buffer ${format}`);
    assert.equal(bufferReport.rowsWithErrors, 1, `buffer ${format}`);
    assert.equal(bufferReport.errors[0].row, 3, `buffer ${format}`);
    assert.equal(bufferReport.errors[0].message, IDENTITY_CONFLICT_REASON, `buffer ${format}`);
  }
});

test("identity conflict rejection messages never expose external IDs or catalog values", () => {
  const scope = { sourceProgramId: "SECRET-PROGRAM", sourceCatalogId: "SECRET-CATALOG" };
  const first = {
    ...PRODUCTS[0],
    id: "SECRET-CONFLICT-ID",
    title: "SECRET-PRODUCT-TITLE",
    store: "SECRET-STORE-NAME",
    url: "https://private.example.test/feed?token=SECRET-TOKEN",
  };
  const conflicting = { ...first, title: "SECRET-PRODUCT-TITLE-DOS", gtin: "96385074" };
  const prior = importCatalogText(csvCatalog([first]), fixedOptions("privacy-existing", scope));
  const build = {
    csv: (products) => csvCatalog(products),
    json: (products) => jsonCatalog(products),
    xml: (products) => xmlCatalog(products),
  };
  for (const format of ["csv", "json", "xml"]) {
    const imported = importCatalogText(build[format]([first, conflicting]), fixedOptions(`privacy-${format}`, scope));
    assert.equal(imported.rejected[0], `fila 3: ${IDENTITY_CONFLICT_REASON}`, format);
    const messages = JSON.stringify({ rejected: imported.rejected, rejectionReasons: imported.importRecord.rejectionReasons });
    for (const secret of ["SECRET-CONFLICT-ID", "SECRET-PRODUCT-TITLE", "SECRET-STORE-NAME", "SECRET-TOKEN", "4006381333931", "96385074", "SECRET-PROGRAM", "SECRET-CATALOG"]) {
      assert.equal(messages.includes(secret), false, `${format}: ${secret}`);
    }
    const againstExisting = importCatalogText(build[format]([conflicting]), {
      ...fixedOptions(`privacy-existing-${format}`, scope),
      existing: prior.offers,
    });
    assert.equal(againstExisting.rejected[0], `fila 2: ${IDENTITY_CONFLICT_REASON}`, format);
    const existingMessages = JSON.stringify({ rejected: againstExisting.rejected, rejectionReasons: againstExisting.importRecord.rejectionReasons });
    for (const secret of ["SECRET-CONFLICT-ID", "SECRET-PRODUCT-TITLE", "SECRET-STORE-NAME", "SECRET-TOKEN", "4006381333931", "96385074", "SECRET-PROGRAM", "SECRET-CATALOG"]) {
      assert.equal(existingMessages.includes(secret), false, `${format}: existente ${secret}`);
    }
    const report = diagnoseCatalogText(build[format]([first, conflicting]), scope);
    assert.equal(report.errors[0].message, IDENTITY_CONFLICT_REASON, format);
    const existingReport = diagnoseCatalogText(build[format]([conflicting]), { ...scope, existing: prior.offers });
    assert.equal(existingReport.errors[0].message, IDENTITY_CONFLICT_REASON, format);
    for (const secret of ["SECRET-CONFLICT-ID", "SECRET-PRODUCT-TITLE", "SECRET-STORE-NAME", "SECRET-TOKEN", "4006381333931", "96385074"]) {
      assert.equal(JSON.stringify(report).includes(secret), false, `${format}: diagnostico`);
      assert.equal(JSON.stringify(existingReport).includes(secret), false, `${format}: diagnostico existente`);
    }
  }
});

test("multiformat diagnostic reports CSV, JSON and XML fixtures without importing offers", async () => {
  const jsonReport = diagnoseCatalogText(await fixtureText("ficticio-catalogo.json"));
  assert.equal(jsonReport.status, "compatible");
  assert.equal(jsonReport.statusLabel, "Compatible");
  assert.equal(jsonReport.format, "json");
  assert.deepEqual(jsonReport.profile, { id: "generico-json", version: 1 });
  assert.equal(jsonReport.source, "generic");
  assert.equal(jsonReport.recordPath, "$");
  assert.equal(jsonReport.delimiter, null);
  assert.equal(jsonReport.rowsProcessed, 2);
  assert.equal(jsonReport.validRows, 2);
  assert.equal(jsonReport.rowsWithErrors, 0);
  assert.equal(jsonReport.fields.title.present, true);
  assert.equal(jsonReport.fields.price.present, true);
  assert.equal(jsonReport.fields.currency.present, true);
  assert.equal(jsonReport.fields.store.present, true);
  assert.deepEqual(jsonReport.errors, []);
  assert.equal(Object.hasOwn(jsonReport, "offers"), false);
  assert.equal(Object.hasOwn(jsonReport, "catalogItems"), false);

  const xmlReport = diagnoseCatalogText(await fixtureText("ficticio-catalogo.xml"));
  assert.equal(xmlReport.status, "compatible");
  assert.equal(xmlReport.format, "xml");
  assert.deepEqual(xmlReport.profile, { id: "generico-xml", version: 1 });
  assert.equal(xmlReport.recordPath, "catalogo.producto");
  assert.equal(xmlReport.rowsProcessed, 2);
  assert.equal(xmlReport.validRows, 2);
  assert.equal(xmlReport.rowsWithErrors, 0);
  assert.equal(xmlReport.fields.title.present, true);
  assert.equal(xmlReport.fields.store.present, true);
  assert.equal(Object.hasOwn(xmlReport, "offers"), false);

  const csvReport = diagnoseCatalogText(await fixtureText("ficticio-generico.csv"));
  assert.equal(csvReport.status, "compatible");
  assert.equal(csvReport.format, "csv");
  assert.deepEqual(csvReport.profile, { id: "generico-csv", version: 1 });
  assert.equal(csvReport.source, "generic");
  assert.equal(csvReport.delimiter, ",");
  assert.equal(csvReport.recordPath, null);
  assert.equal(csvReport.rowsProcessed, 2);
  assert.equal(csvReport.validRows, 2);
  assert.equal(csvReport.rowsWithErrors, 0);
  assert.ok(csvReport.recognizedHeaders.some((header) => header.name === "title" && header.fields.includes("nombre del producto")));
  assert.deepEqual(csvReport.unknownHeaders, []);
});

test("multiformat diagnostic reports parse, format and binary blockers without leaking content", () => {
  const secret = "https://private.example.test/feed?token=SECRET-TOKEN";
  const cases = [
    { text: `{"secret":"${secret}"`, format: "json", pattern: /JSON no es válido/ },
    { text: `<catalogo><producto url="${secret}" precio=10></producto></catalogo>`, format: "xml", pattern: /XML no es válido/ },
    { text: `name,price,url\n"Producto secreto,10,${secret}\n`, format: "csv", pattern: /entrecomillado/ },
    { text: '{"id":1}\n{"id":2}\n', format: "jsonl", pattern: /JSONL/ },
    { text: "<!DOCTYPE catalogo><catalogo/>", format: "xml", pattern: /DOCTYPE/ },
  ];

  for (const item of cases) {
    const report = diagnoseCatalogText(item.text);
    assert.equal(report.status, "not_compatible");
    assert.equal(report.statusLabel, "No compatible");
    assert.equal(report.format, item.format);
    assert.equal(report.rowsProcessed, null);
    assert.equal(report.rowsWithErrors, null);
    assert.match(report.errors[0].message, item.pattern);
    const serialized = JSON.stringify(report);
    assert.equal(serialized.includes("SECRET-TOKEN"), false);
    assert.equal(serialized.includes("private.example.test"), false);
    assert.equal(serialized.includes("Producto secreto"), false);
  }

  const unsupported = diagnoseCatalogText('{"id":1}', { format: "yaml" });
  assert.equal(unsupported.status, "not_compatible");
  assert.equal(unsupported.format, "yaml");
  assert.match(unsupported.errors[0].message, /no admitido/);

  const zip = diagnoseCatalogBuffer(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00]));
  assert.equal(zip.status, "not_compatible");
  assert.match(zip.encoding, /ZIP/);
  assert.match(zip.errors[0].message, /ZIP/);

  const gzip = diagnoseCatalogBuffer(new Uint8Array([0x1f, 0x8b, 0x08, 0x00]));
  assert.equal(gzip.status, "not_compatible");
  assert.match(gzip.encoding, /GZIP/);

  const utf16 = diagnoseCatalogBuffer(new Uint8Array([0xff, 0xfe, 0x41, 0x00]));
  assert.equal(utf16.status, "not_compatible");
  assert.match(utf16.encoding, /UTF-16/);

  const invalidUtf8 = diagnoseCatalogBuffer(new Uint8Array([0x7b, 0x22, 0xff, 0x22, 0x7d]));
  assert.equal(invalidUtf8.status, "not_compatible");
  assert.match(invalidUtf8.encoding, /UTF-8 inválido/);

  const tooLarge = diagnoseCatalogBuffer(new TextEncoder().encode("[]"), { limits: { maxBytes: 1 } });
  assert.equal(tooLarge.status, "not_compatible");
  assert.equal(tooLarge.encoding, "desconocida");
  assert.match(tooLarge.errors[0].message, /tamaño máximo/);

  const malformedBuffer = diagnoseCatalogBuffer(new TextEncoder().encode(`{"secret":"${secret}"`));
  assert.equal(malformedBuffer.status, "not_compatible");
  assert.equal(malformedBuffer.format, "json");
  assert.equal(JSON.stringify(malformedBuffer).includes("SECRET-TOKEN"), false);
});

test("multiformat diagnostic and importer share mapping and row validation across formats", () => {
  const secret = "https://private.example.test/product?token=SECRET-TOKEN";
  const products = [
    { ...PRODUCTS[0], url: secret },
    { ...PRODUCTS[1], name: "" },
  ];
  const cases = [
    { format: "csv", text: csvCatalog(products) },
    { format: "json", text: jsonCatalog(products) },
    { format: "xml", text: xmlCatalog(products) },
  ];

  for (const item of cases) {
    const report = diagnoseCatalogText(item.text);
    const imported = importCatalogText(item.text, fixedOptions(`shared-${item.format}`));
    assert.equal(report.format, item.format);
    assert.equal(report.rowsProcessed, 2);
    assert.equal(report.validRows, 1);
    assert.equal(report.rowsWithErrors, 1);
    assert.equal(report.errors.length, 1);
    assert.equal(report.errors[0].row, 3);
    assert.equal(report.errors[0].message, "falta el nombre del producto");
    assert.deepEqual(imported.rejected, [`fila 3: ${report.errors[0].message}`]);
    assert.equal(imported.offers.length, 1);
    assert.equal(JSON.stringify(report).includes("SECRET-TOKEN"), false);
    assert.equal(JSON.stringify(report).includes("private.example.test"), false);
  }

  const usdProducts = [PRODUCTS[0], { ...PRODUCTS[1], currency: "USD" }];
  const usdCases = [
    { format: "csv", text: csvCatalog(usdProducts) },
    { format: "json", text: jsonCatalog(usdProducts) },
    { format: "xml", text: xmlCatalog(usdProducts) },
  ];
  for (const item of usdCases) {
    const report = diagnoseCatalogText(item.text);
    const imported = importCatalogText(item.text, fixedOptions(`usd-shared-${item.format}`));
    assert.equal(report.errors[0].row, 3);
    assert.match(report.errors[0].message, /la moneda USD no está admitida/);
    assert.deepEqual(imported.rejected, [`fila 3: ${report.errors[0].message}`]);
    assert.equal(imported.offers.length, 1);
  }

  const incomplete = [{
    id: "m1",
    name: "Producto sin moneda",
    brand: "Marca ficticia",
    model: "M1",
    gtin: "",
    price: 10,
    shipping: 0,
    availability: "in_stock",
    store: "",
    url: "",
    updatedAt: "2026-01-15",
    image: "",
    currency: "",
  }];
  const adjustedCases = [
    { format: "csv", text: csvCatalog(incomplete) },
    { format: "json", text: jsonCatalog(incomplete) },
    { format: "xml", text: xmlCatalog(incomplete) },
  ];
  for (const item of adjustedCases) {
    const unadjusted = diagnoseCatalogText(item.text);
    assert.equal(unadjusted.rowsWithErrors, 1, `${item.format}: sin opciones`);
    const adjustedReport = diagnoseCatalogText(item.text, { defaultCurrency: "EUR", storeFallback: "Tienda ficticia" });
    assert.equal(adjustedReport.rowsWithErrors, 0, `${item.format}: con opciones`);
    assert.equal(adjustedReport.validRows, 1);
    const adjustedImport = importCatalogText(item.text, {
      ...fixedOptions(`adjusted-${item.format}`),
      defaultCurrency: "EUR",
      storeFallback: "Tienda ficticia",
    });
    assert.equal(adjustedImport.offers.length, 1);
    assert.equal(adjustedImport.offers[0].currency, "EUR");
    assert.equal(adjustedImport.offers[0].store, "Tienda ficticia");
  }
});

test("multiformat diagnostic honours recordsPath, delimiter, profile and limits", async () => {
  const nested = JSON.stringify({
    payload: {
      items: [
        { id: "n1", name: "Producto anidado", price: { amount: 12.5, currency: "EUR" }, store: "Tienda ficticia" },
      ],
    },
  });
  const nestedReport = diagnoseCatalogText(nested, { recordsPath: "payload.items" });
  assert.equal(nestedReport.status, "compatible");
  assert.equal(nestedReport.recordPath, "payload.items");
  assert.equal(nestedReport.rowsProcessed, 1);
  assert.equal(nestedReport.validRows, 1);

  const semicolonCsv = "id;title;price;currency;store\ns1;Producto con punto y coma;10;EUR;Tienda ficticia\n";
  const csvReport = diagnoseCatalogText(semicolonCsv, { delimiter: ";" });
  assert.equal(csvReport.format, "csv");
  assert.equal(csvReport.delimiter, ";");
  assert.equal(csvReport.rowsProcessed, 1);
  assert.equal(csvReport.validRows, 1);

  const awinReport = diagnoseCatalogText(await fixtureText("ficticio-awin.csv"), { profile: "awin-csv" });
  assert.equal(awinReport.source, "awin");
  assert.deepEqual(awinReport.profile, { id: "awin-csv", version: 1 });

  const limited = diagnoseCatalogText(jsonCatalog(), { limits: { maxRecords: 1 } });
  assert.equal(limited.status, "not_compatible");
  assert.equal(limited.format, "json");
  assert.match(limited.errors[0].message, /número máximo de registros/);

  const badProfile = diagnoseCatalogText(jsonCatalog(), { profile: "inexistente" });
  assert.equal(badProfile.status, "not_compatible");
  assert.equal(badProfile.format, "json");
  assert.match(badProfile.errors[0].message, /Perfil de catálogo desconocido/);
});

test("legacy CSV diagnostic keeps rejecting JSON, XML and ZIP without new metadata keys", () => {
  const json = diagnoseCatalogCSV('{"id":1}');
  assert.equal(json.status, "not_compatible");
  assert.match(json.errors[0].message, /JSON/);
  assert.equal(Object.hasOwn(json, "format"), false);
  assert.equal(Object.hasOwn(json, "profile"), false);

  const xml = diagnoseCatalogCSV('<?xml version="1.0"?><catalogo/>');
  assert.equal(xml.status, "not_compatible");
  assert.match(xml.errors[0].message, /XML/);

  const zip = diagnoseCatalogCSVBuffer(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00]));
  assert.equal(zip.status, "not_compatible");
  assert.match(zip.errors[0].message, /ZIP/);
});

test("multiformat engine maps without importing and XML errors never expose content names or values", async () => {
  const jsonText = await fixtureText("ficticio-catalogo.json");
  const mapped = mapCatalogText(jsonText);
  assert.equal(mapped.format, "json");
  assert.equal(mapped.profile.id, "generico-json");
  assert.equal(mapped.mappedRecords.length, 2);
  assert.equal(mapped.mappedRecords[0].title, "Teléfono Aurora 8 128 GB negro");
  assert.deepEqual(profileMetadata(mapped.profile), { id: "generico-json", version: 1 });
  assert.equal(Object.isFrozen(profileMetadata(mapped.profile)), true);
  assert.equal(Object.hasOwn(mapped, "offers"), false);

  const fromBuffer = mapCatalogBuffer(await fixtureBuffer("ficticio-catalogo.json"));
  assert.deepEqual(fromBuffer.mappedRecords, mapped.mappedRecords);

  const xmlText = await fixtureText("ficticio-catalogo.xml");
  const mappedXml = mapCatalogText(xmlText);
  assert.equal(mappedXml.format, "xml");
  assert.equal(mappedXml.read.recordPath, "catalogo.producto");
  assert.equal(mappedXml.mappedRecords.length, 2);

  const secret = "SECRET-XML-CONTENT";
  const malformedCases = [
    `<catalogo><producto ${secret}=1></producto></catalogo>`,
    `<catalogo><${secret}></catalogo>`,
    `<catalogo>&${secret};</catalogo>`,
    `<?xml version="1.0" encoding="${secret}"?><catalogo/>`,
    `<catalogo><producto></catalogo>`,
  ];
  for (const text of malformedCases) {
    let importError;
    try {
      importCatalogText(text);
    } catch (error) {
      importError = error;
    }
    assert.ok(importError instanceof CatalogFormatError);
    assert.equal(importError.message.includes(secret), false);
    const report = diagnoseCatalogText(text);
    assert.equal(report.status, "not_compatible");
    assert.equal(JSON.stringify(report).includes(secret), false);
  }
});
