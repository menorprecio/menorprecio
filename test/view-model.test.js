import test from "node:test";
import assert from "node:assert/strict";
import { importCatalogRows } from "../js/catalog/importer.js";
import { projectCatalogView } from "../js/catalog/view-model.js";

const baseRow = (overrides = {}) => ({
  offer_id: "item-1", name: "Teléfono Aurora", brand: "North", model: "Aurora 8", capacity: "128 GB",
  price: "120", currency: "EUR", shipping: "5", store: "Tienda A", url: "https://shop.example.test/p1", ...overrides,
});

test("projection groups active canonical offers and uses the pointed current observation", () => {
  const imported = importCatalogRows([baseRow()], { source: "generic", sourceProgramId: "program", sourceCatalogId: "catalog", observedAt: "2026-01-02T00:00:00Z" });
  const staleOffer = { ...imported.offers[0], price: 999, shipping: 0 };
  const view = projectCatalogView({ offers: [staleOffer], catalogItems: imported.catalogItems, priceObservations: imported.priceObservations });
  assert.equal(view.counts.products, 1);
  assert.equal(view.products[0].offers[0].price, 120);
  assert.equal(view.products[0].offers[0].shipping, 5);
  assert.equal(view.products[0].bestOffer, view.products[0].offers[0]);
});

test("projection preserves incompatible GTIN variants as separate cards and surfaces discrepancies", () => {
  const first = baseRow({ offer_id: "a", gtin: "4006381333931", capacity: "128 GB" });
  const second = baseRow({ offer_id: "b", gtin: "4006381333931", capacity: "256 GB", store: "Tienda B" });
  const imported = importCatalogRows([first, second], { source: "generic" });
  const view = projectCatalogView({ offers: imported.offers, catalogItems: imported.catalogItems, priceObservations: imported.priceObservations });
  assert.equal(view.products.length, 2);
  assert.equal(view.discrepancies.length, 1);
  assert.ok(view.products.every((card) => card.discrepancies.length === 1));
});

test("projection hides offers whose CatalogItem was retired", () => {
  const imported = importCatalogRows([baseRow()], { source: "generic", sourceProgramId: "program", sourceCatalogId: "catalog" });
  const retiredItems = imported.catalogItems.map((item) => ({ ...item, status: "inactive" }));
  const view = projectCatalogView({ offers: imported.offers, catalogItems: retiredItems, priceObservations: imported.priceObservations });
  assert.equal(view.counts.offers, 0);
  assert.equal(view.products.length, 0);
});

test("unknown shipping remains unranked, and legacy flat offers still project", () => {
  const imported = importCatalogRows([baseRow({ shipping: "" })], { source: "generic" });
  const view = projectCatalogView({ offers: imported.offers, catalogItems: imported.catalogItems, priceObservations: imported.priceObservations });
  assert.equal(view.products[0].offers[0].shipping, null);
  assert.equal(view.products[0].bestOffer, null);

  const legacy = { title: "Legacy", store: "Comercio anterior", price: 10, currency: "EUR", shipping: null, productKey: "legacy" };
  const legacyView = projectCatalogView({ offers: [legacy] });
  assert.equal(legacyView.counts.offers, 1);
  assert.equal(legacyView.products[0].product.title, "Legacy");
  assert.equal(legacyView.products[0].bestOffer, null);
  const legacyLinked = projectCatalogView({ offers: [{ ...legacy, catalogItemId: "old-item" }] });
  assert.equal(legacyLinked.counts.offers, 1);
});

test("best offer markers remain independent for each currency", () => {
  const offers = [
    { title: "A", store: "Uno", productKey: "p", price: 90, shipping: 10, currency: "EUR" },
    { title: "A", store: "Dos", productKey: "p", price: 80, shipping: 5, currency: "GBP" },
    { title: "A", store: "Tres", productKey: "p", price: 95, shipping: 10, currency: "EUR" },
  ];
  const card = projectCatalogView({ offers }).products[0];
  assert.equal(card.bestByCurrency.get("EUR").store, "Uno");
  assert.equal(card.bestByCurrency.get("GBP").store, "Dos");
});

test("projection attaches external identity conflicts to the prior canonical product card", () => {
  const imported = importCatalogRows([baseRow({ id: "item-1" })], { source: "generic", sourceProgramId: "program", sourceCatalogId: "catalog" });
  const key = imported.offers[0].catalogItemKey;
  const conflict = { catalogItemKey: key, fields: ["model"] };
  const view = projectCatalogView({ offers: imported.offers, catalogItems: imported.catalogItems, priceObservations: imported.priceObservations, identityConflicts: [conflict] });
  assert.equal(view.products[0].conflicts[0], conflict);
});
