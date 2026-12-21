import { parseCSV } from "./csv.js";
import { detectSource, mapCatalogRow } from "./adapters.js";
import { createCatalogImportDTO } from "./schema.js";
import { groupOffersByProduct, normalizeAvailability, normalizeCurrency, normalizeDate, normalizeGTIN, normalizeShipping, normalizeUrl, parseAmount, productKey } from "./normalize.js";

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

function canonicalOffer(row, source, rowNumber, defaultCurrency, storeFallback) {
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
  const offer = {
    source,
    sourceProductId: String(mapped.sourceProductId ?? "").trim(),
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
    shipping: shipping.amount,
    shippingStatus: shipping.status,
    availability: normalizeAvailability(mapped.availability),
    image,
    store,
    url,
    updatedAt: normalizeDate(mapped.updatedAt),
  };
  offer.productKey = productKey(offer);
  return { offer: errors.length ? null : offer, errors: errors.map((message) => `fila ${rowNumber}: ${message}`) };
}

export function offerIdentity(offer) {
  const store = String(offer.store ?? "").trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  if (offer.sourceProductId) return `${offer.source}|${store}|id:${offer.sourceProductId}`;
  if (offer.url) {
    const url = new URL(offer.url);
    for (const key of [...url.searchParams.keys()]) if (/^(utm_|awc$|clickref$|zanpid$)/i.test(key)) url.searchParams.delete(key);
    url.hash = "";
    url.searchParams.sort();
    return `${offer.source}|${store}|url:${url.href}`;
  }
  return `${offer.source}|${store}|${offer.productKey}`;
}

export function mergeOffers(existing, incoming) {
  const merged = new Map(existing.map((offer) => [offerIdentity(offer), offer]));
  for (const offer of incoming) merged.set(offerIdentity(offer), offer);
  return [...merged.values()];
}

export function importCatalogRows(rows, { source = "generic", existing = [], headers = [], defaultCurrency = "", storeFallback = "" } = {}) {
  if (!IMPORTER_SOURCES.includes(source)) throw new Error(`Adaptador desconocido: ${source}`);
  if (defaultCurrency && defaultCurrency !== "EUR") throw new Error("MenorPrecio solo admite EUR como moneda predeterminada.");
  const inferredHeaders = headers.length ? headers : [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const selectedSource = detectSource(inferredHeaders, source);
  const accepted = [];
  const rejected = [];
  const identities = new Map();
  let duplicates = 0;
  rows.forEach((row, index) => {
    const result = canonicalOffer(row, selectedSource, index + 2, defaultCurrency, storeFallback);
    if (!result.offer) { rejected.push(...result.errors); return; }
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
  return createCatalogImportDTO({ source: selectedSource, offers: accepted, rejected, duplicates, discrepancies: grouping.discrepancies, unresolved: grouping.unresolved });
}

export function importCatalogCSV(text, { source = "auto", existing = [], delimiter = null, defaultCurrency = "", storeFallback = "" } = {}) {
  if (!IMPORTER_SOURCES.includes(source)) throw new Error(`Adaptador desconocido: ${source}`);
  if (defaultCurrency && defaultCurrency !== "EUR") throw new Error("MenorPrecio solo admite EUR como moneda predeterminada.");
  const parsed = parseCSV(text, delimiter);
  if (!parsed.headers.length) return createCatalogImportDTO({ source: source === "auto" ? "generic" : source, delimiter: parsed.delimiter });
  return { ...importCatalogRows(parsed.rows, { source, existing, headers: parsed.headers, defaultCurrency, storeFallback }), delimiter: parsed.delimiter };
}
