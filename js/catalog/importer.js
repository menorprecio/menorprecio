import { parseCSV } from "./csv.js";
import { detectSource, mapCatalogRow } from "./adapters.js";
import { createCatalogImportDTO } from "./schema.js";
import { canonicalCatalogItemKey, canonicalOfferIdentity, canonicalProductKey, canonicalStoreKey, createVerifiedStoreAliasResolver, incompatibleProductFields } from "./identity.js";
import { recordCatalogObservations } from "./history.js";
import { createCatalogImportId, FEED_MODES, reconcileCatalog } from "./reconciliation.js";
import { groupOffersByProduct, normalizeAvailability, normalizeCurrency, normalizeDate, normalizeGTIN, normalizeShipping, normalizeUrl, parseAmount } from "./normalize.js";

export const IMPORTER_SOURCES = Object.freeze(["auto", "generic", "awin", "tradedoubler", "admitad"]);

function inferCurrencyFromPrice(value) {
  const text = String(value ?? "");
  const code = text.match(/^\s*([A-Z]{3})(?=[\s$£€¥]*[\d.,])|[\d.,]\s*([A-Z]{3})\s*$/i);
  if (code) return (code[1] || code[2]).toUpperCase();
  if (text.includes("€")) return "EUR";
  if (text.includes("£")) return "GBP";
  if (text.includes("$") || text.includes("¥")) return "?";
  return "";
}

function canonicalOffer(row, source, rowNumber, defaultCurrency, storeFallback, sourceProgramId, sourceCatalogId, storeResolver) {
  const mapped = mapCatalogRow(row, source);
  const errors = [];
  const price = parseAmount(mapped.price);
  const declaredCurrency = mapped.currency ? normalizeCurrency(mapped.currency) : null;
  const priceCurrency = inferCurrencyFromPrice(mapped.price);
  const inferredCurrency = priceCurrency === "?" ? null : priceCurrency ? normalizeCurrency(priceCurrency) : defaultCurrency ? normalizeCurrency(defaultCurrency) : null;
  const currency = declaredCurrency || inferredCurrency;
  const store = String(mapped.store || storeFallback || "").trim();
  const shippingCurrency = inferCurrencyFromPrice(mapped.shipping);
  if (declaredCurrency === null && mapped.currency) errors.push("la moneda declarada no es válida");
  else if (currency !== "EUR") errors.push(currency ? `la moneda ${currency} no está admitida; solo se acepta EUR` : "la moneda no se puede identificar; solo se acepta EUR");
  if (priceCurrency && priceCurrency !== "?" && currency && priceCurrency !== currency) errors.push("la moneda del precio no coincide con la moneda declarada");
  if (priceCurrency === "?" && currency === "EUR") errors.push("el símbolo de moneda del precio no es compatible con EUR");
  if (shippingCurrency && shippingCurrency !== "?" && currency && shippingCurrency !== currency) errors.push("la moneda del envío no coincide con la moneda del precio");
  if (shippingCurrency === "?" && currency === "EUR") errors.push("el símbolo de moneda del envío no es compatible con EUR");
  if (!mapped.title) errors.push("falta el nombre del producto");
  if (!store) errors.push("falta la tienda");
  if (price === null || price < 0) errors.push("el precio no es un importe válido");
  const url = normalizeUrl(mapped.url);
  const image = normalizeUrl(mapped.image);
  const shipping = normalizeShipping(mapped.shipping);
  const shippingDestination = String(mapped.shippingDestination ?? "").trim();
  const shippingMethod = String(mapped.shippingMethod ?? "").trim();
  const shippingMinimumRaw = String(mapped.shippingMinimumPurchase ?? "").trim();
  const shippingMinimumPurchaseAmount = shippingMinimumRaw ? parseAmount(shippingMinimumRaw) : null;
  const shippingConditional = Boolean(shippingDestination || shippingMethod || shippingMinimumRaw);
  const offer = {
    source,
    sourceProductId: String(mapped.sourceProductId ?? "").trim(),
    sourceProgramId: String(sourceProgramId ?? "").trim(),
    sourceCatalogId: String(sourceCatalogId ?? "").trim(),
    title: mapped.title,
    brand: mapped.brand,
    model: mapped.model,
    gtin: normalizeGTIN(mapped.gtin),
    variant: mapped.variant,
    variantDetails: mapped.variantDetails,
    capacity: mapped.capacity,
    color: mapped.color,
    price,
    currency,
    shipping: shippingConditional ? null : shipping.amount,
    shippingQuoteAmount: shipping.amount,
    shippingStatus: shippingConditional ? "conditional" : shipping.status,
    shippingDestination: shippingDestination || null,
    shippingMethod: shippingMethod || null,
    shippingMinimumPurchaseAmount: shippingMinimumPurchaseAmount !== null && shippingMinimumPurchaseAmount >= 0 ? shippingMinimumPurchaseAmount : null,
    shippingConditional,
    availability: normalizeAvailability(mapped.availability),
    image,
    store,
    storeKey: storeResolver(store),
    url,
    updatedAt: normalizeDate(mapped.updatedAt),
  };
  offer.productKey = canonicalProductKey(offer);
  offer.catalogItemKey = canonicalCatalogItemKey({
    source: offer.source,
    storeKey: offer.storeKey,
    sourceProgramId: offer.sourceProgramId,
    sourceCatalogId: offer.sourceCatalogId,
    sourceProductId: offer.sourceProductId,
  });
  offer.catalogItemIdentityStatus = !offer.sourceProductId ? "unavailable" : offer.catalogItemKey ? "resolved" : "provisional";
  return { offer: errors.length ? null : offer, errors: errors.map((message) => `fila ${rowNumber}: ${message}`) };
}

export function offerIdentity(offer) {
  return canonicalOfferIdentity(offer);
}

