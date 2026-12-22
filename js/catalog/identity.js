import { normalizeGTIN, productFacetConflicts, productKey } from "./normalize.js";

function normalizedStoreName(value) {
  return String(value ?? "").trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

function storeKeyFromNormalizedName(name) {
  return name ? `store:name:${name}` : "";
}

/** Stable exact-name key for a store. No fuzzy matching or assumed aliases are applied. */
export function canonicalStoreKey(value) {
  return storeKeyFromNormalizedName(normalizedStoreName(value));
}

/** Creates a resolver from explicitly reviewed alias-to-canonical-name pairs. */
export function createVerifiedStoreAliasResolver(aliases = []) {
  const verified = new Map();
  for (const { alias, canonicalName } of aliases) {
    const aliasName = normalizedStoreName(alias);
    const targetName = normalizedStoreName(canonicalName);
    if (!aliasName || !targetName) throw new Error("Cada alias verificado necesita alias y tienda canónica.");
    if (verified.has(aliasName) && verified.get(aliasName) !== targetName) {
      throw new Error(`El alias de tienda ${alias} apunta a más de una identidad canónica.`);
    }
    verified.set(aliasName, targetName);
  }
  return (value) => {
    const name = normalizedStoreName(value);
    return storeKeyFromNormalizedName(verified.get(name) ?? name);
  };
}

/** Product identity follows the existing validated GTIN/variant and no-GTIN rules. */
export function canonicalProductKey(product) {
  return productKey({ ...product, gtin: normalizeGTIN(product?.gtin) });
}

/**
 * Namespaces a feed's product ID by all available source dimensions.
 * JSON tuple encoding avoids collisions when values contain separators.
 */
export function canonicalCatalogItemKey({ source = "", storeKey = "", sourceProgramId = "", sourceCatalogId = "", sourceProductId = "" } = {}) {
  if (!String(sourceProductId).trim()) return "";
  const dimensions = [source, storeKey, sourceProgramId, sourceCatalogId, String(sourceProductId).trim()].map((value) => String(value ?? "").trim());
  if (!dimensions[2] || !dimensions[3]) return "";
  return `catalog-item:v1:${JSON.stringify(dimensions)}`;
}

/** Returns the known reasons a source ID would point at incompatible product identities. */
export function incompatibleProductFields(left, right) {
  const leftGTIN = normalizeGTIN(left?.gtin);
  const rightGTIN = normalizeGTIN(right?.gtin);
  const gtinConflict = leftGTIN && rightGTIN && leftGTIN !== rightGTIN ? ["gtin"] : [];
  return [...gtinConflict, ...productFacetConflicts(left, right)];
}

export const IDENTITY_CONFLICT_REASON = "conflicto de identidad con un registro anterior; se conservó la identidad anterior";

/**
 * Finds an incompatible earlier offer under the same scoped external product ID.
 * Existing catalog offers take precedence, then offers already accepted in the file.
 */
export function findIdentityConflict(offer, { existing = [], accepted = [] } = {}) {
  if (!offer?.catalogItemKey) return null;
  const previous = existing.find((candidate) => candidate.catalogItemKey === offer.catalogItemKey)
    || accepted.find((candidate) => candidate.catalogItemKey === offer.catalogItemKey);
  if (!previous) return null;
  const fields = incompatibleProductFields(previous, offer);
  return fields.length ? { previous, fields, reason: IDENTITY_CONFLICT_REASON } : null;
}

/** Offer merge identity. Existing source/URL/product fallbacks remain in place. */
export function canonicalOfferIdentity(offer) {
  const storeKey = offer.storeKey || canonicalStoreKey(offer.store);
  if (String(offer.sourceProductId ?? "").trim()) {
    const catalogItemKey = offer.catalogItemKey || canonicalCatalogItemKey({
      source: offer.source,
      storeKey,
      sourceProgramId: offer.sourceProgramId,
      sourceCatalogId: offer.sourceCatalogId,
      sourceProductId: offer.sourceProductId,
    });
    if (catalogItemKey.startsWith("catalog-item:v1:")) return catalogItemKey;
  }
  if (offer.url) {
    const url = new URL(offer.url);
    for (const key of [...url.searchParams.keys()]) if (/^(utm_|awc$|clickref$|zanpid$)/i.test(key)) url.searchParams.delete(key);
    url.hash = "";
    url.searchParams.sort();
    return `${offer.source}|${storeKey}|url:${url.href}`;
  }
  return `${offer.source}|${storeKey}|${canonicalProductKey(offer)}`;
}
