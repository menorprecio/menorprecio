import test from "node:test";
import assert from "node:assert/strict";
import { CatalogFormatError } from "../js/catalog/errors.js";
import { parseJSONDocument, readJSONDocument, selectJSONRecords } from "../js/catalog/json.js";
import { DEFAULT_CATALOG_LIMITS, resolveCatalogLimits } from "../js/catalog/limits.js";
import { selectPathRecords, valuesAtPath } from "../js/catalog/path.js";

function expectFormatError(fn, code, format = "json") {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof CatalogFormatError, `Se esperaba CatalogFormatError y llegó ${error}`);
    assert.equal(error.code, code);
    if (format) assert.equal(error.format, format);
    return true;
  });
}

test("JSON reader parses a root array and preserves scalar values", () => {
  const text = '\uFEFF  [{"id":"a-1","gtin":"4006381333931","price":10.5,"active":true,"note":null}]  ';
  const document = parseJSONDocument(text);
  assert.equal(document.value.length, 1);
  assert.equal(document.value[0].id, "a-1");
  assert.equal(document.value[0].gtin, "4006381333931");
  assert.equal(document.value[0].price, 10.5);
  assert.equal(document.value[0].active, true);
  assert.equal(document.value[0].note, null);

  const read = readJSONDocument(text);
  assert.equal(read.recordPath, "$");
  assert.equal(read.matched, true);
  assert.equal(read.records.length, 1);
  assert.equal(read.records[0].id, "a-1");
});

test("JSON reader selects nested records through arrays without guessing paths", () => {
  const text = JSON.stringify({
    data: {
      groups: [
        { items: [{ id: "a" }, { id: "b" }] },
        { items: [{ id: "c" }] },
      ],
    },
  });
  const read = readJSONDocument(text, { recordsPath: "data.groups.items" });
  assert.equal(read.recordPath, "data.groups.items");
  assert.deepEqual(read.records.map((record) => record.id), ["a", "b", "c"]);
  const matchedArrays = valuesAtPath(JSON.parse(text), "$.data.groups.items");
  assert.equal(matchedArrays.length, 2);
  assert.deepEqual(matchedArrays.map((items) => items.length), [2, 1]);
  assert.deepEqual(selectJSONRecords(JSON.parse(text), "data.groups.items").records.map((record) => record.id), ["a", "b", "c"]);
});

test("JSON reader distinguishes a missing path from an empty record list", () => {
  const empty = readJSONDocument('{"data":{"items":[]}}', { recordsPath: "data.items" });
  assert.equal(empty.matched, true);
  assert.deepEqual(empty.records, []);

  const emptyRoot = readJSONDocument("[]");
  assert.equal(emptyRoot.matched, true);
  assert.deepEqual(emptyRoot.records, []);

  assert.deepEqual(selectPathRecords({ a: [] }, "a"), { records: [], matched: true });
  assert.deepEqual(selectPathRecords({}, "a"), { records: [], matched: false });
  expectFormatError(
    () => readJSONDocument('{"data":{"items":[]}}', { recordsPath: "data.missing" }),
    "records_path_not_found",
  );
});

test("JSON reader requires a root array when no explicit recordsPath is supplied", () => {
  expectFormatError(() => readJSONDocument('{"items":[{"id":"a"}]}'), "records_root_not_array");
  expectFormatError(() => readJSONDocument('"texto"'), "records_root_not_array");
  expectFormatError(() => readJSONDocument("42"), "records_root_not_array");
  expectFormatError(() => readJSONDocument("null"), "records_root_not_array");

  const explicit = readJSONDocument('{"items":[{"id":"a"}]}', { recordsPath: "items" });
  assert.deepEqual(explicit.records, [{ id: "a" }]);
  const explicitRootArray = readJSONDocument('[{"id":"a"}]', { recordsPath: "$" });
  assert.deepEqual(explicitRootArray.records, [{ id: "a" }]);
});