export function mergeOffers(existing, incoming) {
  const merged = new Map(existing.map((offer) => [offerIdentity(offer), offer]));
  for (const offer of incoming) merged.set(offerIdentity(offer), offer);
  return [...merged.values()];
}

export function importCatalogRows(rows, { source = "generic", existing = [], headers = [], defaultCurrency = "", storeFallback = "", sourceProgramId = "", sourceCatalogId = "", verifiedStoreAliases = [], existingCatalogItems = [], existingPriceObservations = [], existingCatalogImports = [], observedAt = new Date().toISOString(), observationIdFactory, feedMode = "delta", deletions = [], snapshotIntegrity = {}, catalogImportId = createCatalogImportId(), importStartedAt = new Date().toISOString(), importCompletedAt = new Date().toISOString() } = {}) {
  if (!IMPORTER_SOURCES.includes(source)) throw new Error(`Adaptador desconocido: ${source}`);
  if (!FEED_MODES.includes(feedMode)) throw new Error(`Modo de feed desconocido: ${feedMode}`);
  if (defaultCurrency && defaultCurrency !== "EUR") throw new Error("MenorPrecio solo admite EUR como moneda predeterminada.");
  const inferredHeaders = headers.length ? headers : [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const selectedSource = detectSource(inferredHeaders, source);
  const storeResolver = createVerifiedStoreAliasResolver(verifiedStoreAliases);
  const accepted = [];
  const rejected = [];
  const identityConflicts = [];
  const identities = new Map();
  let duplicates = 0;
  rows.forEach((row, index) => {
    const result = canonicalOffer(row, selectedSource, index + 2, defaultCurrency, storeFallback, sourceProgramId, sourceCatalogId, storeResolver);
    if (!result.offer) { rejected.push(...result.errors); return; }
    const persistentMatch = result.offer.catalogItemKey && existing.find((offer) => offer.catalogItemKey === result.offer.catalogItemKey);
    const previous = persistentMatch || (result.offer.catalogItemKey && accepted.find((offer) => offer.catalogItemKey === result.offer.catalogItemKey));
    if (previous) {
      const fields = incompatibleProductFields(previous, result.offer);
      if (fields.length) {
        identityConflicts.push({ source: selectedSource, catalogItemKey: result.offer.catalogItemKey, sourceProductId: result.offer.sourceProductId, fields, previous, incoming: result.offer });
        rejected.push(`fila ${index + 2}: conflicto de identidad para el ID externo ${result.offer.sourceProductId}; se conservó la identidad anterior`);
        return;
      }
    }
    const identity = offerIdentity(result.offer);
    if (identities.has(identity)) {
      duplicates += 1;
      accepted[identities.get(identity)] = result.offer;
      return;
    }
    identities.set(identity, accepted.length);
    accepted.push(result.offer);
  });
  const previous = new Set(existing.map(offerIdentity));
  duplicates += accepted.filter((offer) => previous.has(offerIdentity(offer))).length;
  const grouping = groupOffersByProduct([...existing, ...accepted]);
  const history = recordCatalogObservations(accepted, { existingCatalogItems, existingPriceObservations, existingOffers: existing, observedAt, importId: catalogImportId, observationIdFactory });
  const baselineItems = existingCatalogItems.length ? existingCatalogItems : history.catalogItems.filter((item) => item.firstSeenImportId !== catalogImportId);
  const lifecycle = reconcileCatalog({
    feedMode,
    scope: { source: selectedSource, sourceProgramId, sourceCatalogId },
    catalogItems: history.catalogItems,
    existingCatalogItems: baselineItems,
    acceptedOffers: history.offers,
    deletions,
    rejected,
    rowsProcessed: rows.length,
    snapshotIntegrity,
    importId: catalogImportId,
    startedAt: importStartedAt,
    completedAt: importCompletedAt,
    priorCatalogImports: existingCatalogImports,
  });
  return createCatalogImportDTO({ source: selectedSource, offers: history.offers, rejected, duplicates, discrepancies: grouping.discrepancies, unresolved: grouping.unresolved, identityConflicts, catalogItems: lifecycle.catalogItems, priceObservations: history.priceObservations, newObservations: history.newObservations, catalogImports: lifecycle.catalogImports, importRecord: lifecycle.importRecord, reconciliation: lifecycle.reconciliation });
}

export function importCatalogCSV(text, { source = "auto", existing = [], delimiter = null, defaultCurrency = "", storeFallback = "", sourceProgramId = "", sourceCatalogId = "", verifiedStoreAliases = [], existingCatalogItems = [], existingPriceObservations = [], existingCatalogImports = [], observedAt = new Date().toISOString(), observationIdFactory, feedMode = "delta", deletions = [], snapshotIntegrity = {}, catalogImportId = createCatalogImportId(), importStartedAt = new Date().toISOString(), importCompletedAt = new Date().toISOString() } = {}) {
  if (!IMPORTER_SOURCES.includes(source)) throw new Error(`Adaptador desconocido: ${source}`);
  if (!FEED_MODES.includes(feedMode)) throw new Error(`Modo de feed desconocido: ${feedMode}`);
  if (defaultCurrency && defaultCurrency !== "EUR") throw new Error("MenorPrecio solo admite EUR como moneda predeterminada.");
  const parsed = parseCSV(text, delimiter);
  return { ...importCatalogRows(parsed.rows, { source, existing, headers: parsed.headers, defaultCurrency, storeFallback, sourceProgramId, sourceCatalogId, verifiedStoreAliases, existingCatalogItems, existingPriceObservations, existingCatalogImports, observedAt, observationIdFactory, feedMode, deletions, snapshotIntegrity, catalogImportId, importStartedAt, importCompletedAt }), delimiter: parsed.delimiter };
}
