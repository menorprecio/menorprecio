import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parseCSV } from "../js/catalog/csv.js";
import { CatalogFormatError } from "../js/catalog/errors.js";
import {
  decodeCatalogBuffer,
  detectCatalogFormat,
  readCatalogBuffer,
  readCatalogText,
} from "../js/catalog/format.js";

const fixture = (name) => readFile(new URL(`../fixtures/${name}`, import.meta.url));
const fixtureText = async (name) => (await fixture(name)).toString("utf8");

function expectFormatError(fn, code, format = null) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof CatalogFormatError, `Se esperaba CatalogFormatError y llegó ${error}`);
    assert.equal(error.code, code);
    if (format !== null) assert.equal(error.format, format);
    return true;
  });
}

test("format detection uses content instead of file extensions", () => {
  assert.equal(detectCatalogFormat('{"items":[]}'), "json");
  assert.equal(detectCatalogFormat("\uFEFF  [\n {\"id\":1}\n]"), "json");
  assert.equal(detectCatalogFormat('{\n  "id": 1\n}'), "json");
  assert.equal(detectCatalogFormat('<?xml version="1.0"?>\n<catalogo/>'), "xml");
  assert.equal(detectCatalogFormat("<!-- comentario -->\n<catalogo/>"), "xml");
  assert.equal(detectCatalogFormat("<!-- solo un comentario -->"), "xml");
  assert.equal(detectCatalogFormat('<?xml version="1.0"?>'), "xml");
  assert.equal(detectCatalogFormat("  <catalogo><producto></catalogo>"), "xml");
  assert.equal(detectCatalogFormat("name,price,store,currency\nUno,10,Tienda,EUR\n"), "csv");
  assert.equal(detectCatalogFormat("id;name;price\n1;Uno;10\n"), "csv");
  assert.equal(detectCatalogFormat("id\tname\tprice\n1\tUno\t10\n"), "csv");
  assert.equal(detectCatalogFormat('{"id":1}\n{"id":2}\n'), "jsonl");
  assert.equal(detectCatalogFormat('{"id":1}\r\n\r\n{"id":2}\r\n'), "jsonl");
  assert.equal(detectCatalogFormat('[{"id":1}]\n[{"id":2}]'), "jsonl");
  expectFormatError(() => detectCatalogFormat(""), "empty_file");
  expectFormatError(() => detectCatalogFormat(" \r\n\t"), "empty_file");
});

test("CSV text reading reuses the existing parser without changing its output", async () => {
  for (const name of ["ficticio-generico.csv", "ficticio-awin.csv", "ficticio-tradedoubler.csv"]) {
    const text = await fixtureText(name);
    const expected = parseCSV(text);
    const result = readCatalogText(text);
    assert.equal(result.format, "csv");
    assert.equal(result.encoding, "UTF-8");
    assert.equal(result.delimiter, expected.delimiter);
    assert.deepEqual(result.headers, expected.headers);
    assert.deepEqual(result.rows, expected.rows);
    assert.deepEqual(result.records, expected.rows);
    assert.equal(result.recordPath, null);
    assert.ok(result.records.length >= 2, `${name} debe conservar sus filas`);
  }

  const tsv = "\uFEFFid\tname\tprice\n1\tUno\t10\n";
  const tabbed = readCatalogText(tsv);
  assert.equal(tabbed.delimiter, "\t");
  assert.equal(tabbed.records.length, 1);
  assert.equal(tabbed.records[0].name, "Uno");

  const headerOnly = readCatalogText("name,price\n");
  assert.equal(headerOnly.format, "csv");
  assert.deepEqual(headerOnly.records, []);
});

test("CSV text reading reports format errors without leaking cell values", () => {
  let error;
  try {
    readCatalogText('name,price\n"Producto secreto con coma,10');
  } catch (caught) {
    error = caught;
  }
  assert.ok(error instanceof CatalogFormatError);
  assert.equal(error.code, "invalid_csv");
  assert.equal(error.format, "csv");
  assert.equal(error.message.includes("Producto secreto"), false);
  expectFormatError(
    () => readCatalogText("name,price\nUno,10\nDos,20\n", { limits: { maxRecords: 1 } }),
    "record_limit_exceeded",
    "csv",
  );
});

