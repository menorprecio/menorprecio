import { canonicalCatalogItemKey, canonicalProductKey, canonicalStoreKey } from "./identity.js";
import { inferCurrency, normalizeAvailability, normalizeCurrency, normalizeDate, normalizeGTIN, normalizeShipping, normalizeUrl, parseAmount, shippingCurrencyIssue } from "./normalize.js";

/**
 * Shared validation for mapped records. The importer and the multiformat
 * diagnostic both call this function so rejection reasons cannot drift apart.
 */
export function validateMappedRecord(mapped, { defaultCurrency = "", storeFallback = "" } = {}) {
  const errors = [];
  const price = parseAmount(mapped.price);
  const declaredCurrency = mapped.currency ? normalizeCurrency(mapped.currency) : null;
  const priceCurrency = inferCurrency(mapped.price);
  const inferredCurrency = priceCurrency === "?" ? null : priceCurrency || (defaultCurrency ? normalizeCurrency(defaultCurrency) : null);
  const currency = declaredCurrency || inferredCurrency;
  const store = String(mapped.store || storeFallback || "").trim();
  const shippingIssue = shippingCurrencyIssue(mapped.shipping, currency);
  if (declaredCurrency === null && mapped.currency) errors.push("la moneda declarada no es válida");
  else if (currency !== "EUR") errors.push(currency ? `la moneda ${currency} no está admitida; solo se acepta EUR` : "la moneda no se puede identificar; solo se acepta EUR");
  if (priceCurrency && priceCurrency !== "?" && currency && priceCurrency !== currency) errors.push("la moneda del precio no coincide con la moneda declarada");
  if (priceCurrency === "?" && currency === "EUR") errors.push("el símbolo de moneda del precio no es compatible con EUR");
  if (shippingIssue === "mismatch") errors.push("la moneda del envío no coincide con la moneda del precio");
  if (shippingIssue === "ambiguous_symbol") errors.push("el símbolo de moneda del envío no es compatible con EUR");
  if (!mapped.title) errors.push("falta el nombre del producto");
  if (!store) errors.push("falta la tienda");
  if (price === null || price < 0) errors.push("el precio no es un importe válido");
  return { errors, price, currency, store };
}

/**
 * Builds the canonical offer shared by imports and diagnostics. Both callers use
 * the same normalization and identity keys; this function never persists state.
 */
export function canonicalMappedOffer(mapped, {
  source = "generic",
  defaultCurrency = "",
  storeFallback = "",
  sourceProgramId = "",
  sourceCatalogId = "",
  storeResolver = canonicalStoreKey,
} = {}) {
  const { errors, price, currency, store } = validateMappedRecord(mapped, { defaultCurrency, storeFallback });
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
  return { offer: errors.length ? null : offer, errors };
}
