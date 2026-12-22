import { CatalogFormatError } from "./errors.js";
import { resolveCatalogLimits } from "./limits.js";
import { isRecord, selectPathRecords } from "./path.js";

function locationFromOffset(text, offset) {
  const limit = Math.max(0, Math.min(Number.isInteger(offset) ? offset : 0, text.length));
  let line = 1;
  let column = 1;
  for (let index = 0; index < limit; index += 1) {
    const char = text[index];
    if (char === "\n") {
      line += 1;
      column = 1;
    } else if (char === "\r") {
      if (text[index + 1] !== "\n") {
        line += 1;
        column = 1;
      }
    } else {
      column += 1;
    }
  }
  return { line, column };
}

function syntaxErrorLocation(error, text) {
  const message = String(error?.message ?? "");
  const positionMatch = /position (\d+)/i.exec(message);
  const lineColumnMatch = /line (\d+) column (\d+)/i.exec(message);
  const offset = positionMatch ? Number(positionMatch[1]) : null;
  if (lineColumnMatch) {
    return {
      offset,
      line: Number(lineColumnMatch[1]),
      column: Number(lineColumnMatch[2]),
    };
  }
  if (offset !== null) {
    return { offset, ...locationFromOffset(text, offset) };
  }
  return { offset: null, line: null, column: null };
}

function assertJSONLimits(value, limits) {
  let nodes = 0;
  const stack = [{ value, depth: 0 }];
  while (stack.length) {
    const { value: current, depth } = stack.pop();
    nodes += 1;
    if (nodes > limits.maxNodes) {
      throw new CatalogFormatError("El documento JSON supera el número máximo de nodos permitido.", {
        code: "json_limit_exceeded",
        format: "json",
      });
    }
    if (depth > limits.maxDepth) {
      throw new CatalogFormatError("El documento JSON supera la profundidad máxima permitida.", {
        code: "json_limit_exceeded",
        format: "json",
      });
    }
    if (Array.isArray(current)) {
      for (let index = current.length - 1; index >= 0; index -= 1) {
        stack.push({ value: current[index], depth: depth + 1 });
      }
    } else if (isRecord(current)) {
      const keys = Object.keys(current);
      for (let index = keys.length - 1; index >= 0; index -= 1) {
        stack.push({ value: current[keys[index]], depth: depth + 1 });
      }
    }
  }
}

/** Parses JSON without exposing source content in syntax errors. */
export function parseJSONDocument(text, { limits = {} } = {}) {
  const input = String(text ?? "").replace(/^\uFEFF/, "");
  if (!input.trim()) {
    throw new CatalogFormatError("El documento JSON está vacío.", { code: "empty_file", format: "json" });
  }
  const resolvedLimits = resolveCatalogLimits(limits);
  if (input.length > resolvedLimits.maxCharacters) {
    throw new CatalogFormatError("El documento JSON supera el tamaño máximo permitido.", {
      code: "file_too_large",
      format: "json",
    });
  }
  let value;
  try {
    value = JSON.parse(input);
  } catch (error) {
    const location = syntaxErrorLocation(error, input);
    const where = location.line !== null && location.column !== null
      ? ` (línea ${location.line}, columna ${location.column})`
      : "";
    throw new CatalogFormatError(`El JSON no es válido${where}: error de sintaxis.`, {
      code: "invalid_json",
      format: "json",
      ...location,
    });
  }
  assertJSONLimits(value, resolvedLimits);
  return { value };
}

/** Reads a JSON document and selects records from a dot path; `$` selects the root. */
export function readJSONDocument(text, { recordsPath = null, limits = {} } = {}) {
  const resolvedLimits = resolveCatalogLimits(limits);
  const { value } = parseJSONDocument(text, { limits: resolvedLimits });
  const explicitPath = recordsPath !== null && recordsPath !== undefined;
  if (!explicitPath && !Array.isArray(value)) {
    throw new CatalogFormatError("El documento JSON debe ser un array de registros en la raíz o indicar recordsPath.", {
      code: "records_root_not_array",
      format: "json",
    });
  }
  const path = explicitPath ? recordsPath : "$";
  const selection = selectPathRecords(value, path);
  if (!selection.matched) {
    throw new CatalogFormatError(`No se encontraron registros JSON en la ruta «${path}».`, {
      code: "records_path_not_found",
      format: "json",
    });
  }
  if (selection.records.length > resolvedLimits.maxRecords) {
    throw new CatalogFormatError("El documento JSON supera el número máximo de registros permitido.", {
      code: "record_limit_exceeded",
      format: "json",
    });
  }
  return { value, records: selection.records, recordPath: path, matched: true };
}

export function selectJSONRecords(value, recordsPath = "$") {
  return selectPathRecords(value, recordsPath);
}
