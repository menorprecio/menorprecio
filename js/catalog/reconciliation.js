import { canonicalStoreKey } from "./identity.js";

export const FEED_MODES = Object.freeze(["delta", "full_snapshot"]);

let importSequence = 0;

export function createCatalogImportId() {
  if (globalThis.crypto?.randomUUID) return `catalog-import:${globalThis.crypto.randomUUID()}`;
  importSequence += 1;
  return `catalog-import:${Date.now().toString(36)}:${importSequence.toString(36)}:${Math.random().toString(36).slice(2)}`;
}

function normalizedId(value) {
  return String(value ?? "").trim();
}

function sameScope(item, scope) {
  return item.source === scope.source &&
    normalizedId(item.sourceProgramId) === normalizedId(scope.sourceProgramId) &&
    normalizedId(item.sourceCatalogId) === normalizedId(scope.sourceCatalogId);
}

function markInactive(item, importId, retiredAt, reason) {
  if (item.status === "inactive") return item;
  return Object.freeze({
    ...item,
    status: "inactive",
    retiredAt,
    retiredByImportId: importId,
    retirementReason: reason,
  });
}

function normalizeDeletion(instruction) {
  if (typeof instruction === "string") return { sourceProductId: instruction.trim(), storeKey: "" };
  const sourceProductId = normalizedId(instruction?.sourceProductId);
  const storeKey = instruction?.storeKey ? String(instruction.storeKey).trim() : instruction?.store ? canonicalStoreKey(instruction.store) : "";
  return { sourceProductId, storeKey };
}

/**
 * Applies feed lifecycle rules without deleting CatalogItems or price history.
 * Full snapshots need explicit complete scope and integrity checks; deltas only
 * retire items named by explicit deletion instructions.
 */
