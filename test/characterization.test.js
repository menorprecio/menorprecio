import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { importCatalogCSV } from "../js/catalog/importer.js";
import { diagnoseCatalogCSV } from "../js/catalog/diagnostics.js";

const root = new URL("../", import.meta.url);
const fixture = (name) => readFile(new URL(`fixtures/${name}`, root), "utf8");
const golden = JSON.parse(await readFile(new URL("golden/csv-characterization.json", import.meta.url), "utf8"));

const cases = [
  { id: "generico", source: "generic", csv: await fixture("ficticio-generico.csv") },
  { id: "awin", source: "auto", csv: await fixture("ficticio-awin.csv") },
  { id: "tradedoubler", source: "auto", csv: await fixture("ficticio-tradedoubler.csv") },
  {
    id: "admitad",
    source: "admitad",
    csv: "offer_id,name,price,currencyId,url,store\nadm-1,Producto ficticio Admitad,10,EUR,https://shop.example.test/adm-1,Tienda ficticia Admitad\n",
  },
];

function importWithFixedMetadata(item) {
  let observationSequence = 0;
  return importCatalogCSV(item.csv, {
    source: item.source,
    observedAt: "2026-12-22T10:00:00.000Z",
    catalogImportId: `characterization-import-${item.id}`,
    importStartedAt: "2026-12-22T10:00:00.000Z",
    importCompletedAt: "2026-12-22T10:00:01.000Z",
    observationIdFactory: () => `characterization-observation-${item.id}-${++observationSequence}`,
  });
}

test("CSV importer characterization matches the frozen golden snapshot for all four sources", () => {
  for (const item of cases) {
    const result = importWithFixedMetadata(item);
    assert.deepEqual(
      JSON.parse(JSON.stringify(result)),
      golden.imports[item.id].result,
      `La salida del importador CSV cambió para la fuente ${item.id}`,
    );
  }
});

test("CSV diagnostic characterization matches the frozen golden snapshot for all four sources", () => {
  for (const item of cases) {
    const report = diagnoseCatalogCSV(item.csv, {});
    assert.deepEqual(
      JSON.parse(JSON.stringify(report)),
      golden.diagnostics[item.id],
      `La salida del diagnóstico CSV cambió para la fuente ${item.id}`,
    );
  }
});
