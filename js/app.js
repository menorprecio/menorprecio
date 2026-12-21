import { DEMO_ROWS } from "./catalog/demo.js";
import { importCatalogCSV, importCatalogRows, mergeOffers } from "./catalog/importer.js";
import { formatEuro, offerTotal, parseAmount } from "./catalog/normalize.js";
import { decodeCSVBuffer } from "./catalog/csv.js";
import { projectCatalogView } from "./catalog/view-model.js";

let offers = [];
let catalogItems = [];
let priceObservations = [];
let catalogImports = [];
let identityConflicts = [];
const $ = (id) => document.getElementById(id);
const money = formatEuro;
const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const safeUrl = (value) => {
  try { const url = new URL(String(value ?? "")); return ["http:", "https:"].includes(url.protocol) ? url.href : ""; }
  catch { return ""; }
};

function render(query = "") {
  const view = projectCatalogView({ offers, catalogItems, priceObservations, identityConflicts });
  $("countProducts").textContent = view.counts.products;
  $("countOffers").textContent = view.counts.offers;
  $("countStores").textContent = view.counts.stores;

  const normalizedQuery = String(query).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");
  const matches = view.products.filter((card) => !normalizedQuery ||
    [card.key, ...card.offers.flatMap((offer) => [offer.brand, offer.model, offer.title, offer.gtin, offer.url])]
      .join(" ").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "").includes(normalizedQuery));
  $("resultCount").textContent = `${matches.length} productos`;
  if (!matches.length) {
    $("results").innerHTML = '<div class="empty">No hay coincidencias. Importa un catálogo o prueba otra búsqueda.</div>';
    return;
  }
  $("results").innerHTML = matches.map((card) => {
    const ordered = card.offers;
    const product = card.product;
    const availability = (offer) => offer.availability === "in_stock" ? '<div class="availability available">Disponible según catálogo</div>'
      : offer.availability === "out_of_stock" ? '<div class="availability unavailable">Sin stock según catálogo</div>' : "";
    const seenCurrencies = new Set();
    const cards = ordered.map((offer) => {
      const total = offerTotal(offer);
      const isBest = total !== null && card.bestByCurrency.get(offer.currency) === offer;
      const currency = offer.currency;
      const currencyKey = currency || "UNKNOWN";
      const currencyHeading = seenCurrencies.has(currencyKey) ? "" : `<div class="currency-group">${currency ? `${escapeHtml(currency)} · orden por total dentro de esta moneda` : "Moneda no identificada · total no ordenable"}</div>`;
      seenCurrencies.add(currencyKey);
      const link = safeUrl(offer.url);
      const productPrice = parseAmount(offer.price);
      const shippingLabel = offer.shipping === null ? "Desconocido" : money(offer.shipping);
      const productLabel = productPrice === null ? "No indicado" : money(productPrice);
      return `${currencyHeading}<article class="offer ${isBest ? "best" : ""}"><div class="seller"><div class="store">${escapeHtml(offer.store)}</div>${isBest ? `<span class="badge">MENOR TOTAL · ${escapeHtml(currency)}</span>` : ""}${availability(offer)}</div><div><span class="cell-label">Producto</span><span class="cell-value">${productLabel}</span></div><div><span class="cell-label">Envío</span><span class="cell-value">${shippingLabel}</span></div><div><span class="cell-label">Total</span><span class="${total === null ? "unknown" : "total"}">${total === null ? "No calculable" : money(total, currency)}</span></div><a class="buy ${link ? "" : "disabled"}" ${link ? `href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer"` : 'aria-disabled="true"'}>${link ? "Ver oferta ↗" : "Sin enlace"}</a></article>`;
    }).join("");
    const image = safeUrl(product.image);
    const title = product.model || product.title;
    const availabilityText = product.gtin ? `GTIN ${product.gtin}` : "Identidad por marca, modelo y variante";
    const conflictLabel = card.conflicts.length ? ` · ${card.conflicts.length} conflicto${card.conflicts.length === 1 ? "" : "s"} de identidad` : card.discrepancies.length ? " · Variantes con atributos incompatibles separadas" : "";
    return `<article class="product"><div class="producthead"><div class="product-title">${image ? `<img class="product-thumb" src="${escapeHtml(image)}" alt="" loading="lazy">` : ""}<div><h3>${escapeHtml(product.brand ? `${product.brand} ` : "")}${escapeHtml(title)}</h3><div class="productmeta">${escapeHtml(availabilityText)} · ${escapeHtml(product.updatedAt ? new Date(product.updatedAt).toLocaleDateString("es-ES") : "Actualización no indicada")}${escapeHtml(conflictLabel)}</div></div></div><span class="counttag">${ordered.length} ${ordered.length === 1 ? "oferta" : "ofertas"}</span></div><div class="offers">${cards}</div></article>`;
  }).join("");
}

