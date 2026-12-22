import { parseCSV } from "./csv.js";
import { detectSource, mapCatalogRow } from "./adapters.js";
import { mapCatalogBuffer, mapCatalogText, profileMetadata } from "./engine.js";
import { createCatalogImportDTO } from "./schema.js";
import { canonicalOfferIdentity, createVerifiedStoreAliasResolver, findIdentityConflict } from "./identity.js";
import { catalogItemIdForOffer, recordCatalogObservations } from "./history.js";
import { createCatalogImportId, FEED_MODES, reconcileCatalog } from "./reconciliation.js";
import { groupOffersByProduct } from "./normalize.js";
import { canonicalMappedOffer } from "./validation.js";

export const IMPORTER_SOURCES = Object.freeze(["auto", "generic", "awin", "tradedoubler", "admitad"]);

export function offerIdentity(offer) {
  return canonicalOfferIdentity(offer);
}

export function mergeOffers(existing, incoming) {
  const merged = new Map(existing.map((offer) => [offerIdentity(offer), offer]));
  for (const offer of incoming) merged.set(offerIdentity(offer), offer);
  return [...merged.values()];
}

/**
 * Canonical import core for records already mapped to the normalized field contract.
 * A blocked full_snapshot is an atomic no-op for offers, observations and CatalogItems;
 * it still returns the blocked import record and rejection details.
 */
