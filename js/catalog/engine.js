import { decodeCatalogBuffer, readCatalogText, resolveCatalogTextFormat } from "./format.js";
import { resolveCatalogLimits } from "./limits.js";
import { detectCatalogProfile, mapCatalogRecord } from "./profiles.js";

/** Stable profile metadata attached to new multiformat import DTOs. */
export function profileMetadata(profile) {
  return Object.freeze({ id: profile.id, version: profile.version });
}

function requestedProfile(profile, source) {
  if (profile !== undefined && profile !== null && profile !== "auto") return profile;
  if (source !== undefined && source !== null && source !== "auto") return source;
  return "auto";
}

function mapRecords(records, profile) {
  return records.map((record) => mapCatalogRecord(record, profile));
}

function selectedRecordsPath(recordsPath, profile) {
  return recordsPath === undefined || recordsPath === null ? profile.recordsPath : recordsPath;
}

/**
 * Reads CSV, JSON or XML text, selects its declarative profile and maps every
 * record to the canonical field contract without importing or validating offers.
 */
export function mapCatalogText(text, { format = "auto", profile = "auto", source = "auto", recordsPath = undefined, limits = {}, delimiter = null } = {}) {
  const selectedFormat = resolveCatalogTextFormat(text, { format, limits });
  const requested = requestedProfile(profile, source);

  if (selectedFormat === "csv") {
    const read = readCatalogText(text, { format: "csv", limits, delimiter });
    const resolvedProfile = detectCatalogProfile(read.headers, { format: "csv", requested });
    return {
      format: "csv",
      profile: resolvedProfile,
      read,
      mappedRecords: mapRecords(read.records, resolvedProfile),
    };
  }

  const resolvedProfile = detectCatalogProfile([], { format: selectedFormat, requested });
  const read = readCatalogText(text, {
    format: selectedFormat,
    recordsPath: selectedRecordsPath(recordsPath, resolvedProfile),
    limits,
  });
  const records = Array.isArray(read.records) ? read.records : [];
  return {
    format: selectedFormat,
    profile: resolvedProfile,
    read,
    mappedRecords: mapRecords(records, resolvedProfile),
  };
}

/**
 * Decodes a local UTF-8 buffer once and maps it through the same multiformat
 * engine used by mapCatalogText.
 */
export function mapCatalogBuffer(buffer, options = {}) {
  const resolvedOptions = options ?? {};
  const limits = resolveCatalogLimits(resolvedOptions.limits);
  const text = decodeCatalogBuffer(buffer, { maxBytes: limits.maxBytes });
  return mapCatalogText(text, { ...resolvedOptions, limits });
}
