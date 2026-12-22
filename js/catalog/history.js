import { normalizeDate, normalizeShipping, parseAmount } from "./normalize.js";
import { canonicalOfferIdentity } from "./identity.js";

export const HISTORY_SCHEMA_VERSION = 1;

/**
 * @typedef {object} ShippingQuote
 * @property {1} schemaVersion
 * @property {string} shippingQuoteId
 * @property {?number} amount
 * @property {string} currency
 * @property {"unknown"|"free"|"paid"} status
 * @property {?string} destination
 * @property {?string} deliveryMethod
 * @property {?number} minimumPurchaseAmount
 * @property {boolean} isConditional
 */

/**
 * @typedef {object} PriceObservation
 * @property {1} schemaVersion
 * @property {string} observationId
 * @property {string} catalogItemId
 * @property {?string} observedAt
 * @property {?string} sourceUpdatedAt
 * @property {string} source
 * @property {string} sourceProductId
 * @property {string} importId
 * @property {number} productPrice
 * @property {string} currency
 * @property {string} availability
 * @property {ShippingQuote[]} shippingQuotes
 */

/**
 * @typedef {object} CatalogItem
 * @property {1} schemaVersion
 * @property {string} catalogItemId
 * @property {string} catalogItemKey
 * @property {string} productKey
 * @property {string} storeKey
 * @property {string} source
 * @property {string} sourceProgramId
 * @property {string} sourceCatalogId
 * @property {string} sourceProductId
 * @property {"active"|"inactive"} status
 * @property {string} firstSeenImportId
 * @property {string} lastSeenImportId
 * @property {?string} retiredAt
 * @property {?string} retiredByImportId
 * @property {?string} retirementReason
 * @property {string} currentObservationId
 */

let observationSequence = 0;

export function createObservationId() {
  if (globalThis.crypto?.randomUUID) return `price-observation:${globalThis.crypto.randomUUID()}`;
  observationSequence += 1;
  return `price-observation:${Date.now().toString(36)}:${observationSequence.toString(36)}:${Math.random().toString(36).slice(2)}`;
}

function normalizedCondition(value) {
  const text = String(value ?? "").trim();
  return text || null;
}

/** Creates an immutable shipping quote. A missing amount remains unknown. */
export function createShippingQuote({ shippingQuoteId, amount = null, currency = "EUR", destination = null, deliveryMethod = null, minimumPurchaseAmount = null, isConditional = false } = {}) {
  const amountText = typeof amount === "string" ? amount.trim() : amount;
  const minimumText = typeof minimumPurchaseAmount === "string" ? minimumPurchaseAmount.trim() : minimumPurchaseAmount;
  const normalizedDestination = normalizedCondition(destination);
  const normalizedMethod = normalizedCondition(deliveryMethod);
  const parsedAmount = amountText === null || amountText === undefined || amountText === "" ? null : parseAmount(amountText);
  const validAmount = parsedAmount !== null && Number.isFinite(parsedAmount) && parsedAmount >= 0 ? parsedAmount : null;
  const minimum = minimumText === null || minimumText === undefined || minimumText === "" ? null : parseAmount(minimumText);
  const validMinimum = minimum !== null && Number.isFinite(minimum) && minimum >= 0 ? minimum : null;
  return Object.freeze({
    schemaVersion: HISTORY_SCHEMA_VERSION,
    shippingQuoteId,
    amount: validAmount,
    currency,
    status: validAmount === null ? "unknown" : validAmount === 0 ? "free" : "paid",
    destination: normalizedDestination,
    deliveryMethod: normalizedMethod,
    minimumPurchaseAmount: validMinimum,
    isConditional: Boolean(isConditional || normalizedDestination || normalizedMethod || minimumText !== null && minimumText !== undefined && minimumText !== ""),
  });
}

export function createPriceObservation({ observationId, catalogItemId, offer, observedAt = null, importId = "" }) {
  const normalizedObservedAt = observedAt ? normalizeDate(observedAt) : null;
  if (observedAt && !normalizedObservedAt) throw new Error("La fecha de observación no es válida.");
  const quote = createShippingQuote({
    shippingQuoteId: `${observationId}:shipping:0`,
    amount: offer.shippingQuoteAmount ?? offer.shipping,
    currency: offer.currency,
    destination: offer.shippingDestination,
    deliveryMethod: offer.shippingMethod,
    minimumPurchaseAmount: offer.shippingMinimumPurchaseAmount,
    isConditional: offer.shippingConditional,
  });
  return Object.freeze({
    schemaVersion: HISTORY_SCHEMA_VERSION,
    observationId,
    catalogItemId,
    observedAt: normalizedObservedAt,
    sourceUpdatedAt: offer.updatedAt || null,
    source: offer.source,
    sourceProductId: offer.sourceProductId,
    importId,
    productPrice: offer.price,
    currency: offer.currency,
    availability: offer.availability,
    shippingQuotes: Object.freeze([quote]),
  });
}

/** Stable canonical item ID for an offer before or after observations are recorded. */
export function catalogItemIdForOffer(offer) {
  return offer.catalogItemKey || `catalog-offer:v1:${canonicalOfferIdentity(offer)}`;
}

function newerObservation(incoming, current) {
  const incomingSourceDate = incoming.sourceUpdatedAt ? Date.parse(incoming.sourceUpdatedAt) : null;
  const currentSourceDate = current.sourceUpdatedAt ? Date.parse(current.sourceUpdatedAt) : null;
  if (incomingSourceDate !== null && currentSourceDate !== null && incomingSourceDate !== currentSourceDate) return incomingSourceDate > currentSourceDate;
  if (incomingSourceDate !== null && currentSourceDate === null) return true;
  if (incomingSourceDate === null && currentSourceDate !== null) return false;
  const incomingObservedDate = incoming.observedAt ? Date.parse(incoming.observedAt) : null;
  const currentObservedDate = current.observedAt ? Date.parse(current.observedAt) : null;
  if (incomingObservedDate === null) return false;
  if (currentObservedDate === null) return true;
  return incomingObservedDate >= currentObservedDate;
}

