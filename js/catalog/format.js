import { parseCSV } from "./csv.js";
import { CatalogFormatError } from "./errors.js";
import { readJSONDocument } from "./json.js";
import { DEFAULT_CATALOG_LIMITS, resolveCatalogLimits } from "./limits.js";
import { readXMLDocument } from "./xml.js";

const SUPPORTED_FORMATS = new Set(["csv", "json", "xml"]);

function asUint8Array(buffer) {
  if (buffer instanceof Uint8Array) return buffer;
  if (buffer instanceof ArrayBuffer) return new Uint8Array(buffer);
  if (ArrayBuffer.isView(buffer)) return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  throw new TypeError("El contenido del catálogo debe ser un ArrayBuffer o una vista de bytes.");
}

function isZipSignature(bytes) {
  return bytes.length >= 4
    && bytes[0] === 0x50
    && bytes[1] === 0x4b
    && ((bytes[2] === 0x03 && bytes[3] === 0x04)
      || (bytes[2] === 0x05 && bytes[3] === 0x06)
      || (bytes[2] === 0x07 && bytes[3] === 0x08));
}

function isUtf32Bom(bytes) {
  return bytes.length >= 4
    && ((bytes[0] === 0xff && bytes[1] === 0xfe && bytes[2] === 0x00 && bytes[3] === 0x00)
      || (bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0xfe && bytes[3] === 0xff));
}

function isUtf16Bom(bytes) {
  return bytes.length >= 2
    && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff));
}

/** Decodes a local file strictly as UTF-8 and rejects common unsupported containers. */
export function decodeCatalogBuffer(buffer, { maxBytes = DEFAULT_CATALOG_LIMITS.maxBytes } = {}) {
  const bytes = asUint8Array(buffer);
  if (!Number.isInteger(maxBytes) || maxBytes < 1) throw new RangeError("El límite maxBytes debe ser un entero positivo.");
  if (bytes.length > maxBytes) {
    throw new CatalogFormatError("El archivo supera el tamaño máximo permitido.", {
      code: "file_too_large",
    });
  }
  if (isZipSignature(bytes)) {
    throw new CatalogFormatError("El archivo parece un ZIP/XLSX; descomprímelo y expórtalo como CSV, JSON o XML.", {
      code: "unsupported_zip",
    });
  }
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    throw new CatalogFormatError("El archivo parece GZIP; descomprímelo antes de importarlo.", {
      code: "unsupported_gzip",
    });
  }
  if (isUtf32Bom(bytes)) {
    throw new CatalogFormatError("El archivo parece UTF-32; expórtalo como UTF-8.", {
      code: "unsupported_encoding",
    });
  }
  if (isUtf16Bom(bytes)) {
    throw new CatalogFormatError("El archivo parece UTF-16; expórtalo como UTF-8.", {
      code: "unsupported_encoding",
    });
  }
  if (bytes.includes(0)) {
    throw new CatalogFormatError("El archivo contiene bytes nulos y parece UTF-16/UTF-32 o binario; expórtalo como UTF-8.", {
      code: "unsupported_encoding",
    });
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^\uFEFF/, "");
  } catch (error) {
    throw new CatalogFormatError("La codificación del archivo no es UTF-8 válida; expórtalo como UTF-8.", {
      code: "invalid_encoding",
      cause: error,
    });
  }
}

function firstSignificantIndex(text) {
  let index = 0;
  while (index < text.length) {
    while (index < text.length && /\s/.test(text[index])) index += 1;
    if (text.startsWith("<?", index)) {
      const end = text.indexOf("?>", index + 2);
      if (end === -1) break;
      index = end + 2;
      continue;
    }
    if (text.startsWith("<!--", index)) {
      const end = text.indexOf("-->", index + 4);
      if (end === -1) break;
      index = end + 3;
      continue;
    }
    break;
  }
  return index;
}

