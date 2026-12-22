import { CatalogFormatError } from "./errors.js";

const DANGEROUS_SEGMENTS = new Set(["__proto__", "prototype", "constructor"]);

export function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function pathSegments(path) {
  if (typeof path !== "string" || !path.trim()) {
    throw new CatalogFormatError("La ruta de campos no es válida.", { code: "invalid_path" });
  }
  let normalized = path.trim();
  if (normalized === "$") return [];
  if (normalized.startsWith("$.")) normalized = normalized.slice(2);
  const segments = normalized.split(".");
  if (segments.some((segment) => !segment || DANGEROUS_SEGMENTS.has(segment))) {
    throw new CatalogFormatError(`La ruta de campos «${path}» no es válida.`, { code: "invalid_path" });
  }
  return segments;
}

function resolvePath(current, segments, index) {
  if (current === null || current === undefined) return [];
  if (index === segments.length) return [current];
  if (Array.isArray(current)) return current.flatMap((item) => resolvePath(item, segments, index));
  if (typeof current !== "object") return [];
  const key = segments[index];
  if (!Object.hasOwn(current, key)) return [];
  return resolvePath(current[key], segments, index + 1);
}

/** Returns every value selected by a dot path; arrays are traversed transparently. */
export function valuesAtPath(value, path) {
  return resolvePath(value, pathSegments(path), 0);
}

/**
 * Selects catalog records from a JSON/XML-shaped value.
 * A final array is expanded; a missing path is reported separately from an empty array.
 */
export function selectPathRecords(value, path) {
  const values = valuesAtPath(value, path);
  if (!values.length) return { records: [], matched: false };
  const records = values.flatMap((item) => (Array.isArray(item) ? item : [item]));
  return { records, matched: true };
}
