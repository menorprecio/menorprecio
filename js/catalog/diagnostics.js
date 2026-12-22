import { decodeCSVBuffer, detectDelimiter, parseCSV } from "./csv.js";
import { detectSource, mapCatalogRow, recognizedCatalogHeaders } from "./adapters.js";
import { CatalogFormatError } from "./errors.js";
import { mapCatalogBuffer, mapCatalogText, profileMetadata } from "./engine.js";
import { CATALOG_PROFILE_FIELDS } from "./profiles.js";
import { canonicalOfferIdentity, createVerifiedStoreAliasResolver, findIdentityConflict } from "./identity.js";
import { canonicalMappedOffer } from "./validation.js";
import { inferCurrency, normalizeCurrency, normalizeGTIN, normalizeHeader, normalizeShipping, parseAmount, shippingCurrencyIssue } from "./normalize.js";

const FIELD_LABELS = Object.freeze({
  productId: "ID externo", title: "nombre del producto", brand: "marca", model: "modelo", gtin: "GTIN/EAN",
  price: "precio", currency: "moneda", shipping: "envío", availability: "disponibilidad", image: "imagen",
  store: "tienda", url: "URL de producto", updatedAt: "fecha de actualización", variant: "variante",
});

function errorText(error) {
  return error instanceof Error ? error.message : "No se pudo analizar el CSV.";
}

function emptyResult(message, { encoding = "desconocida", delimiter = null, rowsProcessed = null, rowsWithErrors = null } = {}) {
  return {
    status: "not_compatible", statusLabel: "No compatible", encoding, delimiter,
    source: "unknown", headers: [], unknownHeaders: [], recognizedHeaders: [], rowsProcessed, validRows: rowsProcessed === null ? null : 0, rowsWithErrors,
    fields: {}, missingFields: Object.keys(FIELD_LABELS).map((field) => ({ field, label: FIELD_LABELS[field], required: ["title", "price"].includes(field), conditional: ["currency", "store"].includes(field) })),
    errors: [{ row: null, message, blocking: true }], warnings: [], adaptations: [],
  };
}

