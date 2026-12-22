import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parseCSV } from "../js/catalog/csv.js";
import { readCatalogText } from "../js/catalog/format.js";
import { detectSource, mapCatalogRow } from "../js/catalog/adapters.js";
import { getCatalogProfile, mapCatalogRecord } from "../js/catalog/profiles.js";
import { IMPORTER_SOURCES, importCatalogCSV, importCatalogRows, importMappedRecords } from "../js/catalog/importer.js";

const fixtureText = (name) => readFile(new URL(`../fixtures/${name}`, import.meta.url), "utf8");

function fixedOptions(id) {
  let observationSequence = 0;
  return {
    observedAt: "2026-12-22T10:00:00.000Z",
    catalogImportId: `core-import-${id}`,
    importStartedAt: "2026-12-22T10:00:00.000Z",
    importCompletedAt: "2026-12-22T10:00:01.000Z",
    observationIdFactory: () => `core-observation-${id}-${++observationSequence}`,
  };
}

test("importMappedRecords reproduces importCatalogRows and importCatalogCSV for all four CSV sources", async () => {
  const cases = [
    { id: "generico", source: "generic", csv: await fixtureText("ficticio-generico.csv") },
    { id: "awin", source: "auto", csv: await fixtureText("ficticio-awin.csv") },
    { id: "tradedoubler", source: "auto", csv: await fixtureText("ficticio-tradedoubler.csv") },
    {
      id: "admitad",
      source: "admitad",
      csv: "offer_id,name,price,currencyId,url,store\nadm-1,Producto ficticio Admitad,10,EUR,https://shop.example.test/adm-1,Tienda ficticia Admitad\n",
    },
  ];

  for (const item of cases) {
    const parsed = parseCSV(item.csv);
    const resolvedSource = detectSource(parsed.headers, item.source);
    const mappedRecords = parsed.rows.map((row) => mapCatalogRow(row, resolvedSource));
    const viaRows = importCatalogRows(parsed.rows, {
      source: item.source,
      headers: parsed.headers,
      ...fixedOptions(item.id),
    });
    const viaMapped = importMappedRecords(mappedRecords, {
      source: resolvedSource,
      ...fixedOptions(item.id),
    });
    const viaCSV = importCatalogCSV(item.csv, {
      source: item.source,
      ...fixedOptions(item.id),
    });
    assert.deepEqual(viaMapped, viaRows, `El núcleo mapeado debe conservar la salida de ${item.id}`);
    assert.deepEqual(viaCSV, { ...viaRows, delimiter: parsed.delimiter }, `CSV debe conservar la salida de ${item.id}`);
    assert.equal(viaMapped.source, resolvedSource);
    assert.equal(viaMapped.delimiter, null);
  }
});

test("importMappedRecords resolves auto sources from headers and preserves row rejection semantics", () => {
  const awinCsv = "product_id,product_name,price,currency,delcost,merchant_name,deep_link\naw-1,Aurora,10,EUR,0,Tienda,https://shop.example.test/aw-1\n";
  const parsed = parseCSV(awinCsv);
  const mapped = parsed.rows.map((row) => mapCatalogRow(row, "awin"));
  const auto = importMappedRecords(mapped, {
    source: "auto",
    headers: parsed.headers,
    ...fixedOptions("auto-awin"),
  });
  assert.equal(auto.source, "awin");
  assert.equal(auto.offers.length, 1);

  const rejectedRecords = [
    mapCatalogRow({ id: "p1", title: "", price: "10", currency: "EUR", store: "Tienda" }, "generic"),
    mapCatalogRow({ id: "p2", title: "Producto", price: "10", currency: "USD", store: "Tienda" }, "generic"),
  ];
  const rejected = importMappedRecords(rejectedRecords, {
    source: "generic",
    ...fixedOptions("rechazos"),
  });
  assert.equal(rejected.offers.length, 0);
  assert.equal(rejected.rejected.length, 2);
  assert.match(rejected.rejected[0], /^fila 2: falta el nombre del producto$/);
  assert.match(rejected.rejected[1], /^fila 3: la moneda USD no está admitida/);
});

