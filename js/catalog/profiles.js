import { CatalogFormatError } from "./errors.js";
import { normalizeGTIN, normalizeHeader } from "./normalize.js";
import { isRecord, valuesAtPath } from "./path.js";

export const CATALOG_PROFILE_FORMATS = Object.freeze(["csv", "json", "xml"]);
export const CATALOG_PROFILE_MODES = Object.freeze(["first", "join"]);
export const CATALOG_PROFILE_FIELDS = Object.freeze([
  "sourceProductId",
  "title",
  "brand",
  "model",
  "gtin",
  "variant",
  "variantDetails",
  "capacity",
  "color",
  "price",
  "shipping",
  "shippingDestination",
  "shippingMethod",
  "shippingMinimumPurchase",
  "availability",
  "image",
  "store",
  "url",
  "updatedAt",
  "currency",
]);

const FIELD_NAMES = new Set(CATALOG_PROFILE_FIELDS);
const TEXT_TRIMMED_FIELDS = new Set(["title", "brand", "model", "gtin", "variant", "variantDetails", "capacity", "color"]);
const PROFILE_KEYS = new Set(["id", "version", "format", "source", "detection", "recordsPath", "fields"]);
const DETECTION_KEYS = new Set(["priority", "rules", "fallback"]);
const RULE_KEYS = new Set(["all"]);
const FIELD_CONFIG_KEYS = new Set(["mode", "aliases", "paths", "separator"]);
const ID_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const SOURCE_PATTERN = /^[a-z][a-z0-9_-]*$/;
const validatedProfiles = new WeakSet();

function profileError(message, { code = "invalid_profile", format = null } = {}) {
  return new CatalogFormatError(message, { code, format });
}

function assertPlainObject(value, label, format = null) {
  if (!isRecord(value)) {
    throw profileError(`${label} debe ser un objeto.`, { format });
  }
}

function assertKnownKeys(value, allowed, label, format = null) {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      throw profileError(`${label} contiene una propiedad desconocida: «${key}».`, { format });
    }
  }
}

function assertSafeProfilePath(path, { allowRoot, label, format }) {
  if (typeof path !== "string" || !path.trim()) {
    throw profileError(`${label} debe ser una ruta no vacía.`, { format });
  }
  const trimmed = path.trim();
  if (!allowRoot && trimmed === "$") {
    throw profileError(`${label} debe apuntar a un valor, no a la raíz del registro.`, { format });
  }
  try {
    valuesAtPath(null, trimmed);
  } catch (error) {
    throw new CatalogFormatError(`La ruta «${path}» de ${label} no es válida.`, {
      code: "invalid_path",
      format,
      cause: error,
    });
  }
  return trimmed;
}

function normalizeDetection(detection, format) {
  assertPlainObject(detection, "La detección del perfil", format);
  assertKnownKeys(detection, DETECTION_KEYS, "La detección del perfil", format);
  if (!Object.hasOwn(detection, "priority")) {
    throw profileError("La detección del perfil necesita una prioridad.", { format });
  }
  if (!Number.isInteger(detection.priority) || detection.priority < 0) {
    throw profileError("La prioridad de detección debe ser un entero no negativo.", { format });
  }
  if (!Object.hasOwn(detection, "rules") || !Array.isArray(detection.rules)) {
    throw profileError("La detección del perfil necesita una lista de reglas.", { format });
  }
  const fallback = Object.hasOwn(detection, "fallback") ? detection.fallback : false;
  if (typeof fallback !== "boolean") {
    throw profileError("El indicador de respaldo de detección debe ser booleano.", { format });
  }
  if (fallback && detection.rules.length) {
    throw profileError("Un perfil de respaldo no debe declarar reglas de detección.", { format });
  }
  if (!fallback && !detection.rules.length) {
    throw profileError("Un perfil sin respaldo debe declarar al menos una regla de detección.", { format });
  }

  const seenRules = new Set();
  const rules = Array.from(detection.rules, (rule, index) => {
    assertPlainObject(rule, `La regla de detección ${index + 1}`, format);
    assertKnownKeys(rule, RULE_KEYS, `La regla de detección ${index + 1}`, format);
    if (!Array.isArray(rule.all) || !rule.all.length) {
      throw profileError(`La regla de detección ${index + 1} necesita una lista «all» no vacía.`, { format });
    }
    const normalized = Array.from(rule.all, (hint) => {
      if (typeof hint !== "string" || !hint.trim()) {
        throw profileError(`La regla de detección ${index + 1} contiene una pista vacía o inválida.`, { format });
      }
      const header = normalizeHeader(hint);
      if (!header) {
        throw profileError(`La regla de detección ${index + 1} contiene una pista sin cabecera normalizable.`, { format });
      }
      return header;
    });
    if (new Set(normalized).size !== normalized.length) {
      throw profileError(`La regla de detección ${index + 1} repite la misma pista.`, { format });
    }
    const key = normalized.join("\u0000");
    if (seenRules.has(key)) {
      throw profileError(`La detección del perfil repite la regla ${index + 1}.`, { format });
    }
    seenRules.add(key);
    return Object.freeze({ all: Object.freeze(normalized) });
  });

  return Object.freeze({
    priority: detection.priority,
    rules: Object.freeze(rules),
    fallback,
  });
}