export function importMappedRecords(mappedRecords, { source = "generic", headers = [], existing = [], defaultCurrency = "", storeFallback = "", sourceProgramId = "", sourceCatalogId = "", verifiedStoreAliases = [], existingCatalogItems = [], existingPriceObservations = [], existingCatalogImports = [], observedAt = new Date().toISOString(), observationIdFactory, feedMode = "delta", deletions = [], snapshotIntegrity = {}, catalogImportId = createCatalogImportId(), importStartedAt = new Date().toISOString(), importCompletedAt = new Date().toISOString(), delimiter = null, format = undefined, profile = undefined } = {}) {
  if (!IMPORTER_SOURCES.includes(source)) throw new Error(`Adaptador desconocido: ${source}`);
  if (!FEED_MODES.includes(feedMode)) throw new Error(`Modo de feed desconocido: ${feedMode}`);
  if (defaultCurrency && defaultCurrency !== "EUR") throw new Error("MenorPrecio solo admite EUR como moneda predeterminada.");
  if (!Array.isArray(mappedRecords)) throw new TypeError("Los registros mapeados deben ser una lista.");
  const selectedSource = source === "auto" ? detectSource(headers, "auto") : source;
  const storeResolver = createVerifiedStoreAliasResolver(verifiedStoreAliases);
  const accepted = [];
  const rejected = [];
  const identityConflicts = [];
  const identities = new Map();
  let duplicates = 0;
  mappedRecords.forEach((mapped, index) => {
    const rowNumber = index + 2;
    const prepared = canonicalMappedOffer(mapped, {
      source: selectedSource,
      defaultCurrency,
      storeFallback,
      sourceProgramId,
      sourceCatalogId,
      storeResolver,
    });
    if (!prepared.offer) {
      rejected.push(...prepared.errors.map((message) => `fila ${rowNumber}: ${message}`));
      return;
    }
    const conflict = findIdentityConflict(prepared.offer, { existing, accepted });
    if (conflict) {
      identityConflicts.push({
        source: selectedSource,
        catalogItemKey: prepared.offer.catalogItemKey,
        sourceProductId: prepared.offer.sourceProductId,
        fields: conflict.fields,
        previous: conflict.previous,
        incoming: prepared.offer,
      });
      rejected.push(`fila ${rowNumber}: ${conflict.reason}`);
      return;
    }
    const identity = offerIdentity(prepared.offer);
    if (identities.has(identity)) {
      duplicates += 1;
      accepted[identities.get(identity)] = prepared.offer;
      return;
    }
    identities.set(identity, accepted.length);
    accepted.push(prepared.offer);
  });
  const previous = new Set(existing.map(offerIdentity));
  duplicates += accepted.filter((offer) => previous.has(offerIdentity(offer))).length;
  const grouping = groupOffersByProduct([...existing, ...accepted]);
  let baselineItems = existingCatalogItems;

  if (feedMode === "full_snapshot") {
    // Reconstruct only pre-existing state; this never calls observationIdFactory.
    const baselineHistory = recordCatalogObservations([], {
      existingCatalogItems,
      existingPriceObservations,
      existingOffers: existing,
      observedAt,
      importId: catalogImportId,
      observationIdFactory,
    });
    baselineItems = existingCatalogItems.length
      ? existingCatalogItems
      : baselineHistory.catalogItems.filter((item) => item.firstSeenImportId !== catalogImportId);
    const preflight = reconcileCatalog({
      feedMode,
      scope: { source: selectedSource, sourceProgramId, sourceCatalogId },
      catalogItems: baselineItems,
      existingCatalogItems: baselineItems,
      acceptedOffers: accepted.map((offer) => ({ ...offer, catalogItemId: catalogItemIdForOffer(offer) })),
      deletions,
      rejected,
      rowsProcessed: mappedRecords.length,
      snapshotIntegrity,
      importId: catalogImportId,
      startedAt: importStartedAt,
      completedAt: importCompletedAt,
      priorCatalogImports: existingCatalogImports,
    });
    if (preflight.reconciliation.status === "blocked") {
      // A blocked full snapshot is a strict no-op for offers, observations and CatalogItems:
      // consumers cannot merge partial updates or retirements from an invalid snapshot.
      return createCatalogImportDTO({
        source: selectedSource,
        offers: [],
        rejected,
        duplicates,
        discrepancies: grouping.discrepancies,
        unresolved: grouping.unresolved,
        identityConflicts,
        catalogItems: baselineHistory.catalogItems,
        priceObservations: baselineHistory.priceObservations,
        newObservations: [],
        catalogImports: preflight.catalogImports,
        importRecord: preflight.importRecord,
        reconciliation: preflight.reconciliation,
        delimiter,
        format,
        profile,
      });
    }
  }

  const history = recordCatalogObservations(accepted, { existingCatalogItems, existingPriceObservations, existingOffers: existing, observedAt, importId: catalogImportId, observationIdFactory });
  const lifecycle = reconcileCatalog({
    feedMode,
    scope: { source: selectedSource, sourceProgramId, sourceCatalogId },
    catalogItems: history.catalogItems,
    existingCatalogItems: baselineItems,
    acceptedOffers: history.offers,
    deletions,
    rejected,
    rowsProcessed: mappedRecords.length,
    snapshotIntegrity,
    importId: catalogImportId,
    startedAt: importStartedAt,
    completedAt: importCompletedAt,
    priorCatalogImports: existingCatalogImports,
  });
  return createCatalogImportDTO({ source: selectedSource, offers: history.offers, rejected, duplicates, discrepancies: grouping.discrepancies, unresolved: grouping.unresolved, identityConflicts, catalogItems: lifecycle.catalogItems, priceObservations: history.priceObservations, newObservations: history.newObservations, catalogImports: lifecycle.catalogImports, importRecord: lifecycle.importRecord, reconciliation: lifecycle.reconciliation, delimiter, format, profile });
}