test("JSON text reading supports root arrays and explicit nested record paths", async () => {
  const jsonText = await fixtureText("ficticio-catalogo.json");
  const read = readCatalogText(jsonText);
  assert.equal(read.format, "json");
  assert.equal(read.encoding, "UTF-8");
  assert.equal(read.recordPath, "$");
  assert.equal(read.records.length, 2);
  assert.equal(read.records[0].id, "demo-json-001");
  assert.equal(read.records[0].price.amount, 249.9);
  assert.equal(read.records[0].price.currency, "EUR");
  assert.equal(read.records[1].gtin, "96385074");

  const nested = readCatalogText('{"payload":{"items":[{"id":"a"}]}}', { recordsPath: "payload.items" });
  assert.equal(nested.recordPath, "payload.items");
  assert.deepEqual(nested.records, [{ id: "a" }]);

  const explicit = readCatalogText('[{"id":1}]', { format: " JSON " });
  assert.equal(explicit.format, "json");
  assert.deepEqual(explicit.records, [{ id: 1 }]);
});

test("JSON text reading rejects JSONL, missing paths, malformed JSON and unsupported formats", () => {
  expectFormatError(() => readCatalogText('{"items":[]}'), "records_root_not_array", "json");
  expectFormatError(() => readCatalogText('{"id":1}\n{"id":2}\n'), "unsupported_jsonl", "jsonl");
  expectFormatError(() => readCatalogText('{"id":1}\n{"id":2}\n', { format: "json" }), "unsupported_jsonl", "jsonl");
  expectFormatError(() => readCatalogText("x", { format: "jsonl" }), "unsupported_jsonl", "jsonl");
  expectFormatError(() => readCatalogText('{"items":[}'), "invalid_json", "json");
  expectFormatError(() => readCatalogText('{"items":[]}', { recordsPath: "data.items" }), "records_path_not_found", "json");
  expectFormatError(() => readCatalogText("[]", { format: "yaml" }), "unsupported_format", "yaml");
});

test("XML text reading returns the tree and selected records without guessing a record path", async () => {
  const xmlText = await fixtureText("ficticio-catalogo.xml");
  const tree = readCatalogText(xmlText);
  assert.equal(tree.format, "xml");
  assert.equal(tree.encoding, "UTF-8");
  assert.equal(tree.root.name, "catalogo");
  assert.equal(tree.records, null);
  assert.equal(tree.recordPath, null);

  const read = readCatalogText(xmlText, { recordsPath: "catalogo.producto" });
  assert.equal(read.records.length, 2);
  assert.equal(read.records[0]["@id"], "demo-xml-001");
  assert.equal(read.records[0].precio["@moneda"], "EUR");
  assert.equal(read.records[0].precio["#text"], "249.90");
  assert.equal(read.records[1].gtin, "96385074");
  assert.equal(read.records[1].envio, "4.99");

  expectFormatError(() => readCatalogText("<catalogo><producto></catalogo>"), "invalid_xml", "xml");
  expectFormatError(() => readCatalogText("<!DOCTYPE catalogo><catalogo/>"), "unsupported_doctype", "xml");
  expectFormatError(
    () => readCatalogText("<catalogo/>", { recordsPath: "catalogo.producto" }),
    "records_path_not_found",
    "xml",
  );
});

test("malformed XML or JSON is never silently reinterpreted as CSV", () => {
  expectFormatError(() => readCatalogText('{"secret":"https://example.test/a"'), "invalid_json", "json");
  expectFormatError(() => readCatalogText("<catalogo><producto>"), "invalid_xml", "xml");
  expectFormatError(() => readCatalogText("<!-- solo un comentario -->"), "invalid_xml", "xml");
  expectFormatError(() => readCatalogText('<?xml version="1.0"?>'), "invalid_xml", "xml");
});