/** Analyzes text without importing offers or changing application state. */
export function diagnoseCatalogCSV(text, { source = "auto", defaultCurrency = "", storeFallback = "" } = {}) {
  const trimmedStart = String(text ?? "").replace(/^\uFEFF/, "").trimStart();
  if (/^<\?xml\b|^<[a-z][\w:-]*(?:\s|>)/i.test(trimmedStart)) return emptyResult("El archivo parece XML; el diagnóstico actual solo analiza CSV.", { encoding: "UTF-8 válido" });
  if (/^(?:\{|\[)\s*[\[{"\d-]/.test(trimmedStart)) return emptyResult("El archivo parece JSON/JSONL; el diagnóstico actual solo analiza CSV.", { encoding: "UTF-8 válido" });
  const delimiter = detectDelimiter(text);
  let parsed;
  try { parsed = parseCSV(text, delimiter); }
  catch (error) { return emptyResult(errorText(error), { encoding: "UTF-8 válido", delimiter }); }
  if (!parsed.headers.length) return emptyResult("No se encontraron encabezados y filas de producto; revisa el archivo y su delimitador.", { encoding: "UTF-8 válido", delimiter: parsed.delimiter, rowsProcessed: 0, rowsWithErrors: 0 });
  if (!parsed.rows.length) return emptyResult("El archivo no contiene filas de productos.", { encoding: "UTF-8 válido", delimiter: parsed.delimiter, rowsProcessed: 0, rowsWithErrors: 0 });

  const selectedSource = detectSource(parsed.headers, source);
  const known = recognizedCatalogHeaders(selectedSource);
  const headers = parsed.headers.map((name) => ({ name, fields: known.get(normalizeHeader(name)) ?? [] }));
  const recognizedHeaders = headers.filter((header) => header.fields.length);
  const unknownHeaders = headers.filter((header) => !header.fields.length).map(({ name }) => name);
  const mappedRows = parsed.rows.map((row) => mapCatalogRow(row, selectedSource));
  const fields = {};
  for (const [field, label] of Object.entries(FIELD_LABELS)) {
    const mappedHeaders = headers.filter((header) => header.fields.includes(field)).map(({ name }) => name);
    const presentRows = mappedRows.filter((mapped) => String(mapped[field] ?? "").trim()).length;
    fields[field] = { label, headers: mappedHeaders, presentRows, totalRows: parsed.rows.length, present: presentRows > 0 };
  }

  const errors = [];
  const warnings = [];
  const adaptations = [];
  const fallbackCurrency = defaultCurrency ? normalizeCurrency(defaultCurrency) : "";
  const hasTitleHeader = fields.title.headers.length > 0;
  const hasPriceHeader = fields.price.headers.length > 0;
  if (!hasTitleHeader) adaptations.push({ field: "title", message: "Mapear un encabezado de nombre de producto a title." });
  if (!hasPriceHeader) adaptations.push({ field: "price", message: "Mapear un encabezado de precio a price." });
  if (!fields.currency.headers.length && !fallbackCurrency) adaptations.push({ field: "currency", message: "Añadir una columna de moneda EUR o confirmar EUR en el control de importación." });
  if (!fields.store.headers.length && !String(storeFallback).trim()) adaptations.push({ field: "store", message: "Añadir una columna de tienda o indicar Tienda de origen al importar." });
  for (const header of unknownHeaders) adaptations.push({ field: null, header, message: `Revisar el encabezado «${header}»: no está reconocido; mapearlo si contiene un campo necesario.` });

  mappedRows.forEach((mapped, index) => {
    const rowErrors = [];
    if (!mapped.title) rowErrors.push("falta el nombre del producto");
    const price = parseAmount(mapped.price);
    if (price === null || price < 0) rowErrors.push("el precio falta o no es interpretable");
    const declaredCurrency = mapped.currency ? normalizeCurrency(mapped.currency) : null;
    const priceCurrency = inferCurrency(mapped.price);
    const currency = declaredCurrency || (priceCurrency === "" ? fallbackCurrency || null : priceCurrency === "?" ? null : priceCurrency);
    if (mapped.currency && !declaredCurrency) rowErrors.push("la moneda declarada no se reconoce");
    else if (currency !== "EUR") rowErrors.push(currency ? `moneda ${currency} no admitida; solo EUR` : "moneda ausente o ambigua; confirmar EUR si corresponde");
    if (priceCurrency && priceCurrency !== currency) rowErrors.push("moneda del precio distinta de la moneda declarada/configurada");
    const shippingIssue = shippingCurrencyIssue(mapped.shipping, currency);
    if (shippingIssue === "mismatch") rowErrors.push("la moneda del envío no coincide con la moneda del precio");
    if (shippingIssue === "ambiguous_symbol") rowErrors.push("el símbolo de moneda del envío no es compatible con EUR");
    if (!mapped.store && !String(storeFallback).trim()) rowErrors.push("falta la tienda; puede indicarse Tienda de origen");
    if (rowErrors.length) errors.push({ row: index + 2, message: rowErrors.join("; "), blocking: true });
    if (mapped.gtin && !normalizeGTIN(mapped.gtin)) warnings.push({ row: index + 2, message: "GTIN presente pero no supera la validación; se importaría sin GTIN." });
    if (mapped.shipping && normalizeShipping(mapped.shipping).status === "unknown") warnings.push({ row: index + 2, message: "envío no interpretable; se conservaría como desconocido y el total no se ordenaría." });
  });

  for (const field of ["shipping", "gtin", "availability", "image", "url"]) {
    if (!fields[field].present) warnings.push({ row: null, message: `No se detectaron valores para ${FIELD_LABELS[field]}; el importador lo dejaría ausente/desconocido.` });
  }
  if (unknownHeaders.length) warnings.push({ row: null, message: `Encabezados desconocidos que se ignorarían: ${unknownHeaders.join(", ")}.` });
  if (fields.currency.present && mappedRows.some((mapped) => {
    return mapped.currency && normalizeCurrency(mapped.currency) !== "EUR";
  })) warnings.push({ row: null, message: "Hay monedas declaradas distintas de EUR; esas filas se descartarían." });

  const fatal = !hasTitleHeader || !hasPriceHeader;
  const status = fatal ? "not_compatible" : errors.length || adaptations.length || unknownHeaders.length ? "compatible_with_adjustments" : "compatible";
  return {
    status,
    statusLabel: status === "compatible" ? "Compatible" : status === "compatible_with_adjustments" ? "Compatible con ajustes" : "No compatible",
    encoding: "UTF-8 válido (decodificado localmente)",
    delimiter: parsed.delimiter,
    source: selectedSource,
    headers,
    recognizedHeaders: recognizedHeaders.map(({ name, fields: mappedFields }) => ({ name, fields: mappedFields.map((field) => FIELD_LABELS[field] ?? field) })),
    unknownHeaders,
    rowsProcessed: parsed.rows.length,
    validRows: Math.max(0, parsed.rows.length - new Set(errors.map((error) => error.row)).size),
    rowsWithErrors: new Set(errors.map((error) => error.row)).size,
    fields,
    missingFields: Object.entries(fields).filter(([, info]) => !info.present).map(([field, info]) => ({ field, label: info.label, required: ["title", "price"].includes(field), conditional: ["currency", "store"].includes(field) })),
    errors,
    warnings,
    adaptations,
  };
}

/** Decodes a selected local file and reports common non-UTF-8 signatures. */
export function diagnoseCatalogCSVBuffer(buffer, options = {}) {
  const bytes = new Uint8Array(buffer);
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    return emptyResult("El archivo parece comprimido o basado en ZIP (por ejemplo, ZIP/XLSX); expórtalo como CSV sin compresión.", { encoding: "archivo binario/ZIP" });
  }
  try { return diagnoseCatalogCSV(decodeCSVBuffer(buffer), options); }
  catch {
    const looksUTF16 = bytes.length > 1 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff));
    return emptyResult(looksUTF16 ? "El archivo parece UTF-16; expórtalo como CSV UTF-8." : "La codificación no es UTF-8 válida; expórtalo como CSV UTF-8.", { encoding: looksUTF16 ? "posible UTF-16" : "UTF-8 inválido" });
  }
}

const MULTIFORMAT_FIELD_LABELS = Object.freeze({
  sourceProductId: "ID externo",
  title: "nombre del producto",
  brand: "marca",
  model: "modelo",
  gtin: "GTIN/EAN",
  variant: "variante",
  variantDetails: "detalles de variante",
  capacity: "capacidad",
  color: "color",
  price: "precio",
  shipping: "envío",
  shippingDestination: "destino de envío",
  shippingMethod: "método de envío",
  shippingMinimumPurchase: "compra mínima para envío",
  availability: "disponibilidad",
  image: "imagen",
  store: "tienda",
  url: "URL de producto",
  updatedAt: "fecha de actualización",
  currency: "moneda",
});
const MULTIFORMAT_REQUIRED_FIELDS = new Set(["title", "price"]);
const MULTIFORMAT_CONDITIONAL_FIELDS = new Set(["currency", "store"]);
const MULTIFORMAT_WARNING_FIELDS = ["shipping", "gtin", "availability", "image", "url"];

function missingMultiformatFields() {
  return CATALOG_PROFILE_FIELDS.map((field) => ({
    field,
    label: MULTIFORMAT_FIELD_LABELS[field],
    required: MULTIFORMAT_REQUIRED_FIELDS.has(field),
    conditional: MULTIFORMAT_CONDITIONAL_FIELDS.has(field),
  }));
}

function emptyMultiformatResult(message, { format = null, encoding = "desconocida", delimiter = null, rowsProcessed = null, rowsWithErrors = null } = {}) {
  return {
    status: "not_compatible",
    statusLabel: "No compatible",
    format,
    profile: null,
    source: "unknown",
    encoding,
    delimiter,
    recordPath: null,
    headers: [],
    recognizedHeaders: [],
    unknownHeaders: [],
    rowsProcessed,
    validRows: rowsProcessed === null ? null : 0,
    rowsWithErrors,
    fields: {},
    missingFields: missingMultiformatFields(),
    errors: [{ row: null, message, blocking: true }],
    warnings: [],
    adaptations: [],
  };
}

function requestedFormatLabel(format) {
  if (typeof format !== "string") return null;
  const normalized = format.trim().toLowerCase();
  return normalized && normalized !== "auto" ? normalized : null;
}

function headerFieldsForProfile(profile) {
  const byHeader = new Map();
  for (const [field, config] of Object.entries(profile.fields)) {
    for (const alias of config.aliases) {
      const key = normalizeHeader(alias);
      if (!byHeader.has(key)) byHeader.set(key, []);
      const fields = byHeader.get(key);
      if (!fields.includes(field)) fields.push(field);
    }
  }
  return byHeader;
}

function buildMultiformatReport({ format, profile, read, mappedRecords }, { defaultCurrency = "", storeFallback = "", sourceProgramId = "", sourceCatalogId = "", verifiedStoreAliases = [], existing = [] } = {}) {
  const headers = [];
  let recognizedHeaders = [];
  let unknownHeaders = [];
  if (format === "csv") {
    const fieldsByHeader = headerFieldsForProfile(profile);
    for (const name of read.headers) {
      headers.push({ name, fields: fieldsByHeader.get(normalizeHeader(name)) ?? [] });
    }
    recognizedHeaders = headers
      .filter((header) => header.fields.length)
      .map(({ name, fields }) => ({ name, fields: fields.map((field) => MULTIFORMAT_FIELD_LABELS[field] ?? field) }));
    unknownHeaders = headers.filter((header) => !header.fields.length).map(({ name }) => name);
  }

  const fields = {};
  for (const field of CATALOG_PROFILE_FIELDS) {
    const label = MULTIFORMAT_FIELD_LABELS[field];
    const mappedHeaders = headers.filter((header) => header.fields.includes(field)).map(({ name }) => name);
    const presentRows = mappedRecords.filter((mapped) => String(mapped[field] ?? "").trim()).length;
    fields[field] = {
      label,
      headers: mappedHeaders,
      presentRows,
      totalRows: mappedRecords.length,
      present: presentRows > 0,
    };
  }

  const base = {
    format,
    profile: profileMetadata(profile),
    source: profile.source,
    encoding: "UTF-8 válido (decodificado localmente)",
    delimiter: format === "csv" ? read.delimiter : null,
    recordPath: read.recordPath ?? null,
    headers,
    recognizedHeaders,
    unknownHeaders,
    fields,
    missingFields: Object.entries(fields).filter(([, info]) => !info.present).map(([field, info]) => ({
      field,
      label: info.label,
      required: MULTIFORMAT_REQUIRED_FIELDS.has(field),
      conditional: MULTIFORMAT_CONDITIONAL_FIELDS.has(field),
    })),
  };

  if (!mappedRecords.length) {
    return {
      status: "not_compatible",
      statusLabel: "No compatible",
      ...base,
      rowsProcessed: 0,
      validRows: 0,
      rowsWithErrors: 0,
      errors: [{ row: null, message: "El archivo no contiene registros de productos.", blocking: true }],
      warnings: [],
      adaptations: [],
    };
  }

  const fallbackCurrency = defaultCurrency ? normalizeCurrency(defaultCurrency) : "";
  const fallbackStore = String(storeFallback ?? "").trim();
  const storeResolver = createVerifiedStoreAliasResolver(verifiedStoreAliases);
  const existingOffers = Array.isArray(existing) ? existing : [];
  const acceptedOffers = [];
  const acceptedIdentities = new Map();
  const hasTitleMapping = format === "csv" ? fields.title.headers.length > 0 : Boolean(profile.fields.title);
  const hasPriceMapping = format === "csv" ? fields.price.headers.length > 0 : Boolean(profile.fields.price);
  const hasCurrencyMapping = format === "csv" ? fields.currency.headers.length > 0 : Boolean(profile.fields.currency);
  const hasStoreMapping = format === "csv" ? fields.store.headers.length > 0 : Boolean(profile.fields.store);

  const errors = [];
  const warnings = [];
  const adaptations = [];
  if (!hasTitleMapping) adaptations.push({ field: "title", message: format === "csv" ? "Mapear un encabezado de nombre de producto a title." : "Añadir al perfil un campo title." });
  if (!hasPriceMapping) adaptations.push({ field: "price", message: format === "csv" ? "Mapear un encabezado de precio a price." : "Añadir al perfil un campo price." });
  if (!hasCurrencyMapping && !fallbackCurrency) adaptations.push({ field: "currency", message: format === "csv" ? "Añadir una columna de moneda EUR o confirmar EUR en el control de importación." : "Añadir un campo de moneda EUR o confirmar EUR en el control de importación." });
  if (!hasStoreMapping && !fallbackStore) adaptations.push({ field: "store", message: format === "csv" ? "Añadir una columna de tienda o indicar Tienda de origen al importar." : "Añadir un campo de tienda o indicar Tienda de origen al importar." });
  for (const header of unknownHeaders) adaptations.push({ field: null, header, message: `Revisar el encabezado «${header}»: no está reconocido; mapearlo si contiene un campo necesario.` });

  mappedRecords.forEach((mapped, index) => {
    const row = index + 2;
    const prepared = canonicalMappedOffer(mapped, {
      source: profile.source,
      defaultCurrency,
      storeFallback,
      sourceProgramId,
      sourceCatalogId,
      storeResolver,
    });
    if (prepared.errors.length) errors.push({ row, message: prepared.errors.join("; "), blocking: true });
    if (mapped.gtin && !normalizeGTIN(mapped.gtin)) warnings.push({ row, message: "GTIN presente pero no supera la validación; se importaría sin GTIN." });
    if (mapped.shipping && normalizeShipping(mapped.shipping).status === "unknown") warnings.push({ row, message: "envío no interpretable; se conservaría como desconocido y el total no se ordenaría." });
    if (!prepared.offer) return;
    const conflict = findIdentityConflict(prepared.offer, { existing: existingOffers, accepted: acceptedOffers });
    if (conflict) {
      errors.push({ row, message: conflict.reason, blocking: true });
      return;
    }
    const identity = canonicalOfferIdentity(prepared.offer);
    if (acceptedIdentities.has(identity)) acceptedOffers[acceptedIdentities.get(identity)] = prepared.offer;
    else {
      acceptedIdentities.set(identity, acceptedOffers.length);
      acceptedOffers.push(prepared.offer);
    }
  });

  for (const field of MULTIFORMAT_WARNING_FIELDS) {
    if (!fields[field].present) warnings.push({ row: null, message: `No se detectaron valores para ${MULTIFORMAT_FIELD_LABELS[field]}; el importador lo dejaría ausente/desconocido.` });
  }
  if (unknownHeaders.length) warnings.push({ row: null, message: `Encabezados desconocidos que se ignorarían: ${unknownHeaders.join(", ")}.` });
  if (fields.currency.present && mappedRecords.some((mapped) => mapped.currency && normalizeCurrency(mapped.currency) !== "EUR")) {
    warnings.push({ row: null, message: "Hay monedas declaradas distintas de EUR; esas filas se descartarían." });
  }

  const fatal = !hasTitleMapping || !hasPriceMapping;
  const status = fatal ? "not_compatible" : errors.length || adaptations.length || unknownHeaders.length ? "compatible_with_adjustments" : "compatible";
  return {
    status,
    statusLabel: status === "compatible" ? "Compatible" : status === "compatible_with_adjustments" ? "Compatible con ajustes" : "No compatible",
    ...base,
    rowsProcessed: mappedRecords.length,
    validRows: Math.max(0, mappedRecords.length - new Set(errors.map((error) => error.row)).size),
    rowsWithErrors: new Set(errors.map((error) => error.row)).size,
    errors,
    warnings,
    adaptations,
  };
}

function bufferErrorEncoding(error) {
  if (error.code === "unsupported_zip") return "archivo binario/ZIP";
  if (error.code === "unsupported_gzip") return "archivo comprimido/GZIP";
  if (error.code === "invalid_encoding") return "UTF-8 inválido";
  if (error.code === "file_too_large") return "desconocida";
  if (error.code === "unsupported_encoding") {
    if (/UTF-16\/UTF-32/.test(error.message)) return "posible UTF-16/UTF-32 o binario";
    if (/UTF-32/.test(error.message)) return "posible UTF-32";
    if (/UTF-16/.test(error.message)) return "posible UTF-16";
    return "codificación no admitida";
  }
  return "UTF-8 válido";
}

function textErrorEncoding(error) {
  return error.code === "unsupported_encoding" ? "codificación no admitida" : "UTF-8 válido";
}

/** Independent multiformat diagnostic that shares mapping, validation and identity conflict checks with the importer. */
export function diagnoseCatalogText(text, options = {}) {
  const resolvedOptions = options ?? {};
  try {
    const mapped = mapCatalogText(text, resolvedOptions);
    return buildMultiformatReport(mapped, {
      defaultCurrency: resolvedOptions.defaultCurrency ?? "",
      storeFallback: resolvedOptions.storeFallback ?? "",
      sourceProgramId: resolvedOptions.sourceProgramId ?? "",
      sourceCatalogId: resolvedOptions.sourceCatalogId ?? "",
      verifiedStoreAliases: resolvedOptions.verifiedStoreAliases ?? [],
      existing: resolvedOptions.existing ?? [],
    });
  } catch (error) {
    if (!(error instanceof CatalogFormatError)) throw error;
    return emptyMultiformatResult(error.message, {
      format: error.format ?? requestedFormatLabel(resolvedOptions.format),
      encoding: textErrorEncoding(error),
    });
  }
}

/** Multiformat diagnostic for local buffers; never imports or mutates catalog state. */
export function diagnoseCatalogBuffer(buffer, options = {}) {
  const resolvedOptions = options ?? {};
  try {
    const mapped = mapCatalogBuffer(buffer, resolvedOptions);
    return buildMultiformatReport(mapped, {
      defaultCurrency: resolvedOptions.defaultCurrency ?? "",
      storeFallback: resolvedOptions.storeFallback ?? "",
      sourceProgramId: resolvedOptions.sourceProgramId ?? "",
      sourceCatalogId: resolvedOptions.sourceCatalogId ?? "",
      verifiedStoreAliases: resolvedOptions.verifiedStoreAliases ?? [],
      existing: resolvedOptions.existing ?? [],
    });
  } catch (error) {
    if (!(error instanceof CatalogFormatError)) throw error;
    return emptyMultiformatResult(error.message, {
      format: error.format ?? requestedFormatLabel(resolvedOptions.format),
      encoding: bufferErrorEncoding(error),
    });
  }
}
