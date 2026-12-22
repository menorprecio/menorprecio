/** Version of the normalized import DTO contract. Increment for incompatible shape changes. */
export const IMPORT_DTO_SCHEMA_VERSION = 1;

/**
 * @typedef {object} NormalizedOfferDTO
 * @property {1} schemaVersion
 * @property {string} source
 * @property {string} sourceProductId
 * @property {string} [sourceProgramId]
 * @property {string} [sourceCatalogId]
 * @property {string} title
 * @property {string} brand
 * @property {string} model
 * @property {string} gtin
 * @property {string} variant
 * @property {string} variantDetails
 * @property {string} capacity
 * @property {string} color
 * @property {number} price
 * @property {string} currency
 * @property {?number} shipping
 * @property {?number} [shippingQuoteAmount]
 * @property {string} shippingStatus
 * @property {?string} [shippingDestination]
 * @property {?string} [shippingMethod]
 * @property {?number} [shippingMinimumPurchaseAmount]
 * @property {boolean} [shippingConditional]
 * @property {string} availability
 * @property {string} image
 * @property {string} store
 * @property {string} [storeKey]
 * @property {string} [catalogItemKey]
 * @property {string} [catalogItemId]
 * @property {string} [currentObservationId]
 * @property {"active"|"inactive"} [catalogItemStatus]
 * @property {"resolved"|"provisional"|"unavailable"} [catalogItemIdentityStatus]
 * @property {string} url
 * @property {?string} updatedAt
 * @property {string} productKey
 */

/**
 * @typedef {object} CatalogImportDTO
 * @property {1} schemaVersion
 * @property {string} source
 * @property {NormalizedOfferDTO[]} offers
 * @property {string[]} rejected
 * @property {number} duplicates
 * @property {object[]} discrepancies
 * @property {object[]} unresolved
 * @property {object[]} identityConflicts
 * @property {object[]} catalogItems
 * @property {object[]} priceObservations
 * @property {object[]} newObservations
 * @property {object[]} catalogImports
 * @property {object} [importRecord]
 * @property {object} [reconciliation]
 * @property {?string} delimiter
 * @property {"csv"|"json"|"xml"} [format]
 * @property {{id: string, version: number}} [profile]
 */

/**
 * @typedef {object} CatalogImportRecord
 * @property {1} schemaVersion
 * @property {string} importId
 * @property {"delta"|"full_snapshot"} feedMode
 * @property {string} source
 * @property {string} sourceProgramId
 * @property {string} sourceCatalogId
 * @property {string} startedAt
 * @property {string} completedAt
 * @property {number} rowsProcessed
 * @property {number} acceptedRows
 * @property {string[]} rejectionReasons
 * @property {object[]} deletionInstructions
 * @property {string[]} deletedItemIds
 * @property {string[]} retiredCatalogItemIds
 * @property {string} reconciliationStatus
 * @property {string[]} reconciliationReasons
 */

/** Adds contract version metadata without changing any normalized offer values. */
export function createNormalizedOfferDTO(offer) {
  return { ...offer, schemaVersion: IMPORT_DTO_SCHEMA_VERSION };
}

/** Creates the stable, versioned result envelope returned by catalog imports. */
export function createCatalogImportDTO({ source, offers = [], rejected = [], duplicates = 0, discrepancies = [], unresolved = [], identityConflicts = [], catalogItems = [], priceObservations = [], newObservations = [], catalogImports = [], importRecord = undefined, reconciliation = undefined, delimiter = null, format = undefined, profile = undefined }) {
  const dto = {
    schemaVersion: IMPORT_DTO_SCHEMA_VERSION,
    source,
    offers: offers.map(createNormalizedOfferDTO),
    rejected,
    duplicates,
    discrepancies,
    unresolved,
    identityConflicts,
    catalogItems,
    priceObservations,
    newObservations,
    catalogImports,
    importRecord,
    reconciliation,
    delimiter,
  };
  if (format !== undefined) dto.format = format;
  if (profile !== undefined) dto.profile = profile;
  return dto;
}
