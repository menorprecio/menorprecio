import { DEMO_ROWS } from "./catalog/demo.js";
import { importCatalogBuffer, importCatalogRows, mergeOffers } from "./catalog/importer.js";
import { formatEuro, offerTotal, parseAmount } from "./catalog/normalize.js";
import { projectCatalogView } from "./catalog/view-model.js";
import { diagnoseCatalogBuffer } from "./catalog/diagnostics.js";
import { createCatalogPersistence } from "./catalog/persistence.js";

let offers = [];
let catalogItems = [];
let priceObservations = [];
let catalogImports = [];
let identityConflicts = [];
let catalogRevision = 0;
let catalogLoadFailed = false;
let persistenceQueue = Promise.resolve();
const $ = (id) => document.getElementById(id);
const money = formatEuro;
const persistence = createCatalogPersistence();
const catalogReady = initializeCatalog();
const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const formatErrorSentence = (error) => {
  const message = String(error?.message ?? error ?? "").trim();
  if (!message) return "Error desconocido.";
  return /[.!?]$/.test(message) ? message : `${message}.`;
};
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
    const title = product.title || product.model;
    const model = product.model && product.model !== title ? product.model : "";
    const variantDetails = [product.capacity, product.color, product.variant].filter(Boolean);
    const bestOffer = ordered.find((offer) => offerTotal(offer) !== null && card.bestByCurrency.get(offer.currency) === offer);
    const availabilityText = product.gtin ? `GTIN ${product.gtin}` : "Identidad por marca, modelo y variante";
    const conflictLabel = card.conflicts.length ? ` · ${card.conflicts.length} conflicto${card.conflicts.length === 1 ? "" : "s"} de identidad` : card.discrepancies.length ? " · Variantes con atributos incompatibles separadas" : "";
    const bestSummary = bestOffer
      ? `<aside class="best-summary"><span>Mejor total conocido</span><strong>${money(offerTotal(bestOffer), bestOffer.currency)}</strong><small>incluye envío</small></aside>`
      : '<aside class="best-summary best-summary-unknown"><span>Precio total</span><strong>No calculable</strong><small>envío desconocido</small></aside>';
    return `<article class="product"><div class="producthead"><div class="product-title">${image ? `<img class="product-thumb" src="${escapeHtml(image)}" alt="" loading="lazy">` : '<span class="product-thumb product-thumb-empty" aria-hidden="true">◇</span>'}<div class="product-copy"><h3>${escapeHtml(product.brand ? `${product.brand} ` : "")}${escapeHtml(title)}</h3>${model ? `<div class="product-model">Modelo: ${escapeHtml(model)}</div>` : ""}${variantDetails.length ? `<div class="product-model">${escapeHtml(variantDetails.join(" · "))}</div>` : ""}<div class="productmeta">${escapeHtml(availabilityText)} · ${escapeHtml(product.updatedAt ? new Date(product.updatedAt).toLocaleDateString("es-ES") : "Actualización no indicada")}${escapeHtml(conflictLabel)}</div></div></div><div class="product-summary">${bestSummary}<span class="counttag">${ordered.length} ${ordered.length === 1 ? "oferta" : "ofertas"}</span></div></div><div class="offers">${cards}</div></article>`;
  }).join("");
}

function setStatus(message, error = false) {
  $("status").textContent = message;
  $("status").classList.toggle("error", error);
}

function setPersistenceStatus(message, error = false) {
  const status = $("persistenceStatus");
  if (!status) return;
  status.textContent = message;
  status.classList.toggle("error", error);
}

function currentCatalogSnapshot() {
  return { offers, catalogItems, priceObservations, catalogImports, identityConflicts };
}

function enqueuePersistence(task) {
  const run = persistenceQueue.then(task, task);
  persistenceQueue = run.catch(() => {});
  return run;
}

async function persistCatalogNow() {
  try {
    const saved = await persistence.save(currentCatalogSnapshot(), { expectedRevision: catalogRevision });
    catalogRevision = saved.revision;
    catalogLoadFailed = false;
    setPersistenceStatus(`Catálogo e historial guardados en este navegador · ${new Date(saved.savedAt).toLocaleString("es-ES")}`);
    return true;
  } catch (error) {
    const isConflict = /Otra pestaña modificó el catálogo/i.test(String(error?.message ?? ""));
    const suffix = isConflict
      ? "Los cambios nuevos solo están en esta sesión (no guardados). Recarga la página para ver la versión guardada."
      : "Los cambios nuevos solo están disponibles en esta sesión (no guardados).";
    setPersistenceStatus(`No se pudo guardar en este navegador: ${formatErrorSentence(error)} ${suffix}`, true);
    return false;
  }
}