function normalizeFieldConfig(field, config, format) {
  assertPlainObject(config, `La configuración del campo «${field}»`, format);
  assertKnownKeys(config, FIELD_CONFIG_KEYS, `La configuración del campo «${field}»`, format);
  const mode = Object.hasOwn(config, "mode") ? config.mode : "first";
  if (!CATALOG_PROFILE_MODES.includes(mode)) {
    throw profileError(`El modo del campo «${field}» debe ser «first» o «join».`, { format });
  }
  const hasAliases = Object.hasOwn(config, "aliases");
  const hasPaths = Object.hasOwn(config, "paths");
  if (hasAliases === hasPaths) {
    throw profileError(`El campo «${field}» debe declarar exactamente un selector: aliases o paths.`, { format });
  }
  if (format === "csv" && !hasAliases) {
    throw profileError(`El campo «${field}» de un perfil CSV debe usar aliases.`, { format });
  }
  if (format !== "csv" && !hasPaths) {
    throw profileError(`El campo «${field}» de un perfil ${format.toUpperCase()} debe usar paths.`, { format });
  }

  const selectorKey = hasAliases ? "aliases" : "paths";
  const rawSelectors = config[selectorKey];
  if (!Array.isArray(rawSelectors) || !rawSelectors.length) {
    throw profileError(`El campo «${field}» necesita una lista no vacía de ${selectorKey}.`, { format });
  }
  let selectors;
  if (selectorKey === "aliases") {
    selectors = Array.from(rawSelectors, (alias) => {
      if (typeof alias !== "string" || !alias.trim()) {
        throw profileError(`El campo «${field}» contiene un alias vacío o inválido.`, { format });
      }
      const trimmed = alias.trim();
      if (!normalizeHeader(trimmed)) {
        throw profileError(`El campo «${field}» contiene un alias sin cabecera normalizable.`, { format });
      }
      return trimmed;
    });
  } else {
    selectors = Array.from(rawSelectors, (path) => assertSafeProfilePath(path, {
      allowRoot: false,
      label: `el campo «${field}»`,
      format,
    }));
    if (new Set(selectors).size !== selectors.length) {
      throw profileError(`El campo «${field}» repite una ruta de acceso.`, { format });
    }
  }

  if (mode === "first" && Object.hasOwn(config, "separator")) {
    throw profileError(`El campo «${field}» no puede declarar separador en modo «first».`, { format });
  }
  let separator;
  if (mode === "join") {
    separator = Object.hasOwn(config, "separator") ? config.separator : " | ";
    if (typeof separator !== "string" || !separator.length) {
      throw profileError(`El separador del campo «${field}» debe ser una cadena no vacía.`, { format });
    }
  }

  return Object.freeze({
    [selectorKey]: Object.freeze(selectors),
    mode,
    ...(mode === "join" ? { separator } : {}),
  });
}