function offerFromCurrentObservation(offer, item, observation) {
  const quote = observation.shippingQuotes[0] ?? null;
  const hasConditions = Boolean(quote?.isConditional);
  return {
    ...offer,
    catalogItemId: item.catalogItemId,
    currentObservationId: item.currentObservationId,
    catalogItemStatus: item.status || "active",
    firstSeenImportId: item.firstSeenImportId || "",
    lastSeenImportId: item.lastSeenImportId || "",
    observedAt: observation.observedAt,
    price: observation.productPrice,
    currency: observation.currency,
    availability: observation.availability,
    shippingQuoteAmount: quote?.amount ?? null,
    shippingDestination: quote?.destination ?? null,
    shippingMethod: quote?.deliveryMethod ?? null,
    shippingMinimumPurchaseAmount: quote?.minimumPurchaseAmount ?? null,
    shipping: hasConditions ? null : quote?.amount ?? null,
    shippingStatus: hasConditions ? "conditional" : quote?.status ?? "unknown",
    updatedAt: observation.sourceUpdatedAt || "",
  };
}

/**
 * Appends immutable observations and advances each CatalogItem pointer only when
 * the incoming snapshot is demonstrably newer than the current observation.
 */
export function recordCatalogObservations(offers, {
  existingCatalogItems = [],
  existingPriceObservations = [],
  existingOffers = [],
  observedAt = new Date().toISOString(),
  importId = "",
  observationIdFactory = createObservationId,
} = {}) {
  const observationById = new Map(existingPriceObservations.map((observation) => [observation.observationId, observation]));
  const itemById = new Map(existingCatalogItems.map((item) => [item.catalogItemId, item]));

  for (const offer of existingOffers) {
    if (!offer.currentObservationId) continue;
    const catalogItemId = catalogItemIdForOffer(offer);
    if (!itemById.has(catalogItemId)) {
      if (!observationById.has(offer.currentObservationId)) {
        observationById.set(offer.currentObservationId, createPriceObservation({
          observationId: offer.currentObservationId,
          catalogItemId,
          offer,
          observedAt: offer.observedAt || null,
          importId: offer.lastSeenImportId || "",
        }));
      }
      itemById.set(catalogItemId, Object.freeze({
        schemaVersion: HISTORY_SCHEMA_VERSION,
        catalogItemId,
        catalogItemKey: offer.catalogItemKey || "",
        productKey: offer.productKey,
        storeKey: offer.storeKey,
        source: offer.source,
        sourceProgramId: offer.sourceProgramId || "",
        sourceCatalogId: offer.sourceCatalogId || "",
        sourceProductId: offer.sourceProductId || "",
        status: "active",
        firstSeenImportId: offer.firstSeenImportId || offer.lastSeenImportId || "",
        lastSeenImportId: offer.lastSeenImportId || "",
        retiredAt: null,
        retiredByImportId: null,
        retirementReason: null,
        currentObservationId: offer.currentObservationId,
      }));
    }
  }

  const appended = [];
  const currentOffers = offers.map((offer) => {
    const catalogItemId = catalogItemIdForOffer(offer);
    let item = itemById.get(catalogItemId);
    let currentObservation = item ? observationById.get(item.currentObservationId) : null;
    const observationId = observationIdFactory();
    if (typeof observationId !== "string" || !observationId || observationById.has(observationId)) {
      throw new Error("El generador produjo un ID de observación vacío o repetido.");
    }
    const observation = createPriceObservation({ observationId, catalogItemId, offer, observedAt, importId });
    observationById.set(observation.observationId, observation);
    appended.push(observation);

    const currentObservationId = !item || !currentObservation || newerObservation(observation, currentObservation)
      ? observation.observationId
      : item.currentObservationId;
    if (currentObservationId === observation.observationId) currentObservation = observation;
    item = Object.freeze({
      ...(item ?? {}),
      schemaVersion: HISTORY_SCHEMA_VERSION,
      catalogItemId,
      catalogItemKey: offer.catalogItemKey || "",
      productKey: offer.productKey,
      storeKey: offer.storeKey,
      source: offer.source,
      sourceProgramId: offer.sourceProgramId || "",
      sourceCatalogId: offer.sourceCatalogId || "",
      sourceProductId: offer.sourceProductId || "",
      status: "active",
      firstSeenImportId: item?.firstSeenImportId || importId,
      lastSeenImportId: importId,
      retiredAt: null,
      retiredByImportId: null,
      retirementReason: null,
      currentObservationId,
    });
    itemById.set(catalogItemId, item);
    return offerFromCurrentObservation(offer, item, currentObservation);
  });

  return {
    offers: currentOffers,
    catalogItems: Object.freeze([...itemById.values()]),
    priceObservations: Object.freeze([...observationById.values()]),
    newObservations: Object.freeze(appended),
  };
}

/** Converts imported flat shipping values to the shipping model without implying a free cost. */
export function shippingQuoteForOffer(offer, shippingQuoteId = "shipping-quote") {
  const normalized = normalizeShipping(offer.shippingQuoteAmount ?? offer.shipping);
  return createShippingQuote({
    shippingQuoteId,
    amount: normalized.amount,
    currency: offer.currency,
    destination: offer.shippingDestination,
    deliveryMethod: offer.shippingMethod,
    minimumPurchaseAmount: offer.shippingMinimumPurchaseAmount,
    isConditional: offer.shippingConditional,
  });
}