async function initializeCatalog() {
  setPersistenceStatus("Recuperando el catálogo local…");
  try {
    const snapshot = await persistence.load();
    offers = snapshot.offers;
    catalogItems = snapshot.catalogItems;
    priceObservations = snapshot.priceObservations;
    catalogImports = snapshot.catalogImports;
    identityConflicts = snapshot.identityConflicts;
    catalogRevision = snapshot.revision;
    catalogLoadFailed = false;
    render($("q").value);
    const saved = snapshot.savedAt ? ` · guardado ${new Date(snapshot.savedAt).toLocaleString("es-ES")}` : "";
    const statusMessage = snapshot.offers.length
      ? `Catálogo e historial recuperados de este navegador${saved}.`
      : hasSavedCatalogData()
        ? `Historial o metadatos recuperados de este navegador sin ofertas activas${saved}.`
        : "El almacenamiento local está preparado; el catálogo se guardará en este navegador.";
    setPersistenceStatus(statusMessage);
  } catch (error) {
    catalogLoadFailed = true;
    setPersistenceStatus(`No se pudo recuperar el catálogo local: ${formatErrorSentence(error)} Puedes seguir usando esta sesión.`, true);
  }
}

async function reportImport(result, label) {
  if (!result.offers.length && !result.rejected.length) {
    setStatus("El CSV no contiene filas de datos.", true);
    return;
  }
  catalogItems = result.catalogItems ?? catalogItems;
  priceObservations = result.priceObservations ?? priceObservations;
  catalogImports = result.catalogImports ?? catalogImports;
  identityConflicts = [...identityConflicts, ...(result.identityConflicts ?? [])];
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
  const baseMessage = `${parts.join(" · ")}. Adaptador: ${result.source}.${examples}`;
  const saved = await persistCatalogNow();
  if (saved) {
    setStatus(baseMessage, result.offers.length === 0);
  } else {
    setStatus(`${baseMessage} Cambios aplicados solo en esta sesión; no se guardaron en este navegador.`, true);
  }
}

function renderDiagnostic(report) {
  const badgeClass = report.status === "compatible" ? "" : report.status === "compatible_with_adjustments" ? "adjustments" : "incompatible";
  const fieldRows = Object.entries(report.fields).map(([field, info]) => `<li><strong>${escapeHtml(info.label)}${["title", "price"].includes(field) ? " · requerido" : ""}</strong><span>${info.present ? `${info.presentRows}/${info.totalRows} filas; columnas: ${escapeHtml(info.headers.join(", "))}` : "No detectado"}</span></li>`).join("");
  const list = (items, format) => items.length ? `<ul class="diagnostic-list">${items.slice(0, 40).map((item) => `<li>${escapeHtml(format(item))}</li>`).join("")}${items.length > 40 ? `<li>… y ${items.length - 40} más</li>` : ""}</ul>` : "<p class=\"diagnostic-list\">Ninguno.</p>";
  const errors = report.errors.map((item) => ({ ...item, text: `${item.row ? `Fila ${item.row}: ` : ""}${item.message}` }));
  const warnings = report.warnings.map((item) => ({ ...item, text: `${item.row ? `Fila ${item.row}: ` : ""}${item.message}` }));
  const adaptations = report.adaptations.map((item) => item.header ? `${item.header}: ${item.message}` : item.message);
  const delimiter = report.delimiter === "\t" ? "tabulador" : report.delimiter || "no detectado";
  const panel = $("diagnosticReport");
  panel.hidden = false;
  panel.innerHTML = `<div class="diagnostic-heading"><h3>Diagnóstico CSV</h3><span class="diagnostic-badge ${badgeClass}">${escapeHtml(report.statusLabel)}</span></div><p class="diagnostic-summary"><span>Codificación: ${escapeHtml(report.encoding)}</span><span>Delimitador: ${escapeHtml(delimiter)}</span><span>Adaptador estimado: ${escapeHtml(report.source)}</span><span>Filas de producto: ${report.rowsProcessed ?? "no determinables"}</span><span>Filas sin errores: ${report.validRows ?? "no determinables"}</span><span>Filas con errores: ${report.rowsWithErrors ?? "no determinables"}</span></p><h4>Campos detectados</h4><ul class="diagnostic-fields">${fieldRows}</ul><h4>Campos ausentes (${report.missingFields.length})</h4>${list(report.missingFields, (item) => `${item.label}${item.required ? " · requerido" : item.conditional ? " · requerido si no se infiere o indica en controles" : " · opcional"}`)}<h4>Encabezados reconocidos (${report.recognizedHeaders.length})</h4>${list(report.recognizedHeaders, (item) => `${item.name} → ${item.fields.join(", ")}`)}<h4>Encabezados desconocidos (${report.unknownHeaders.length})</h4>${list(report.unknownHeaders, (item) => item)}<h4>Errores que impiden importar esas filas (${report.errors.length})</h4>${list(errors, (item) => item.text)}<h4>Advertencias (${report.warnings.length})</h4>${list(warnings, (item) => item.text)}<h4>Adaptaciones necesarias (${report.adaptations.length})</h4>${list(adaptations, (item) => item)}<p class="diagnostic-note">Análisis local. El diagnóstico no importa ofertas, no cambia el catálogo y no muestra valores ni URLs del archivo.</p>`;
}