/** Validates a declarative profile and returns an immutable, normalized copy. */
export function validateCatalogProfile(profile) {
  if (validatedProfiles.has(profile)) return profile;
  assertPlainObject(profile, "El perfil de catálogo");
  assertKnownKeys(profile, PROFILE_KEYS, "El perfil de catálogo");
  for (const key of PROFILE_KEYS) {
    if (!Object.hasOwn(profile, key)) {
      throw profileError(`El perfil de catálogo necesita la propiedad «${key}».`);
    }
  }

  const { id, version, format, source, detection, recordsPath, fields } = profile;
  if (typeof id !== "string" || !ID_PATTERN.test(id)) {
    throw profileError("El id del perfil debe usar minúsculas, números y guiones.");
  }
  if (!Number.isInteger(version) || version < 1) {
    throw profileError("La versión del perfil debe ser un entero positivo.");
  }
  if (!CATALOG_PROFILE_FORMATS.includes(format)) {
    throw profileError(`Formato de perfil no admitido: ${format}.`);
  }
  if (typeof source !== "string" || !SOURCE_PATTERN.test(source) || source === "auto") {
    throw profileError("El origen lógico del perfil no es válido.");
  }
  const normalizedRecordsPath = assertSafeProfilePath(recordsPath, {
    allowRoot: true,
    label: "la ruta de registros",
    format,
  });
  if (format === "csv" && normalizedRecordsPath !== "$") {
    throw profileError("Los perfiles CSV deben usar «$» como ruta de registros.", { format });
  }
  const normalizedDetection = normalizeDetection(detection, format);

  assertPlainObject(fields, "Los campos del perfil", format);
  const fieldNames = Object.keys(fields);
  if (!fieldNames.length) {
    throw profileError("El perfil debe declarar al menos un campo.", { format });
  }
  const normalizedFields = {};
  for (const field of fieldNames) {
    if (!FIELD_NAMES.has(field)) {
      throw profileError(`El perfil contiene un campo desconocido: «${field}».`, { format });
    }
    normalizedFields[field] = normalizeFieldConfig(field, fields[field], format);
  }

  const normalized = Object.freeze({
    id,
    version,
    format,
    source,
    detection: normalizedDetection,
    recordsPath: normalizedRecordsPath,
    fields: Object.freeze(normalizedFields),
  });
  validatedProfiles.add(normalized);
  return normalized;
}

const COMMON_ALIASES = Object.freeze({
  sourceProductId: ["productid", "sourceproductid", "id", "sku", "itemid", "merchantproductid", "productcode"],
  title: ["title", "name", "productname", "merchantproductname", "producttitle"],
  brand: ["brand", "manufacturer", "brandname"],
  model: ["model", "modelno", "modelnumber", "mpn", "manufacturerpartnumber"],
  gtin: ["gtin", "ean", "eangtIN", "upc", "isbn", "barcode"],
  price: ["price", "searchprice", "saleprice", "currentprice", "productprice"],
  shipping: ["shipping", "shippingcost", "shippingcosteur", "delcost", "deliverycost", "deliverycharge", "shippingprice"],
  shippingDestination: ["shippingdestination", "shipdestination", "deliverydestination"],
  shippingMethod: ["shippingmethod", "deliverymethod"],
  shippingMinimumPurchase: ["shippingminimumpurchase", "minimumpurchaseamount", "minimumorderamount"],
  availability: ["availability", "instock", "stockstatus", "stock", "quantity", "stockquantity"],
  image: ["image", "imageurl", "image_url", "imgurl", "merchantimageurl", "largeimage", "productimage", "productimageurl"],
  store: ["store", "merchant", "merchantname", "advertiser", "advertisername", "programname", "shop", "shopname"],
  url: ["url", "producturl", "deep_link", "deeplink", "purl", "link", "awdeeplink"],
  updatedAt: ["updatedat", "lastupdated", "modified", "modifiedat", "lastmodified", "updated"],
  currency: ["currency", "currencycode", "pricecurrency"],
  variant: ["variant", "colour", "color", "size", "capacity", "storage", "variation"],
  capacity: ["capacity", "storage"],
  color: ["colour", "color"],
});