test("importMappedRecords keeps deduplication, history and reconciliation from the canonical core", () => {
  const mappedAt = (price) => [
    mapCatalogRow({
      id: "p1",
      title: "Aurora 8",
      brand: "North",
      model: "Aurora 8",
      price,
      currency: "EUR",
      shipping: "0",
      store: "Tienda",
      gtin: "4006381333931",
    }, "generic"),
  ];
  const options = {
    source: "generic",
    sourceProgramId: "program",
    sourceCatalogId: "catalog",
    ...fixedOptions("historial"),
  };
  const first = importMappedRecords([...mappedAt("10"), ...mappedAt("11")], options);
  assert.equal(first.offers.length, 1);
  assert.equal(first.duplicates, 1);
  assert.equal(first.offers[0].price, 11);
  assert.equal(first.priceObservations.length, 1);

  const second = importMappedRecords(mappedAt("12"), {
    ...options,
    catalogImportId: "core-import-historial-2",
    existing: first.offers,
    existingCatalogItems: first.catalogItems,
    existingPriceObservations: first.priceObservations,
    existingCatalogImports: first.catalogImports,
    observationIdFactory: () => "core-observation-historial-2",
  });
  assert.equal(second.offers.length, 1);
  assert.equal(second.offers[0].price, 12);
  assert.equal(second.priceObservations.length, 2);
  assert.equal(second.catalogItems.length, 1);
  assert.equal(second.catalogItems[0].currentObservationId, "core-observation-historial-2");
});

test("importMappedRecords accepts mapped generic JSON and XML fixtures without changing CSV entry points", async () => {
  const jsonProfile = getCatalogProfile("generico-json");
  const jsonRead = readCatalogText(await fixtureText("ficticio-catalogo.json"));
  const jsonMapped = jsonRead.records.map((record) => mapCatalogRecord(record, jsonProfile));
  const jsonImported = importMappedRecords(jsonMapped, {
    source: jsonProfile.source,
    defaultCurrency: "EUR",
    ...fixedOptions("json"),
  });
  assert.equal(jsonImported.offers.length, 2);
  assert.equal(jsonImported.offers[0].title, "Teléfono Aurora 8 128 GB negro");
  assert.equal(jsonImported.offers[0].price, 249.9);
  assert.equal(jsonImported.offers[1].shipping, 4.99);
  assert.equal(jsonImported.offers[0].store, "Comercio ficticio J");

  const xmlProfile = getCatalogProfile("generico-xml");
  const xmlRead = readCatalogText(await fixtureText("ficticio-catalogo.xml"), {
    recordsPath: xmlProfile.recordsPath,
  });
  const xmlMapped = xmlRead.records.map((record) => mapCatalogRecord(record, xmlProfile));
  const xmlImported = importMappedRecords(xmlMapped, {
    source: xmlProfile.source,
    defaultCurrency: "EUR",
    ...fixedOptions("xml"),
  });
  assert.equal(xmlImported.offers.length, 2);
  assert.equal(xmlImported.offers[0].title, "Teléfono Aurora 8 128 GB negro");
  assert.equal(xmlImported.offers[0].price, 249.9);
  assert.equal(xmlImported.offers[1].shipping, 4.99);
  assert.equal(xmlImported.offers[0].store, "Comercio ficticio X");
  assert.deepEqual(IMPORTER_SOURCES, ["auto", "generic", "awin", "tradedoubler", "admitad"]);
});

test("importMappedRecords validates sources, feed modes, currency and record lists", () => {
  assert.throws(() => importMappedRecords([], { source: "desconocido" }), /Adaptador desconocido/);
  assert.throws(() => importMappedRecords([], { feedMode: "desconocido" }), /Modo de feed desconocido/);
  assert.throws(() => importMappedRecords([], { defaultCurrency: "USD" }), /solo admite EUR/);
  assert.throws(() => importMappedRecords(null), TypeError);
  const empty = importMappedRecords([], fixedOptions("vacio"));
  assert.equal(empty.schemaVersion, 1);
  assert.deepEqual(empty.offers, []);
  assert.equal(empty.delimiter, null);
});