test("buffer decoding accepts UTF-8 with BOM and rejects binary or non-UTF-8 content", () => {
  const bom = decodeCatalogBuffer(Uint8Array.from([0xef, 0xbb, 0xbf, 0x7b, 0x7d]));
  assert.equal(bom, "{}");

  const bytes = Uint8Array.from([0x68, 0x6f, 0x6c, 0x61]);
  assert.equal(decodeCatalogBuffer(bytes), "hola");
  assert.equal(decodeCatalogBuffer(Uint8Array.from(bytes).buffer), "hola");
  const padded = Uint8Array.from([0xff, 0xff, 0x68, 0x6f, 0x6c, 0x61, 0xff]);
  assert.equal(decodeCatalogBuffer(new DataView(padded.buffer, 2, 4)), "hola");

  const unsupported = [
    { bytes: [0xff, 0xfe, 0x7b, 0x00, 0x7d, 0x00], code: "unsupported_encoding" },
    { bytes: [0xfe, 0xff, 0x00, 0x7b, 0x00, 0x7d], code: "unsupported_encoding" },
    { bytes: [0xff, 0xfe, 0x00, 0x00, 0x7b, 0x00, 0x00, 0x00], code: "unsupported_encoding" },
    { bytes: [0x00, 0x00, 0xfe, 0xff, 0x00, 0x00, 0x00, 0x7b], code: "unsupported_encoding" },
    { bytes: [0x7b, 0x00, 0x7d, 0x00], code: "unsupported_encoding" },
    { bytes: [0x61, 0x00, 0x62], code: "unsupported_encoding" },
    { bytes: [0x50, 0x4b, 0x03, 0x04, 0x14, 0x00], code: "unsupported_zip" },
    { bytes: [0x50, 0x4b, 0x05, 0x06, 0x00, 0x00], code: "unsupported_zip" },
    { bytes: [0x1f, 0x8b, 0x08, 0x00], code: "unsupported_gzip" },
    { bytes: [0x7b, 0x22, 0xff, 0x22, 0x7d], code: "invalid_encoding" },
  ];
  for (const item of unsupported) {
    expectFormatError(() => decodeCatalogBuffer(Uint8Array.from(item.bytes)), item.code);
  }

  expectFormatError(
    () => decodeCatalogBuffer(Uint8Array.from([0x61, 0x62, 0x63]), { maxBytes: 2 }),
    "file_too_large",
  );
  assert.throws(() => decodeCatalogBuffer("texto"), TypeError);
  assert.throws(() => decodeCatalogBuffer(Uint8Array.from([0x61]), { maxBytes: 0 }), RangeError);
});

test("buffer reading decodes CSV, JSON and XML fixtures end to end", async () => {
  const jsonBuffer = await fixture("ficticio-catalogo.json");
  const jsonRead = readCatalogBuffer(jsonBuffer);
  assert.equal(jsonRead.format, "json");
  assert.equal(jsonRead.records.length, 2);

  const xmlBuffer = await fixture("ficticio-catalogo.xml");
  const xmlRead = readCatalogBuffer(xmlBuffer, { recordsPath: "catalogo.producto" });
  assert.equal(xmlRead.format, "xml");
  assert.equal(xmlRead.records.length, 2);

  const csvBuffer = await fixture("ficticio-generico.csv");
  const csvRead = readCatalogBuffer(csvBuffer);
  assert.equal(csvRead.format, "csv");
  assert.equal(csvRead.records.length, 2);

  const bomJson = Uint8Array.from([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('[{"id":"bom"}]')]);
  assert.equal(readCatalogBuffer(bomJson).records[0].id, "bom");

  expectFormatError(
    () => readCatalogBuffer(jsonBuffer, { limits: { maxRecords: 1 } }),
    "record_limit_exceeded",
    "json",
  );
  expectFormatError(() => readCatalogBuffer(jsonBuffer, { limits: { maxBytes: 10 } }), "file_too_large");
});

test("text reading rejects empty, oversized and NUL-containing input before parsing", () => {
  expectFormatError(() => readCatalogText(""), "empty_file");
  expectFormatError(
    () => readCatalogText("name,price\nUno,10\n", { limits: { maxCharacters: 5 } }),
    "file_too_large",
  );
  expectFormatError(() => readCatalogText("name,price\nU\x00no,10\n"), "unsupported_encoding");
});
