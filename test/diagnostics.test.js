import test from "node:test";
import assert from "node:assert/strict";
import { diagnoseCatalogCSV, diagnoseCatalogCSVBuffer } from "../js/catalog/diagnostics.js";
import { importCatalogCSV } from "../js/catalog/importer.js";

test("diagnostic reports compatible Awin headers, delimiter, field coverage and rows", () => {
  const csv = "product_id;product_name;price;currency;delcost;ean;merchant_name;instock;image_url;deep_link\np1;Aurora 8;1299.99;EUR;0;4006381333931;Tienda A;yes;https://img.example.test/a.jpg;https://shop.example.test/a\n";
  const report = diagnoseCatalogCSV(csv);
  assert.equal(report.statusLabel, "Compatible");
  assert.equal(report.source, "awin");
  assert.equal(report.delimiter, ";");
  assert.equal(report.rowsProcessed, 1);
  assert.equal(report.validRows, 1);
  assert.equal(report.rowsWithErrors, 0);
  assert.deepEqual(report.unknownHeaders, []);
  assert.equal(report.fields.gtin.present, true);
  assert.equal(report.fields.shipping.present, true);
  assert.equal(report.fields.image.present, true);
  assert.equal(report.fields.url.present, true);
});

test("diagnostic identifies exact unknown headings and optional missing fields", () => {
  const report = diagnoseCatalogCSV("offer_id,name,price,currencyId,store,local_delivery_cost\np1,Producto,10,EUR,Banggood,3.50\n");
  assert.equal(report.source, "admitad");
  assert.equal(report.statusLabel, "Compatible con ajustes");
  assert.deepEqual(report.unknownHeaders, ["local_delivery_cost"]);
  assert.ok(report.adaptations.some((item) => item.header === "local_delivery_cost"));
  assert.equal(report.fields.shipping.present, false);
  assert.equal(report.fields.availability.present, false);
  assert.ok(report.warnings.some((item) => item.message.includes("envío")));
});

test("missing currency/store are fixable through existing controls and errors are row-specific", () => {
  const csv = "name,price\nProducto uno,10\nProducto dos,\n";
  const defaultReport = diagnoseCatalogCSV(csv);
  assert.equal(defaultReport.statusLabel, "Compatible con ajustes");
  assert.equal(defaultReport.rowsProcessed, 2);
  assert.equal(defaultReport.rowsWithErrors, 2);
  assert.ok(defaultReport.errors.some((item) => item.row === 3 && item.message.includes("precio")));
  const adjusted = diagnoseCatalogCSV(csv, { defaultCurrency: "EUR", storeFallback: "Tienda de prueba" });
  assert.equal(adjusted.rowsWithErrors, 1);
  assert.ok(adjusted.errors.every((item) => item.message.includes("precio")));
});

test("missing product name or price columns are not compatible", () => {
  const report = diagnoseCatalogCSV("store,currency\nTienda A,EUR\n");
  assert.equal(report.status, "not_compatible");
  assert.equal(report.statusLabel, "No compatible");
  assert.ok(report.adaptations.some((item) => item.field === "title"));
  assert.ok(report.adaptations.some((item) => item.field === "price"));
});

test("diagnostic distinguishes parse and encoding blockers without exposing cell values", () => {
  const malformed = diagnoseCatalogCSV('name,price\n"Producto,10\n');
  assert.equal(malformed.statusLabel, "No compatible");
  assert.match(malformed.errors[0].message, /entrecomillado/);
  const invalidEncoding = diagnoseCatalogCSVBuffer(new Uint8Array([0xff, 0xfe, 0x41, 0x00]).buffer);
  assert.equal(invalidEncoding.statusLabel, "No compatible");
  assert.match(invalidEncoding.encoding, /UTF-16/);
  assert.equal(malformed.rowsProcessed, null);
  assert.equal(malformed.rowsWithErrors, null);
  assert.doesNotMatch(JSON.stringify(malformed), /Producto/);
});