function isCompleteJSON(text) {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

function firstNonEmptyLines(text, limit) {
  const lines = [];
  let start = 0;
  for (let index = 0; index <= text.length && lines.length < limit; index += 1) {
    const atEnd = index === text.length;
    const char = text[index];
    if (!atEnd && char !== "\n" && char !== "\r") continue;
    const line = text.slice(start, index).trim();
    if (line) lines.push(line);
    if (!atEnd && char === "\r" && text[index + 1] === "\n") index += 1;
    start = index + 1;
  }
  return lines;
}

function looksLikeJSONL(text) {
  const lines = firstNonEmptyLines(text, 2);
  if (lines.length < 2) return false;
  const first = isCompleteJSON(lines[0]);
  if (!first.ok || first.value === null || typeof first.value !== "object") return false;
  return isCompleteJSON(lines[1]).ok;
}

/**
 * Detects the serialization by content: XML, JSON, JSONL or CSV.
 * Extensions are never trusted for this decision.
 */
export function detectCatalogFormat(text) {
  const input = String(text ?? "").replace(/^\uFEFF/, "");
  if (!input.trim()) throw new CatalogFormatError("El archivo está vacío.", { code: "empty_file" });
  const start = firstSignificantIndex(input);
  if (start >= input.length) return "xml";
  const first = input[start];
  if (first === "<") return "xml";
  if (first === "{" || first === "[") return looksLikeJSONL(input) ? "jsonl" : "json";
  return "csv";
}

/** Resolves the serialization selected for a text input, validating basic limits. */
export function resolveCatalogTextFormat(text, { format = "auto", limits = {} } = {}) {
  return resolveTextFormatAndLimits(String(text ?? "").replace(/^\uFEFF/, ""), format, limits).format;
}

function resolveTextFormatAndLimits(input, format, limits) {
  if (!input.trim()) throw new CatalogFormatError("El archivo está vacío.", { code: "empty_file" });
  if (input.includes("\u0000")) {
    throw new CatalogFormatError("El texto contiene caracteres nulos y no es un catálogo de texto UTF-8 válido.", {
      code: "unsupported_encoding",
    });
  }
  const resolvedLimits = resolveCatalogLimits(limits);
  if (input.length > resolvedLimits.maxCharacters) {
    throw new CatalogFormatError("El archivo supera el tamaño máximo permitido.", { code: "file_too_large" });
  }
  const detected = detectCatalogFormat(input);
  const requestedFormat = typeof format === "string" ? format.trim().toLowerCase() : format;
  const selectedFormat = requestedFormat === "auto" ? detected : requestedFormat;
  if (selectedFormat === "jsonl" || (selectedFormat === "json" && detected === "jsonl")) {
    throw new CatalogFormatError("El formato JSONL/NDJSON no está admitido; convierte el archivo en un array JSON.", {
      code: "unsupported_jsonl",
      format: "jsonl",
    });
  }
  if (!SUPPORTED_FORMATS.has(selectedFormat)) {
    throw new CatalogFormatError(`Formato de catálogo no admitido: ${selectedFormat}.`, {
      code: "unsupported_format",
      format: selectedFormat,
    });
  }
  return { format: selectedFormat, limits: resolvedLimits };
}

/** Reads CSV, JSON or XML text without mapping it to canonical catalog fields. */
export function readCatalogText(text, { format = "auto", recordsPath = undefined, limits = {}, delimiter = null } = {}) {
  const input = String(text ?? "").replace(/^\uFEFF/, "");
  const { format: selectedFormat, limits: resolvedLimits } = resolveTextFormatAndLimits(input, format, limits);

  if (selectedFormat === "csv") {
    let parsed;
    try {
      parsed = parseCSV(input, delimiter);
    } catch (error) {
      throw new CatalogFormatError(error instanceof Error ? error.message : "El CSV no es válido.", {
        code: "invalid_csv",
        format: "csv",
        cause: error,
      });
    }
    if (parsed.rows.length > resolvedLimits.maxRecords) {
      throw new CatalogFormatError("El archivo CSV supera el número máximo de registros permitido.", {
        code: "record_limit_exceeded",
        format: "csv",
      });
    }
    return {
      format: "csv",
      encoding: "UTF-8",
      delimiter: parsed.delimiter,
      headers: parsed.headers,
      rows: parsed.rows,
      records: parsed.rows,
      recordPath: null,
    };
  }

  if (selectedFormat === "json") {
    const document = readJSONDocument(input, { recordsPath, limits: resolvedLimits });
    return {
      format: "json",
      encoding: "UTF-8",
      value: document.value,
      records: document.records,
      recordPath: document.recordPath,
    };
  }

  const document = readXMLDocument(input, { recordsPath: recordsPath ?? null, limits: resolvedLimits });
  return {
    format: "xml",
    encoding: "UTF-8",
    root: document.root,
    value: document.value,
    records: document.records,
    recordPath: document.recordPath,
  };
}

/** Decodes a local buffer and reads it as CSV, JSON or XML. */
export function readCatalogBuffer(buffer, options = {}) {
  const limits = resolveCatalogLimits(options.limits);
  const text = decodeCatalogBuffer(buffer, { maxBytes: limits.maxBytes });
  return readCatalogText(text, { ...options, limits });
}
