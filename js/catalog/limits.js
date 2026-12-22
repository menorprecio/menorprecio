/** Conservative defaults for local multiformat catalog reads. */
export const DEFAULT_CATALOG_LIMITS = Object.freeze({
  maxBytes: 50 * 1024 * 1024,
  maxCharacters: 50 * 1024 * 1024,
  maxDepth: 64,
  maxNodes: 1_000_000,
  maxRecords: 200_000,
});

const LIMIT_KEYS = Object.keys(DEFAULT_CATALOG_LIMITS);

/** Validates caller overrides without mutating the defaults. */
export function resolveCatalogLimits(overrides = {}) {
  if (overrides === null || typeof overrides !== "object" || Array.isArray(overrides)) {
    throw new TypeError("Los límites del catálogo deben ser un objeto.");
  }
  const limits = { ...DEFAULT_CATALOG_LIMITS };
  for (const key of LIMIT_KEYS) {
    if (overrides[key] === undefined) continue;
    const value = overrides[key];
    if (!Number.isInteger(value) || value < 1) {
      throw new RangeError(`El límite ${key} debe ser un entero positivo.`);
    }
    limits[key] = value;
  }
  return Object.freeze(limits);
}