test("JSON reader rejects empty, malformed and path-invalid documents", () => {
  expectFormatError(() => parseJSONDocument(""), "empty_file");
  expectFormatError(() => parseJSONDocument(" \n\t "), "empty_file");
  expectFormatError(() => parseJSONDocument('{"a":}'), "invalid_json");
  expectFormatError(() => readJSONDocument('[{"a":1},]'), "invalid_json");
  expectFormatError(() => readJSONDocument("[]", { recordsPath: "" }), "invalid_path", null);
  expectFormatError(() => readJSONDocument("[]", { recordsPath: "a..b" }), "invalid_path", null);
  expectFormatError(() => readJSONDocument("[]", { recordsPath: "$." }), "invalid_path", null);
});

test("JSON syntax errors never expose source values through the public error", () => {
  const secretUrl = "https://shop.example.test/private?token=SECRET-TOKEN";
  const text = `{"url":"${secretUrl}","price": }`;
  assert.throws(
    () => parseJSONDocument(text),
    (error) => {
      assert.ok(error instanceof CatalogFormatError);
      assert.equal(error.code, "invalid_json");
      assert.equal(error.format, "json");
      if (error.line !== null) assert.ok(Number.isInteger(error.line) && error.line >= 1);
      if (error.column !== null) assert.ok(Number.isInteger(error.column) && error.column >= 1);
      assert.equal(error.message.includes("SECRET-TOKEN"), false);
      assert.equal(error.message.includes("shop.example.test"), false);
      assert.equal(error.cause, undefined);
      return true;
    },
  );
});

test("JSON reader blocks prototype-polluting paths and does not pollute prototypes", () => {
  const text = JSON.stringify([
    JSON.parse('{"__proto__":{"polluted":"json"},"constructor":{"prototype":{"polluted":"json"}},"safe":1}'),
  ]);
  const read = readJSONDocument(text);
  assert.equal(read.records.length, 1);
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);

  for (const path of ["__proto__", "constructor", "prototype", "safe.__proto__.polluted", "constructor.prototype.polluted"]) {
    expectFormatError(() => valuesAtPath(read.records[0], path), "invalid_path", null);
    expectFormatError(() => readJSONDocument(text, { recordsPath: path }), "invalid_path", null);
  }
});

test("JSON reader enforces character, node, depth and record limits", () => {
  expectFormatError(() => parseJSONDocument("[1,2,3]", { limits: { maxCharacters: 3 } }), "file_too_large");
  expectFormatError(() => parseJSONDocument("[[1]]", { limits: { maxDepth: 1 } }), "json_limit_exceeded");
  assert.equal(parseJSONDocument("[[1]]", { limits: { maxDepth: 2 } }).value[0][0], 1);
  expectFormatError(() => parseJSONDocument("[1,2,3]", { limits: { maxNodes: 3 } }), "json_limit_exceeded");
  expectFormatError(
    () => readJSONDocument('[{"id":1},{"id":2}]', { limits: { maxRecords: 1 } }),
    "record_limit_exceeded",
  );
  assert.equal(readJSONDocument('[{"id":1},{"id":2}]', { limits: { maxRecords: 2 } }).records.length, 2);
});

test("catalog limits resolve conservatively and reject invalid overrides", () => {
  assert.equal(Object.isFrozen(DEFAULT_CATALOG_LIMITS), true);
  const resolved = resolveCatalogLimits({ maxDepth: 8 });
  assert.equal(Object.isFrozen(resolved), true);
  assert.equal(resolved.maxDepth, 8);
  assert.equal(resolved.maxNodes, DEFAULT_CATALOG_LIMITS.maxNodes);
  assert.equal(DEFAULT_CATALOG_LIMITS.maxDepth, 64);

  assert.throws(() => resolveCatalogLimits(null), TypeError);
  assert.throws(() => resolveCatalogLimits([]), TypeError);
  assert.throws(() => resolveCatalogLimits({ maxDepth: 0 }), RangeError);
  assert.throws(() => resolveCatalogLimits({ maxBytes: -1 }), RangeError);
  assert.throws(() => resolveCatalogLimits({ maxNodes: 1.5 }), RangeError);
  assert.throws(() => resolveCatalogLimits({ maxRecords: "10" }), RangeError);
});