export function importCatalogRows(rows, { source = "generic", existing = [], headers = [], defaultCurrency = "", storeFallback = "", sourceProgramId = "", sourceCatalogId = "", verifiedStoreAliases = [], existingCatalogItems = [], existingPriceObservations = [], existingCatalogImports = [], observedAt = new Date().toISOString(), observationIdFactory, feedMode = "delta", deletions = [], snapshotIntegrity = {}, catalogImportId = createCatalogImportId(), importStartedAt = new Date().toISOString(), importCompletedAt = new Date().toISOString() } = {}) {
  if (!IMPORTER_SOURCES.includes(source)) throw new Error(`Adaptador desconocido: ${source}`);
  if (!FEED_MODES.includes(feedMode)) throw new Error(`Modo de feed desconocido: ${feedMode}`);
  if (defaultCurrency && defaultCurrency !== "EUR") throw new Error("MenorPrecio solo admite EUR como moneda predeterminada.");
  const inferredHeaders = headers.length ? headers : [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const selectedSource = detectSource(inferredHeaders, source);
  const mappedRecords = rows.map((row) => mapCatalogRow(row, selectedSource));
  return importMappedRecords(mappedRecords, {
    source: selectedSource,
    existing,
    defaultCurrency,
    storeFallback,
    sourceProgramId,
    sourceCatalogId,
    verifiedStoreAliases,
    existingCatalogItems,
    existingPriceObservations,
    existingCatalogImports,
    observedAt,
    observationIdFactory,
    feedMode,
    deletions,
    snapshotIntegrity,
    catalogImportId,
    importStartedAt,
    importCompletedAt,
  });
}

export function importCatalogCSV(text, { source = "auto", existing = [], delimiter = null, defaultCurrency = "", storeFallback = "", sourceProgramId = "", sourceCatalogId = "", verifiedStoreAliases = [], existingCatalogItems = [], existingPriceObservations = [], existingCatalogImports = [], observedAt = new Date().toISOString(), observationIdFactory, feedMode = "delta", deletions = [], snapshotIntegrity = {}, catalogImportId = createCatalogImportId(), importStartedAt = new Date().toISOString(), importCompletedAt = new Date().toISOString() } = {}) {
  if (!IMPORTER_SOURCES.includes(source)) throw new Error(`Adaptador desconocido: ${source}`);
  if (!FEED_MODES.includes(feedMode)) throw new Error(`Modo de feed desconocido: ${feedMode}`);
  if (defaultCurrency && defaultCurrency !== "EUR") throw new Error("MenorPrecio solo admite EUR como moneda predeterminada.");
  const parsed = parseCSV(text, delimiter);
  return { ...importCatalogRows(parsed.rows, { source, existing, headers: parsed.headers, defaultCurrency, storeFallback, sourceProgramId, sourceCatalogId, verifiedStoreAliases, existingCatalogItems, existingPriceObservations, existingCatalogImports, observedAt, observationIdFactory, feedMode, deletions, snapshotIntegrity, catalogImportId, importStartedAt, importCompletedAt }), delimiter: parsed.delimiter };
}

function assertImportOptions(source, feedMode, defaultCurrency) {
  if (!IMPORTER_SOURCES.includes(source)) throw new Error(`Adaptador desconocido: ${source}`);
  if (!FEED_MODES.includes(feedMode)) throw new Error(`Modo de feed desconocido: ${feedMode}`);
  if (defaultCurrency && defaultCurrency !== "EUR") throw new Error("MenorPrecio solo admite EUR como moneda predeterminada.");
}

function importMappedMultiformat(mapped, options) {
  const { format: _format, profile: _profile, source: _source, recordsPath: _recordsPath, limits: _limits, delimiter: _delimiter, ...importOptions } = options;
  return importMappedRecords(mapped.mappedRecords, {
    ...importOptions,
    source: mapped.profile.source,
    delimiter: mapped.format === "csv" ? mapped.read.delimiter : null,
    format: mapped.format,
    profile: profileMetadata(mapped.profile),
  });
}

/** Imports CSV, JSON or XML text through the detected format and declarative profile. */
export function importCatalogText(text, options = {}) {
  const resolvedOptions = options ?? {};
  const { format = "auto", profile = "auto", source = "auto", recordsPath = undefined, limits = {}, delimiter = null, feedMode = "delta", defaultCurrency = "" } = resolvedOptions;
  assertImportOptions(source, feedMode, defaultCurrency);
  const mapped = mapCatalogText(text, { format, profile, source, recordsPath, limits, delimiter });
  return importMappedMultiformat(mapped, resolvedOptions);
}

/** Decodes a UTF-8 buffer and imports CSV, JSON or XML through the same multiformat engine. */
export function importCatalogBuffer(buffer, options = {}) {
  const resolvedOptions = options ?? {};
  const { format = "auto", profile = "auto", source = "auto", recordsPath = undefined, limits = {}, delimiter = null, feedMode = "delta", defaultCurrency = "" } = resolvedOptions;
  assertImportOptions(source, feedMode, defaultCurrency);
  const mapped = mapCatalogBuffer(buffer, { format, profile, source, recordsPath, limits, delimiter });
  return importMappedMultiformat(mapped, resolvedOptions);
}