function setStatus(message, error = false) {
  $("status").textContent = message;
  $("status").classList.toggle("error", error);
}

function reportImport(result, label) {
  catalogItems = result.catalogItems ?? catalogItems;
  priceObservations = result.priceObservations ?? priceObservations;
  catalogImports = result.catalogImports ?? catalogImports;
  identityConflicts = [...identityConflicts, ...(result.identityConflicts ?? [])];
  if (!result.offers.length && !result.rejected.length) {
    setStatus("El CSV no contiene filas de datos.", true);
    return;
  }
  offers = mergeOffers(offers, result.offers);
  render($("q").value);
  const parts = [`${result.offers.length} ofertas válidas de ${label}`];
  if (result.duplicates) parts.push(`${result.duplicates} duplicadas detectadas`);
  if (result.discrepancies?.length) {
    const count = result.discrepancies.length;
    parts.push(`${count} ${count === 1 ? "discrepancia" : "discrepancias"} de atributos entre ofertas con el mismo GTIN`);
  }
  if (result.unresolved?.length) {
    const count = result.unresolved.length;
    parts.push(`${count} ${count === 1 ? "oferta" : "ofertas"} con GTIN ambiguo ${count === 1 ? "separada" : "separadas"} por falta de atributos suficientes`);
  }
  if (result.identityConflicts?.length) {
    const count = result.identityConflicts.length;
    parts.push(`${count} ${count === 1 ? "conflicto" : "conflictos"} de identidad externa; se conservó la identidad anterior`);
  }
  if (result.reconciliation?.retiredCatalogItemIds?.length) {
    parts.push(`${result.reconciliation.retiredCatalogItemIds.length} artículos retirados según el feed`);
  }
  if (result.rejected.length) parts.push(`${result.rejected.length} filas descartadas`);
  const examples = result.rejected.length ? ` Ejemplos: ${result.rejected.slice(0, 2).join("; ")}.` : "";
  setStatus(`${parts.join(" · ")}. Adaptador: ${result.source}.${examples}`, result.offers.length === 0);
}

$("csv").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  try { reportImport(importCatalogCSV(decodeCSVBuffer(await file.arrayBuffer()), { existing: offers, existingCatalogItems: catalogItems, existingPriceObservations: priceObservations, existingCatalogImports: catalogImports, feedMode: "delta", defaultCurrency: $("currencyDefault").value, storeFallback: $("storeFallback").value }), file.name); }
  catch (error) { setStatus(`No se pudo importar el CSV: ${error.message}`, true); }
  event.target.value = "";
});

$("sampleBtn").onclick = () => {
  const result = importCatalogRows(DEMO_ROWS, { source: "generic" });
  offers = result.offers;
  catalogItems = result.catalogItems;
  priceObservations = result.priceObservations;
  catalogImports = result.catalogImports;
  identityConflicts = [];
  render($("q").value);
  setStatus("Catálogo de demostración ficticio cargado. No contiene precios ni comercios reales.");
};
$("clearBtn").onclick = () => { offers = []; catalogItems = []; priceObservations = []; catalogImports = []; identityConflicts = []; render(); setStatus("Catálogo vacío."); };
function search() {
  const query = $("q").value.trim();
  render(query);
  if (/^https?:\/\//i.test(query)) setStatus("URL detectada. La web estática no consulta tiendas ni extrae precios; busca coincidencias en el catálogo importado.");
  else setStatus(query ? "Búsqueda aplicada al catálogo importado." : "Escribe un producto o pega una URL.");
}
$("searchBtn").onclick = search;
$("q").addEventListener("keydown", (event) => { if (event.key === "Enter") search(); });
render();