$("diagnosticCsv").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  try {
    renderDiagnostic(diagnoseCatalogBuffer(await file.arrayBuffer(), { format: "csv", source: $("csvSource").value || "auto", defaultCurrency: $("currencyDefault").value, storeFallback: $("storeFallback").value }));
  } catch (error) {
    renderDiagnostic({ status: "not_compatible", statusLabel: "No compatible", encoding: "no determinada", delimiter: null, source: "unknown", headers: [], recognizedHeaders: [], unknownHeaders: [], rowsProcessed: null, validRows: null, rowsWithErrors: null, fields: {}, missingFields: [], errors: [{ message: error.message }], warnings: [], adaptations: [] });
  }
  event.target.value = "";
});

$("csv").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  try {
    const buffer = await file.arrayBuffer();
    const defaultCurrency = $("currencyDefault").value;
    const storeFallback = $("storeFallback").value;
    await catalogReady;
    await enqueuePersistence(async () => {
      const result = importCatalogBuffer(buffer, {
        format: "csv",
        source: $("csvSource").value || "auto",
        existing: offers,
        existingCatalogItems: catalogItems,
        existingPriceObservations: priceObservations,
        existingCatalogImports: catalogImports,
        feedMode: "delta",
        defaultCurrency,
        storeFallback,
      });
      await reportImport(result, file.name);
    });
  } catch (error) {
    setStatus(`No se pudo importar el CSV: ${error.message}`, true);
  }
  event.target.value = "";
});

function hasSavedCatalogData() {
  return Boolean(
    catalogRevision > 0 ||
    offers.length ||
    catalogItems.length ||
    priceObservations.length ||
    catalogImports.length ||
    identityConflicts.length
  );
}

$("sampleBtn").onclick = async () => {
  await catalogReady;
  await enqueuePersistence(async () => {
    if (catalogLoadFailed) {
      setPersistenceStatus("No se puede cargar la demo porque falló la recuperación del catálogo local. Recarga la página para evitar sobrescribir datos existentes.", true);
      setStatus("No se cargó la demo para proteger el catálogo local.", true);
      return;
    }
    if (hasSavedCatalogData()) {
      const confirmed = typeof globalThis.confirm === "function"
        && globalThis.confirm("Ya hay un catálogo guardado en este navegador. ¿Quieres sustituirlo por la demo ficticia? Se perderán las ofertas y el historial actuales.");
      if (!confirmed) return;
    }
    const result = importCatalogRows(DEMO_ROWS, { source: "generic" });
    offers = result.offers;
    catalogItems = result.catalogItems;
    priceObservations = result.priceObservations;
    catalogImports = result.catalogImports;
    identityConflicts = [];
    render($("q").value);
    const saved = await persistCatalogNow();
    if (saved) {
      setStatus("Catálogo de demostración ficticio cargado y guardado en este navegador. No contiene precios ni comercios reales.");
    } else {
      setStatus("Catálogo de demostración ficticio cargado solo en esta sesión; no se pudo guardar en este navegador. No contiene precios ni comercios reales.", true);
    }
  });
};
$("clearBtn").onclick = async () => {
  await catalogReady;
  await enqueuePersistence(async () => {
    try { await persistence.clear({ expectedRevision: catalogRevision }); }
    catch (error) { setPersistenceStatus(`No se pudo vaciar el almacenamiento local: ${formatErrorSentence(error)} La copia guardada en este navegador no se modificó.`, true); return; }
    offers = []; catalogItems = []; priceObservations = []; catalogImports = []; identityConflicts = [];
    catalogRevision = 0;
    catalogLoadFailed = false;
    render();
    setStatus("Catálogo vacío.");
    setPersistenceStatus("Catálogo e historial eliminados de este navegador.");
  });
};
function search() {
  const query = $("q").value.trim();
  render(query);
  if (/^https?:\/\//i.test(query)) setStatus("URL detectada. La web estática no consulta tiendas ni extrae precios; busca coincidencias en el catálogo importado.");
  else setStatus(query ? "Búsqueda aplicada al catálogo importado." : "Escribe un producto o pega una URL.");
}
$("searchBtn").onclick = search;
$("q").addEventListener("keydown", (event) => { if (event.key === "Enter") search(); });
render();
