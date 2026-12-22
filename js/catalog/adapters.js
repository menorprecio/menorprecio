import { detectBuiltinCatalogProfile, getCatalogProfile, mapCatalogRecord } from "./profiles.js";
import { normalizeHeader } from "./normalize.js";

export {
  BUILTIN_CATALOG_PROFILES,
  CATALOG_PROFILES,
  CATALOG_PROFILE_FIELDS,
  CATALOG_PROFILE_FORMATS,
  CATALOG_PROFILE_MODES,
  createCatalogProfileRegistry,
  detectBuiltinCatalogProfile,
  detectCatalogProfile,
  getCatalogProfile,
  hasCatalogProfile,
  listCatalogProfiles,
  mapCatalogRecord,
  mapCatalogRecordWithRegistry,
  registerCatalogProfile,
  resolveCatalogProfile,
  validateCatalogProfile,
} from "./profiles.js";

const CSV_PROFILE_BY_SOURCE = Object.freeze({
  generic: "generico-csv",
  awin: "awin-csv",
  tradedoubler: "tradedoubler-csv",
  admitad: "admitad-csv",
});
const LEGACY_HEADER_FIELDS = Object.freeze({ sourceProductId: "productId" });

function csvProfileForSource(source) {
  if (typeof source === "string" && Object.hasOwn(CSV_PROFILE_BY_SOURCE, source)) {
    return getCatalogProfile(CSV_PROFILE_BY_SOURCE[source]);
  }
  return getCatalogProfile("generico-csv");
}

export function detectSource(headers, requested = "auto") {
  if (requested && requested !== "auto") return requested;
  return detectBuiltinCatalogProfile(headers, { format: "csv" }).source;
}

/** Returns the normalized headings recognized by the legacy field maps. */
export function recognizedCatalogHeaders(source = "generic") {
  const profile = csvProfileForSource(source);
  const headers = new Map();
  for (const [field, config] of Object.entries(profile.fields)) {
    if (field === "variantDetails") continue;
    const legacyField = LEGACY_HEADER_FIELDS[field] ?? field;
    for (const alias of config.aliases) {
      const key = normalizeHeader(alias);
      if (!headers.has(key)) headers.set(key, new Set());
      headers.get(key).add(legacyField);
    }
  }
  return new Map([...headers].map(([header, mappedFields]) => [header, [...mappedFields]]));
}

/** Legacy adapter facade backed by the versioned CSV profiles. */
export function mapCatalogRow(row, source) {
  const profile = csvProfileForSource(source);
  return { ...mapCatalogRecord(row, profile), source };
}