const AWIN_ALIASES = Object.freeze({
  sourceProductId: ["productid"],
  title: ["productname"],
  gtin: ["ean", "upc"],
  price: ["price"],
  shipping: ["delcost"],
  image: ["imageurl", "largeimage"],
  store: ["merchantname", "advertisername"],
  url: ["deeplink"],
});

const TRADEDOUBLER_ALIASES = Object.freeze({
  sourceProductId: ["productid", "id", "sku"],
  title: ["name"],
  gtin: ["ean", "upc", "identifiers"],
  price: ["price"],
  shipping: ["shippingcost"],
  image: ["imageurl", "productimage"],
  store: ["programname", "merchantname", "advertisername"],
  url: ["producturl", "deeplink"],
  updatedAt: ["modified", "lastupdated"],
});

const ADMITAD_ALIASES = Object.freeze({
  sourceProductId: ["offer_id"],
  image: ["picture", "photo"],
  brand: ["vendor"],
  availability: ["available"],
  currency: ["currencyId"],
});

function csvFields(sourceAliases = {}) {
  const fields = {};
  for (const [field, aliases] of Object.entries(COMMON_ALIASES)) {
    const sourceSpecific = sourceAliases[field] ?? [];
    if (field === "variant") {
      fields.variant = {
        aliases: [...sourceSpecific, ...aliases],
        mode: "join",
        separator: " | ",
      };
      fields.variantDetails = {
        aliases: ["variant", "size", "variation"],
        mode: "join",
        separator: " | ",
      };
      continue;
    }
    fields[field] = { aliases: [...sourceSpecific, ...aliases], mode: "first" };
  }
  return fields;
}

const GENERIC_JSON_FIELDS = Object.freeze({
  sourceProductId: { paths: ["id", "productId", "sku"], mode: "first" },
  title: { paths: ["name", "title", "productName"], mode: "first" },
  brand: { paths: ["brand", "manufacturer"], mode: "first" },
  model: { paths: ["model", "mpn"], mode: "first" },
  gtin: { paths: ["gtin", "ean", "upc"], mode: "first" },
  variant: { paths: ["variant", "colour", "color", "size", "capacity", "storage", "variation"], mode: "join", separator: " | " },
  variantDetails: { paths: ["variant", "size", "variation"], mode: "join", separator: " | " },
  capacity: { paths: ["capacity", "storage"], mode: "first" },
  color: { paths: ["color", "colour"], mode: "first" },
  price: { paths: ["price.amount", "price"], mode: "first" },
  currency: { paths: ["price.currency", "currency"], mode: "first" },
  shipping: { paths: ["shipping", "shippingCost"], mode: "first" },
  shippingDestination: { paths: ["shippingDestination", "shipping.destination"], mode: "first" },
  shippingMethod: { paths: ["shippingMethod", "shipping.method"], mode: "first" },
  shippingMinimumPurchase: { paths: ["shippingMinimumPurchase", "shipping.minimumPurchase"], mode: "first" },
  availability: { paths: ["availability", "stockStatus"], mode: "first" },
  image: { paths: ["image", "imageUrl", "image_url"], mode: "first" },
  store: { paths: ["store", "merchantName", "merchant"], mode: "first" },
  url: { paths: ["url", "productUrl", "link"], mode: "first" },
  updatedAt: { paths: ["updated_at", "updatedAt"], mode: "first" },
});

