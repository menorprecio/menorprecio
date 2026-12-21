import { groupOffersByProduct, offerTotal, sortOffersByTotal } from "./normalize.js";
import { offersWithActiveCatalogSupport } from "./reconciliation.js";

function offerFromCurrentObservation(offer, item, observation) {
  if (!observation) return { ...offer, catalogItemStatus: item?.status ?? offer.catalogItemStatus ?? "active" };
  const quote = observation.shippingQuotes?.[0] ?? null;
  const conditional = Boolean(quote?.isConditional);
  return {
    ...offer,
    catalogItemId: item.catalogItemId,
    currentObservationId: item.currentObservationId,
    catalogItemStatus: item.status ?? "active",
    price: observation.productPrice,
    currency: observation.currency,
    availability: observation.availability,
    updatedAt: observation.sourceUpdatedAt || offer.updatedAt || null,
    observedAt: observation.observedAt,
    shippingQuoteAmount: conditional ? null : quote?.amount ?? null,
    shipping: conditional ? null : quote?.amount ?? null,
    shippingStatus: quote?.status ?? "unknown",
    shippingDestination: quote?.destination ?? null,
    shippingMethod: quote?.deliveryMethod ?? null,
    shippingMinimumPurchaseAmount: quote?.minimumPurchaseAmount ?? null,
    shippingConditional: conditional,
  };
}

/** Projects canonical catalog state into grouped cards without mutating its entities. */
export function projectCatalogView({ offers = [], catalogItems = [], priceObservations = [], identityConflicts = [] } = {}) {
  // Old snapshots may contain item references without the newer canonical arrays.
  const visibleOffers = catalogItems.length ? offersWithActiveCatalogSupport(offers, catalogItems) : offers;
  const itemsById = new Map(catalogItems.map((item) => [item.catalogItemId, item]));
  const observationsById = new Map(priceObservations.map((observation) => [observation.observationId, observation]));
  const projectedOffers = visibleOffers.map((offer) => {
    const item = offer.catalogItemId ? itemsById.get(offer.catalogItemId) : null;
    const observation = item?.currentObservationId ? observationsById.get(item.currentObservationId) : null;
    return offerFromCurrentObservation(offer, item, observation);
  });
  const grouping = groupOffersByProduct(projectedOffers);
  const productCards = grouping.groups.map((group) => {
    const orderedOffers = sortOffersByTotal(group.offers);
    const bestByCurrency = new Map();
    for (const offer of orderedOffers) if (offerTotal(offer) !== null && !bestByCurrency.has(offer.currency)) bestByCurrency.set(offer.currency, offer);
    const bestOffer = bestByCurrency.values().next().value ?? null;
    const groupKeys = new Set(group.offers.map((offer) => offer.catalogItemKey).filter(Boolean));
    const conflicts = identityConflicts.filter((conflict) => groupKeys.has(conflict.catalogItemKey));
    return {
      key: group.key,
      ambiguous: Boolean(group.ambiguous),
      product: group.offers[0],
      offers: orderedOffers,
      bestOffer,
      bestByCurrency,
      conflicts,
      discrepancies: grouping.discrepancies.filter((entry) => group.offers.includes(entry.left) || group.offers.includes(entry.right)),
    };
  });
  return {
    products: productCards,
    offers: projectedOffers,
    discrepancies: grouping.discrepancies,
    unresolved: grouping.unresolved,
    counts: {
      products: productCards.length,
      offers: projectedOffers.length,
      stores: new Set(projectedOffers.map((offer) => offer.storeKey || offer.store)).size,
    },
  };
}