test("diagnostic identifies XML and ZIP formats as unsupported", () => {
  const xml = diagnoseCatalogCSV("<?xml version=\"1.0\"?><products></products>");
  assert.equal(xml.statusLabel, "No compatible");
  assert.match(xml.errors[0].message, /XML/);
  const zip = diagnoseCatalogCSVBuffer(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00]).buffer);
  assert.equal(zip.statusLabel, "No compatible");
  assert.match(zip.errors[0].message, /ZIP/);
});

test("unknown and contradictory currencies are reported as row errors", () => {
  const report = diagnoseCatalogCSV("name,price,currency,store\nProducto,10,GBP,Tienda A\nOtro,£10,EUR,Tienda A\n");
  assert.equal(report.statusLabel, "Compatible con ajustes");
  assert.equal(report.rowsWithErrors, 2);
  assert.ok(report.errors.some((item) => item.message.includes("GBP")));
  assert.ok(report.errors.some((item) => item.message.includes("distinta")));
});

test("diagnostic and importer agree when shipping currency contradicts the offer currency", () => {
  const cases = [
    { currency: "EUR", shipping: "5 USD", pattern: /moneda del envío no coincide/ },
    { currency: "EUR", shipping: "$5", pattern: /símbolo de moneda del envío/ },
    { currency: "EUR", shipping: "5 GBP", pattern: /moneda del envío no coincide/ },
  ];
  for (const { currency, shipping, pattern } of cases) {
    const csv = `title,price,currency,store,shipping\nProducto,10,${currency},Tienda A,${shipping}\n`;
    const report = diagnoseCatalogCSV(csv);
    assert.equal(report.statusLabel, "Compatible con ajustes");
    assert.equal(report.rowsWithErrors, 1);
    assert.equal(report.validRows, 0);
    assert.ok(report.errors.some((item) => item.row === 2 && pattern.test(item.message)));
    const imported = importCatalogCSV(csv);
    assert.equal(imported.offers.length, 0);
    assert.equal(imported.rejected.length, 1);
    assert.match(imported.rejected[0], pattern);
  }

  const defaultCsv = "title,price,store,shipping\nProducto,10,Tienda A,5 USD\n";
  const defaultReport = diagnoseCatalogCSV(defaultCsv, { defaultCurrency: "EUR" });
  assert.equal(defaultReport.rowsWithErrors, 1);
  assert.match(defaultReport.errors[0].message, /moneda del envío/);
  assert.equal(importCatalogCSV(defaultCsv, { defaultCurrency: "EUR" }).offers.length, 0);

  const compatibleCsv = "title,price,currency,store,shipping\nProducto,10,EUR,Tienda A,5 EUR\n";
  const compatible = diagnoseCatalogCSV(compatibleCsv);
  assert.equal(compatible.statusLabel, "Compatible");
  assert.equal(compatible.rowsWithErrors, 0);
  assert.equal(importCatalogCSV(compatibleCsv).offers.length, 1);
});

test("diagnostic control renders a report without changing comparison results", async () => {
  const elements = new Map();
  globalThis.document = {
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, { textContent: "", innerHTML: "", value: "", hidden: id === "diagnosticReport", listeners: {}, classList: { toggle() {} }, addEventListener(name, callback) { this.listeners[name] = callback; } });
      return elements.get(id);
    },
  };
  await import("../js/app.js?diagnostic-smoke-test");
  const before = { products: elements.get("countProducts").textContent, offers: elements.get("countOffers").textContent, results: elements.get("results").innerHTML };
  const privateUrl = "https://private-feed.example.test/secret?token=not-for-display";
  const file = { arrayBuffer: async () => new TextEncoder().encode(`name,price,currency,store,url\nProducto,10,EUR,Tienda A,${privateUrl}\n`).buffer };
  await elements.get("diagnosticCsv").listeners.change({ target: { files: [file], value: "selected" } });
  assert.match(elements.get("diagnosticReport").innerHTML, /Compatible/);
  assert.doesNotMatch(elements.get("diagnosticReport").innerHTML, /private-feed|secret|token/);
  assert.deepEqual({ products: elements.get("countProducts").textContent, offers: elements.get("countOffers").textContent, results: elements.get("results").innerHTML }, before);
  delete globalThis.document;
});