const GENERIC_XML_FIELDS = Object.freeze({
  sourceProductId: { paths: ["@id", "id"], mode: "first" },
  title: { paths: ["nombre", "title"], mode: "first" },
  brand: { paths: ["marca", "brand"], mode: "first" },
  model: { paths: ["modelo", "model"], mode: "first" },
  gtin: { paths: ["gtin", "ean"], mode: "first" },
  variant: { paths: ["variante", "variant"], mode: "first" },
  variantDetails: { paths: ["varianteDetalle", "variantDetails"], mode: "first" },
  capacity: { paths: ["capacidad", "capacity"], mode: "first" },
  color: { paths: ["color", "colour"], mode: "first" },
  price: { paths: ["precio.#text", "price.#text", "precio", "price"], mode: "first" },
  currency: { paths: ["precio.@moneda", "price.@moneda", "precio.@currency", "moneda", "currency"], mode: "first" },
  shipping: { paths: ["envio", "shipping"], mode: "first" },
  shippingDestination: { paths: ["envioDestino", "shippingDestination"], mode: "first" },
  shippingMethod: { paths: ["metodoEnvio", "shippingMethod"], mode: "first" },
  shippingMinimumPurchase: { paths: ["compraMinimaEnvio", "shippingMinimumPurchase"], mode: "first" },
  availability: { paths: ["disponibilidad", "availability"], mode: "first" },
  image: { paths: ["imagen", "image"], mode: "first" },
  store: { paths: ["tienda", "store"], mode: "first" },
  url: { paths: ["url"], mode: "first" },
  updatedAt: { paths: ["actualizado", "updated_at", "updatedAt"], mode: "first" },
});

const BUILTIN_DEFINITIONS = [
  {
    id: "generico-csv",
    version: 1,
    format: "csv",
    source: "generic",
    detection: { priority: 1000, rules: [], fallback: true },
    recordsPath: "$",
    fields: csvFields(),
  },
  {
    id: "awin-csv",
    version: 1,
    format: "csv",
    source: "awin",
    detection: {
      priority: 10,
      rules: [{ all: ["deeplink", "productname", "productid"] }],
      fallback: false,
    },
    recordsPath: "$",
    fields: csvFields(AWIN_ALIASES),
  },
  {
    id: "tradedoubler-csv",
    version: 1,
    format: "csv",
    source: "tradedoubler",
    detection: {
      priority: 20,
      rules: [
        { all: ["producturl", "imageurl"] },
        { all: ["programname"] },
        { all: ["shippingcost"] },
      ],
      fallback: false,
    },
    recordsPath: "$",
    fields: csvFields(TRADEDOUBLER_ALIASES),
  },
  {
    id: "admitad-csv",
    version: 1,
    format: "csv",
    source: "admitad",
    detection: {
      priority: 30,
      rules: [{ all: ["offerid"] }],
      fallback: false,
    },
    recordsPath: "$",
    fields: csvFields(ADMITAD_ALIASES),
  },
  {
    id: "generico-json",
    version: 1,
    format: "json",
    source: "generic",
    detection: { priority: 1000, rules: [], fallback: true },
    recordsPath: "$",
    fields: GENERIC_JSON_FIELDS,
  },
  {
    id: "generico-xml",
    version: 1,
    format: "xml",
    source: "generic",
    detection: { priority: 1000, rules: [], fallback: true },
    recordsPath: "catalogo.producto",
    fields: GENERIC_XML_FIELDS,
  },
];

export const BUILTIN_CATALOG_PROFILES = Object.freeze(BUILTIN_DEFINITIONS.map(validateCatalogProfile));
export const CATALOG_PROFILES = BUILTIN_CATALOG_PROFILES;

function unknownProfile(id, format = null) {
  return profileError(`Perfil de catálogo desconocido: ${id}.`, { code: "unknown_profile", format });
}