export function reconcileCatalog({
  feedMode = "delta",
  scope = {},
  catalogItems = [],
  existingCatalogItems = [],
  acceptedOffers = [],
  deletions = [],
  rejected = [],
  rowsProcessed = 0,
  snapshotIntegrity = {},
  importId = createCatalogImportId(),
  startedAt = new Date().toISOString(),
  completedAt = new Date().toISOString(),
  priorCatalogImports = [],
} = {}) {
  if (!FEED_MODES.includes(feedMode)) throw new Error(`Modo de feed desconocido: ${feedMode}`);
  const source = normalizedId(scope.source);
  const sourceProgramId = normalizedId(scope.sourceProgramId);
  const sourceCatalogId = normalizedId(scope.sourceCatalogId);
  const scoped = Boolean(source && sourceProgramId && sourceCatalogId);
  const reconciliationReasons = [];
  let nextItems = [...catalogItems];
  const retiredCatalogItemIds = [];
  const deletionsApplied = [];
  const requestedDeletions = deletions.map(normalizeDeletion);
  const resolvedScope = { source, sourceProgramId, sourceCatalogId };

  if (feedMode === "full_snapshot") {
    if (!scoped) reconciliationReasons.push("falta el ámbito completo de red, programa y catálogo");
    if (deletions.length) reconciliationReasons.push("un full_snapshot no puede incluir instrucciones delta de eliminación");
    if (rowsProcessed <= 0) reconciliationReasons.push("el snapshot está vacío");
    if (acceptedOffers.length <= 0) reconciliationReasons.push("el snapshot no contiene artículos válidos");
    if (rejected.length) reconciliationReasons.push("el snapshot contiene filas rechazadas");
    if (acceptedOffers.some((offer) => !offer.catalogItemKey || !offer.sourceProductId)) {
      reconciliationReasons.push("hay artículos sin identificador externo persistente");
    }
    if (existingCatalogItems.some((item) => item.status !== "inactive" && (!item.source || !item.sourceProgramId || !item.sourceCatalogId))) {
      reconciliationReasons.push("el catálogo anterior contiene artículos sin ámbito verificable");
    }

    const expectedRowCount = snapshotIntegrity.expectedRowCount;
    if (expectedRowCount === undefined && snapshotIntegrity.complete !== true) {
      reconciliationReasons.push("falta confirmar la integridad del snapshot mediante recuento esperado o validación explícita de completitud");
    }
    if (expectedRowCount !== undefined && (!Number.isInteger(expectedRowCount) || expectedRowCount !== rowsProcessed)) {
      reconciliationReasons.push("el número de filas no coincide con el recuento esperado");
    }
    const minimumRetainedRatio = snapshotIntegrity.minimumRetainedRatio ?? 0.5;
    if (!Number.isFinite(minimumRetainedRatio) || minimumRetainedRatio < 0 || minimumRetainedRatio > 1) {
      reconciliationReasons.push("el umbral de retención del snapshot no es válido");
    }

    const priorActive = scoped ? existingCatalogItems.filter((item) => sameScope(item, resolvedScope) && item.status !== "inactive") : [];
    const seenCatalogItemIds = new Set(acceptedOffers.map((offer) => offer.catalogItemId));
    if (priorActive.length && !snapshotIntegrity.allowVolumeDrop && seenCatalogItemIds.size < priorActive.length * minimumRetainedRatio) {
      reconciliationReasons.push("el volumen cayó por debajo del umbral seguro; requiere revisión explícita");
    }

    if (!reconciliationReasons.length) {
      nextItems = nextItems.map((item) => {
        if (!sameScope(item, resolvedScope) || item.status === "inactive" || seenCatalogItemIds.has(item.catalogItemId)) return item;
        retiredCatalogItemIds.push(item.catalogItemId);
        return markInactive(item, importId, completedAt, "absent_from_valid_full_snapshot");
      });
    }
  } else if (deletions.length) {
    if (!scoped) reconciliationReasons.push("las bajas delta requieren ámbito completo de red, programa y catálogo");
    const normalized = requestedDeletions;
    if (normalized.some((item) => !item.sourceProductId)) reconciliationReasons.push("una instrucción de baja no contiene sourceProductId");
    const matchesByInstruction = normalized.map((instruction) => {
      const candidates = nextItems.filter((item) => sameScope(item, resolvedScope) && item.sourceProductId === instruction.sourceProductId && (!instruction.storeKey || item.storeKey === instruction.storeKey));
      return { instruction, candidates };
    });
    if (matchesByInstruction.some(({ candidates }) => candidates.length > 1)) reconciliationReasons.push("una instrucción de baja coincide con varios artículos y necesita tienda");
    if (!reconciliationReasons.length) {
      const targetIds = new Map(matchesByInstruction.filter(({ candidates }) => candidates.length === 1).map(({ instruction, candidates }) => [candidates[0].catalogItemId, instruction.sourceProductId]));
      nextItems = nextItems.map((item) => {
        if (!targetIds.has(item.catalogItemId) || item.status === "inactive") return item;
        retiredCatalogItemIds.push(item.catalogItemId);
        deletionsApplied.push(targetIds.get(item.catalogItemId));
        return markInactive(item, importId, completedAt, "explicit_delta_delete");
      });
    }
  }

  const reconciliationStatus = reconciliationReasons.length ? "blocked" : retiredCatalogItemIds.length ? "applied" : feedMode === "full_snapshot" ? "applied" : "not_applicable";
  const importRecord = Object.freeze({
    schemaVersion: 1,
    importId,
    feedMode,
    source,
    sourceProgramId,
    sourceCatalogId,
    startedAt,
    completedAt,
    rowsProcessed,
    acceptedRows: acceptedOffers.length,
    rejectionReasons: Object.freeze([...rejected]),
    deletionInstructions: Object.freeze(requestedDeletions.map((item) => Object.freeze({ ...item }))),
    deletedItemIds: Object.freeze([...deletionsApplied]),
    retiredCatalogItemIds: Object.freeze([...retiredCatalogItemIds]),
    reconciliationStatus,
    reconciliationReasons: Object.freeze([...reconciliationReasons]),
  });

  return {
    catalogItems: Object.freeze(nextItems),
    catalogImports: Object.freeze([...priorCatalogImports, importRecord]),
    importRecord,
    reconciliation: Object.freeze({
      feedMode,
      status: reconciliationStatus,
      reasons: Object.freeze([...reconciliationReasons]),
      retiredCatalogItemIds: Object.freeze([...retiredCatalogItemIds]),
      deletedItemIds: Object.freeze([...deletionsApplied]),
    }),
  };
}

export function offersWithActiveCatalogSupport(offers, catalogItems) {
  const activeIds = new Set(catalogItems.filter((item) => item.status !== "inactive").map((item) => item.catalogItemId));
  return offers.filter((offer) => !offer.catalogItemId || activeIds.has(offer.catalogItemId));
}
