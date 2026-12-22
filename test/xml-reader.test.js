import test from "node:test";
import assert from "node:assert/strict";
import { CatalogFormatError } from "../js/catalog/errors.js";
import { parseXMLDocument, readXMLDocument } from "../js/catalog/xml.js";

function expectFormatError(fn, code, format = "xml") {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof CatalogFormatError, `Se esperaba CatalogFormatError y llegó ${error}`);
    assert.equal(error.code, code);
    if (format) assert.equal(error.format, format);
    return true;
  });
}

test("XML reader parses the supported subset with attributes, CDATA, entities and repeated elements", () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!-- catálogo ficticio de prueba -->
<catalogo xmlns:g="urn:ejemplo">
  <producto id="p1" estado="nuevo">
    <nombre>Uno &amp; dos &lt;tres&gt; &quot;cuatro&quot; &apos;cinco&apos;</nombre>
    <g:precio moneda="EUR">10,50</g:precio>
    <descripcion><![CDATA[Detalle <b>sin interpretar</b> & texto]]></descripcion>
    <codigo>&#65;&#x42;&#x1F600;</codigo>
    <vacio/>
    <etiqueta>uno</etiqueta>
    <etiqueta>dos</etiqueta>
    <mixto>hola <b>mundo</b> fin</mixto>
  </producto>
</catalogo>`;
  const document = parseXMLDocument(xml);
  assert.equal(document.root.name, "catalogo");
  assert.equal(document.root.attributes["xmlns:g"], "urn:ejemplo");

  const read = readXMLDocument(xml, { recordsPath: "catalogo.producto" });
  assert.equal(read.matched, true);
  assert.equal(read.recordPath, "catalogo.producto");
  assert.equal(read.records.length, 1);

  const product = read.records[0];
  assert.equal(product["@id"], "p1");
  assert.equal(product["@estado"], "nuevo");
  assert.equal(product.nombre, 'Uno & dos <tres> "cuatro" \'cinco\'');
  assert.equal(product["g:precio"]["@moneda"], "EUR");
  assert.equal(product["g:precio"]["#text"], "10,50");
  assert.equal(product.descripcion, "Detalle <b>sin interpretar</b> & texto");
  assert.equal(product.codigo, "AB😀");
  assert.equal(product.vacio, "");
  assert.deepEqual(product.etiqueta, ["uno", "dos"]);
  assert.equal(product.mixto.b, "mundo");
  assert.equal(product.mixto["#text"], "hola  fin");
});

test("XML reader selects one or many records and leaves records unset without a path", () => {
  const single = readXMLDocument("<catalogo><producto><nombre>Uno</nombre></producto></catalogo>", {
    recordsPath: "catalogo.producto",
  });
  assert.equal(single.records.length, 1);
  assert.equal(single.records[0].nombre, "Uno");

  const many = readXMLDocument(
    "<catalogo><producto><id>1</id></producto><producto><id>2</id></producto></catalogo>",
    { recordsPath: "$.catalogo.producto" },
  );
  assert.deepEqual(many.records.map((record) => record.id), ["1", "2"]);

  const treeOnly = readXMLDocument("<catalogo><producto><id>1</id></producto></catalogo>");
  assert.equal(treeOnly.matched, false);
  assert.equal(treeOnly.records, null);
  assert.equal(treeOnly.recordPath, null);
  assert.equal(treeOnly.value.catalogo.producto.id, "1");

  expectFormatError(
    () => readXMLDocument("<catalogo><producto/></catalogo>", { recordsPath: "catalogo.ausente" }),
    "records_path_not_found",
  );
});

test("XML reader rejects DOCTYPE, external entities, billion laughs and undeclared entities", () => {
  const documents = [
    '<!DOCTYPE catalogo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><catalogo>&xxe;</catalogo>',
    '<!DOCTYPE catalogo [<!ENTITY risa "jaja"><!ENTITY risa2 "&risa;&risa;&risa;&risa;">]><catalogo>&risa2;</catalogo>',
    '<!DOCTYPE catalogo SYSTEM "https://example.test/feed.dtd"><catalogo/>',
  ];
  for (const xml of documents) {
    expectFormatError(() => parseXMLDocument(xml), "unsupported_doctype");
  }

  expectFormatError(() => parseXMLDocument("<!doctype catalogo><catalogo/>"), "unsupported_declaration");
  expectFormatError(() => parseXMLDocument("<catalogo>&xxe;</catalogo>"), "unsupported_entity");
  expectFormatError(() => parseXMLDocument("<catalogo>&nbsp;</catalogo>"), "unsupported_entity");
  expectFormatError(() => parseXMLDocument('<catalogo><!ENTITY x "y"></catalogo>'), "unsupported_declaration");
  expectFormatError(() => parseXMLDocument('<catalogo x="&xxe;"/>'), "unsupported_entity");
});

test("XML reader rejects malformed documents and invalid character references", () => {
  const malformed = [
    "<a><b></a>",
    "<a><b></b>",
    "<a></b>",
    "<a x=\"1\" x=\"2\"/>",
    "<a x=1/>",
    "<a x=\"1\"y=\"2\"/>",
    "<a x=\"<\"/>",
    "<a/><b/>",
    "<a/>fin",
    "<!-- solo un comentario -->",
    "<a><!-- comentario sin cerrar </a>",
    "<a><!-- doble -- guion --></a>",
    "<a><![CDATA[sin cerrar</a>",
    "<a>texto ]]> sin escapar</a>",
    "<a>&amp</a>",
    "<a>&;</a>",
    "<a>&#x110000;</a>",
    "<a>&#0;</a>",
    "<a>&#xD800;</a>",
    "<a>&#xFFFF;</a>",
    "<a>\u0001</a>",
    "<a>\u0000</a>",
    "<?xml version=\"1.0\"",
    "<![CDATA[fuera del raíz]]>",
    "<a",
    "<a / >",
    "</a>",
    "texto antes del raíz<a/>",
  ];
  for (const xml of malformed) {
    assert.throws(
      () => parseXMLDocument(xml),
      (error) => error instanceof CatalogFormatError
        && ["invalid_xml", "unsupported_declaration", "unsupported_entity"].includes(error.code),
      `El XML malformado debía rechazarse: ${JSON.stringify(xml)}`,
    );
  }

  expectFormatError(() => parseXMLDocument(""), "empty_file");
  expectFormatError(() => parseXMLDocument(" \r\n\t "), "empty_file");
  expectFormatError(() => parseXMLDocument("   \u0001  "), "invalid_xml");
});

test("XML errors report line and column without exposing attribute values", () => {
  const secretUrl = "https://secreto.example.test/feed?token=SECRET-XML";
  const xml = `<catalogo>\n  <producto url="${secretUrl}" precio=10></producto>\n</catalogo>`;
  assert.throws(
    () => parseXMLDocument(xml),
    (error) => {
      assert.ok(error instanceof CatalogFormatError);
      assert.equal(error.code, "invalid_xml");
      assert.equal(error.format, "xml");
      assert.equal(error.line, 2);
      assert.ok(Number.isInteger(error.column) && error.column > 0);
      assert.match(error.message, /línea 2, columna \d+/);
      assert.equal(error.message.includes("SECRET-XML"), false);
      assert.equal(error.message.includes("secreto.example.test"), false);
      return true;
    },
  );

  assert.throws(
    () => parseXMLDocument("<a>\n  <b>\n</a>"),
    (error) => error instanceof CatalogFormatError && error.line === 3 && error.column === 5,
  );
});

test("XML reader rejects non-UTF-8 encoding declarations and accepts UTF-8 variants", () => {
  assert.equal(parseXMLDocument('<?xml version="1.0" encoding="utf-8"?><a/>').root.name, "a");
  assert.equal(parseXMLDocument("<?xml version='1.0' encoding='UTF-8'?><a/>").root.name, "a");
  assert.equal(parseXMLDocument('<?xml version="1.0"?><a/>').root.name, "a");

  expectFormatError(
    () => parseXMLDocument('<?xml version="1.0" encoding="ISO-8859-1"?><a/>'),
    "unsupported_encoding",
  );
  expectFormatError(
    () => parseXMLDocument('<?xml version="1.0" encoding="UTF-16"?><a/>'),
    "unsupported_encoding",
  );
});

test("XML reader enforces character, depth, node and record limits", () => {
  expectFormatError(() => parseXMLDocument("<a/>", { limits: { maxCharacters: 2 } }), "file_too_large");
  expectFormatError(
    () => parseXMLDocument("<a><b><c/></b></a>", { limits: { maxDepth: 2 } }),
    "xml_limit_exceeded",
  );
  assert.equal(parseXMLDocument("<a><b><c/></b></a>", { limits: { maxDepth: 3 } }).root.name, "a");
  expectFormatError(
    () => parseXMLDocument("<r><a/><b/><c/></r>", { limits: { maxNodes: 3 } }),
    "xml_limit_exceeded",
  );
  expectFormatError(
    () => readXMLDocument("<r><p/><p/><p/></r>", { recordsPath: "r.p", limits: { maxRecords: 2 } }),
    "record_limit_exceeded",
  );
  assert.equal(
    readXMLDocument("<r><p/><p/><p/></r>", { recordsPath: "r.p", limits: { maxRecords: 3 } }).records.length,
    3,
  );
});

test("XML reader does not pollute prototypes and blocks dangerous paths", () => {
  const xml = `<r>
    <__proto__><polluted>xml</polluted></__proto__>
    <constructor><prototype><polluted>xml</polluted></prototype></constructor>
    <seguro>1</seguro>
  </r>`;
  const document = parseXMLDocument(xml);
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal(Object.getPrototypeOf(document.value), null);
  assert.equal(document.value.r["__proto__"].polluted, "xml");

  for (const path of ["r.__proto__", "r.constructor", "r.seguro.__proto__", "r.constructor.prototype.polluted"]) {
    expectFormatError(() => readXMLDocument(xml, { recordsPath: path }), "invalid_path", null);
  }
});