function compileRegistry(profiles) {
  const byId = new Map();
  const ordered = [];
  for (const candidate of profiles) {
    const profile = validateCatalogProfile(candidate);
    if (byId.has(profile.id)) {
      throw profileError(`El perfil «${profile.id}» está registrado más de una vez.`, {
        code: "duplicate_profile",
        format: profile.format,
      });
    }
    byId.set(profile.id, profile);
    ordered.push(profile);
  }

  for (const format of CATALOG_PROFILE_FORMATS) {
    const group = ordered.filter((profile) => profile.format === format);
    const priorities = new Map();
    let fallbackProfile = null;
    for (const profile of group) {
      if (priorities.has(profile.detection.priority)) {
        throw profileError(
          `Los perfiles «${priorities.get(profile.detection.priority)}» y «${profile.id}» comparten prioridad de detección.`,
          { code: "ambiguous_profile_detection", format },
        );
      }
      priorities.set(profile.detection.priority, profile.id);
      if (profile.detection.fallback) {
        if (fallbackProfile) {
          throw profileError(
            `Los perfiles «${fallbackProfile.id}» y «${profile.id}» son ambos respaldos de ${format.toUpperCase()}.`,
            { code: "ambiguous_profile_detection", format },
          );
        }
        fallbackProfile = profile;
      }
    }
  }

  function list(options = {}) {
    const { format } = options ?? {};
    if (format === undefined) return [...ordered];
    if (!CATALOG_PROFILE_FORMATS.includes(format)) {
      throw profileError(`Formato de perfil no admitido: ${format}.`, { format });
    }
    return ordered.filter((profile) => profile.format === format);
  }

  function has(id) {
    return typeof id === "string" && byId.has(id);
  }

  function get(id) {
    if (!has(id)) throw unknownProfile(id);
    return byId.get(id);
  }

  function resolve(profileOrId) {
    if (typeof profileOrId === "string") return get(profileOrId);
    return validateCatalogProfile(profileOrId);
  }

  function resolveRequested(requested, format) {
    if (typeof requested === "string") {
      if (byId.has(requested)) {
        const profile = byId.get(requested);
        if (profile.format === format) return profile;
        throw profileError(
          `El perfil «${requested}» es de formato ${profile.format.toUpperCase()} y no de ${format.toUpperCase()}.`,
          { code: "unknown_profile", format },
        );
      }
      const suffixed = `${requested}-${format}`;
      if (byId.has(suffixed)) return byId.get(suffixed);
      const matches = ordered.filter((profile) => profile.source === requested && profile.format === format);
      if (matches.length === 1) return matches[0];
      if (matches.length > 1) {
        throw profileError(`El origen «${requested}» tiene varios perfiles para ${format.toUpperCase()}.`, {
          code: "ambiguous_profile",
          format,
        });
      }
    }
    throw unknownProfile(requested, format);
  }

  function detect(headers = [], options = {}) {
    const { format = "csv", requested = "auto" } = options ?? {};
    if (!CATALOG_PROFILE_FORMATS.includes(format)) {
      throw profileError(`Formato de perfil no admitido: ${format}.`, { format });
    }
    if (requested && requested !== "auto") return resolveRequested(requested, format);
    const headerNames = new Set((Array.isArray(headers) ? headers : []).map(normalizeHeader));
    const candidates = ordered
      .filter((profile) => profile.format === format && !profile.detection.fallback)
      .sort((left, right) => left.detection.priority - right.detection.priority || left.id.localeCompare(right.id));
    for (const profile of candidates) {
      if (profile.detection.rules.some((rule) => rule.all.every((hint) => headerNames.has(hint)))) {
        return profile;
      }
    }
    const fallbackProfile = ordered.find((profile) => profile.format === format && profile.detection.fallback);
    if (fallbackProfile) return fallbackProfile;
    throw profileError(`No se encontró un perfil compatible para ${format.toUpperCase()}.`, {
      code: "profile_not_found",
      format,
    });
  }

  return Object.freeze({
    list,
    has,
    get,
    resolve,
    detect,
    map(record, profileOrId) {
      return mapRecordWithProfile(record, resolve(profileOrId));
    },
  });
}

function isNonEmpty(value) {
  return value !== null && value !== undefined && String(value).trim() !== "";
}

function joinCandidates(candidates, separator) {
  const seen = new Set();
  const parts = [];
  for (const candidate of candidates) {
    const text = String(candidate).trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    parts.push(text);
  }
  return parts.join(separator);
}

function flattenPathValues(values) {
  const flattened = [];
  const stack = [...values].reverse();
  while (stack.length) {
    const value = stack.pop();
    if (Array.isArray(value)) {
      for (let index = value.length - 1; index >= 0; index -= 1) stack.push(value[index]);
    } else if (value !== null && value !== undefined && typeof value !== "object") {
      flattened.push(value);
    }
  }
  return flattened;
}

function extractCsvField(indexed, field, config) {
  const seenAliases = new Set();
  const candidates = [];
  for (const alias of config.aliases) {
    const normalized = normalizeHeader(alias);
    if (seenAliases.has(normalized)) continue;
    seenAliases.add(normalized);
    const value = indexed.get(normalized);
    if (isNonEmpty(value)) candidates.push(value);
  }
  if (!candidates.length) return "";
  if (config.mode === "join") return joinCandidates(candidates, config.separator);
  if (field === "gtin") {
    const valid = candidates.find((value) => normalizeGTIN(value));
    return valid ?? candidates[0];
  }
  return candidates[0];
}

function extractPathField(record, field, config) {
  const candidates = [];
  for (const path of config.paths) {
    const values = flattenPathValues(valuesAtPath(record, path));
    for (const value of values) {
      if (isNonEmpty(value)) candidates.push(value);
    }
  }
  if (!candidates.length) return "";
  if (config.mode === "join") return joinCandidates(candidates, config.separator);
  if (field === "gtin") {
    const valid = candidates.find((value) => normalizeGTIN(value));
    return valid ?? candidates[0];
  }
  return candidates[0];
}

function mapRecordWithProfile(record, profile) {
  const mapped = { source: profile.source };
  const sourceRecord = isRecord(record) ? record : {};
  const csv = profile.format === "csv";
  const indexed = csv
    ? new Map(Object.entries(sourceRecord).map(([key, value]) => [normalizeHeader(key), value]))
    : null;
  for (const field of CATALOG_PROFILE_FIELDS) {
    let value = "";
    const config = profile.fields[field];
    if (config) {
      value = csv ? extractCsvField(indexed, field, config) : extractPathField(sourceRecord, field, config);
      if (value !== "" && TEXT_TRIMMED_FIELDS.has(field)) value = String(value).trim();
    }
    mapped[field] = value;
  }
  return mapped;
}

const builtinRegistry = compileRegistry(BUILTIN_CATALOG_PROFILES);
let activeRegistry = builtinRegistry;

export function listCatalogProfiles(options = {}) {
  return activeRegistry.list(options);
}

export function hasCatalogProfile(id) {
  return activeRegistry.has(id);
}

export function getCatalogProfile(id) {
  return activeRegistry.get(id);
}

export function resolveCatalogProfile(profileOrId) {
  return activeRegistry.resolve(profileOrId);
}

export function detectCatalogProfile(headers, options = {}) {
  const resolvedOptions = typeof options === "string" ? { requested: options } : options;
  return activeRegistry.detect(headers, resolvedOptions);
}

/** Detection restricted to the built-in profiles, used by the legacy CSV facade. */
export function detectBuiltinCatalogProfile(headers, options = {}) {
  const resolvedOptions = typeof options === "string" ? { requested: options } : options;
  return builtinRegistry.detect(headers, resolvedOptions);
}

/** Registers a validated custom profile in the active in-memory registry. */
export function registerCatalogProfile(profile) {
  const normalized = validateCatalogProfile(profile);
  const existing = activeRegistry.list();
  if (existing.some((candidate) => candidate.id === normalized.id)) {
    throw profileError(`El perfil «${normalized.id}» está registrado más de una vez.`, {
      code: "duplicate_profile",
      format: normalized.format,
    });
  }
  activeRegistry = compileRegistry([...existing, normalized]);
  return normalized;
}

/** Creates an isolated profile registry; built-ins are used when no list is supplied. */
export function createCatalogProfileRegistry(profiles = BUILTIN_CATALOG_PROFILES) {
  if (!Array.isArray(profiles)) {
    throw profileError("El registro de perfiles debe recibir una lista de perfiles.");
  }
  return compileRegistry(profiles);
}

/** Maps one record (CSV row, JSON object or XML-shaped object) using a declarative profile. */
export function mapCatalogRecord(record, profileOrId) {
  return activeRegistry.map(record, profileOrId);
}

export function mapCatalogRecordWithRegistry(record, profileOrId, registry) {
  return registry.map(record, profileOrId);
}
