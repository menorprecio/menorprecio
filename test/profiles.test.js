import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { CatalogFormatError } from "../js/catalog/errors.js";
import { readCatalogText } from "../js/catalog/format.js";
import { detectSource, mapCatalogRow, recognizedCatalogHeaders } from "../js/catalog/adapters.js";
import {
  BUILTIN_CATALOG_PROFILES,
  CATALOG_PROFILE_FIELDS,
  CATALOG_PROFILE_FORMATS,
  CATALOG_PROFILE_MODES,
  createCatalogProfileRegistry,
  detectCatalogProfile,
  getCatalogProfile,
  hasCatalogProfile,
  listCatalogProfiles,
  mapCatalogRecord,
  registerCatalogProfile,
  resolveCatalogProfile,
  validateCatalogProfile,
} from "../js/catalog/profiles.js";

const fixtureText = (name) => readFile(new URL(`../fixtures/${name}`, import.meta.url), "utf8");

function expectProfileError(fn, code) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof CatalogFormatError, `Se esperaba CatalogFormatError y llegó ${error}`);
    assert.equal(error.code, code);
    return true;
  });
}

function csvProfile(overrides = {}) {
  return {
    id: "prueba-csv",
    version: 1,
    format: "csv",
    source: "generic",
    detection: { priority: 500, rules: [{ all: ["prueba_id"] }], fallback: false },
    recordsPath: "$",
    fields: {
      sourceProductId: { aliases: ["prueba_id"], mode: "first" },
      title: { aliases: ["titulo"], mode: "first" },
      price: { aliases: ["precio"], mode: "first" },
    },
    ...overrides,
  };
}

function jsonProfile(overrides = {}) {
  return {
    id: "prueba-json",
    version: 1,
    format: "json",
    source: "generic",
    detection: { priority: 1000, rules: [], fallback: true },
    recordsPath: "data.items",
    fields: {
      sourceProductId: { paths: ["id"], mode: "first" },
      title: { paths: ["name", "title"], mode: "first" },
      price: { paths: ["price.amount", "price"], mode: "first" },
      currency: { paths: ["price.currency", "currency"], mode: "first" },
      variant: { paths: ["tags", "color"], mode: "join", separator: ", " },
      store: { paths: ["store"], mode: "first" },
    },
    ...overrides,
  };
}

test("built-in profiles are versioned, immutable and limited to the six approved definitions", () => {
  assert.deepEqual(listCatalogProfiles().map((profile) => profile.id), [
    "generico-csv",
    "awin-csv",
    "tradedoubler-csv",
    "admitad-csv",
    "generico-json",
    "generico-xml",
  ]);
  assert.deepEqual(BUILTIN_CATALOG_PROFILES.map((profile) => profile.id), listCatalogProfiles().map((profile) => profile.id));
  assert.equal(listCatalogProfiles({ format: "csv" }).length, 4);
  assert.equal(listCatalogProfiles({ format: "json" }).length, 1);
  assert.equal(listCatalogProfiles({ format: "xml" }).length, 1);
  assert.deepEqual(CATALOG_PROFILE_FORMATS, ["csv", "json", "xml"]);
  assert.deepEqual(CATALOG_PROFILE_MODES, ["first", "join"]);
  assert.equal(CATALOG_PROFILE_FIELDS.includes("sourceProductId"), true);

  for (const profile of BUILTIN_CATALOG_PROFILES) {
    assert.equal(profile.version, 1);
    assert.ok(CATALOG_PROFILE_FORMATS.includes(profile.format));
    assert.equal(Object.isFrozen(profile), true);
    assert.equal(Object.isFrozen(profile.fields), true);
    assert.equal(Object.isFrozen(profile.detection), true);
    assert.equal(Object.isFrozen(profile.detection.rules), true);
    assert.equal(Object.isFrozen(profile.fields.title), true);
    assert.equal(hasCatalogProfile(profile.id), true);
    assert.equal(getCatalogProfile(profile.id), profile);
    assert.equal(resolveCatalogProfile(profile.id), profile);
  }
  assert.equal(getCatalogProfile("generico-csv").source, "generic");
  assert.equal(getCatalogProfile("awin-csv").source, "awin");
  assert.equal(getCatalogProfile("tradedoubler-csv").source, "tradedoubler");
  assert.equal(getCatalogProfile("admitad-csv").source, "admitad");
  assert.equal(getCatalogProfile("generico-json").source, "generic");
  assert.equal(getCatalogProfile("generico-xml").source, "generic");
  assert.equal(getCatalogProfile("generico-json").recordsPath, "$");
  assert.equal(getCatalogProfile("generico-xml").recordsPath, "catalogo.producto");
  assert.equal(BUILTIN_CATALOG_PROFILES.some((profile) => /cj|impact|webgains/i.test(profile.id)), false);
  expectProfileError(() => getCatalogProfile("inexistente"), "unknown_profile");
  assert.equal(hasCatalogProfile("inexistente"), false);
});

test("CSV profiles preserve legacy alias order, join modes and detection priority", () => {
  const generic = getCatalogProfile("generico-csv");
  const awin = getCatalogProfile("awin-csv");
  const tradedoubler = getCatalogProfile("tradedoubler-csv");
  const admitad = getCatalogProfile("admitad-csv");

  assert.deepEqual(generic.fields.sourceProductId.aliases, [
    "productid", "sourceproductid", "id", "sku", "itemid", "merchantproductid", "productcode",
  ]);
  assert.deepEqual(generic.fields.gtin.aliases, ["gtin", "ean", "eangtIN", "upc", "isbn", "barcode"]);
  assert.deepEqual(generic.fields.variant.aliases, [
    "variant", "colour", "color", "size", "capacity", "storage", "variation",
  ]);
  assert.equal(generic.fields.variant.mode, "join");
  assert.equal(generic.fields.variant.separator, " | ");
  assert.deepEqual(generic.fields.variantDetails.aliases, ["variant", "size", "variation"]);
  assert.equal(generic.fields.variantDetails.mode, "join");
  assert.equal(generic.fields.capacity.mode, "first");

  assert.deepEqual(awin.fields.title.aliases, [
    "productname", "title", "name", "productname", "merchantproductname", "producttitle",
  ]);
  assert.deepEqual(awin.fields.gtin.aliases, [
    "ean", "upc", "gtin", "ean", "eangtIN", "upc", "isbn", "barcode",
  ]);
  assert.deepEqual(tradedoubler.fields.store.aliases, [
    "programname", "merchantname", "advertisername",
    "store", "merchant", "merchantname", "advertiser", "advertisername", "programname", "shop", "shopname",
  ]);
  assert.deepEqual(admitad.fields.sourceProductId.aliases, [
    "offer_id", "productid", "sourceproductid", "id", "sku", "itemid", "merchantproductid", "productcode",
  ]);
  assert.deepEqual(admitad.fields.currency.aliases, ["currencyId", "currency", "currencycode", "pricecurrency"]);

  assert.ok(awin.detection.priority < tradedoubler.detection.priority);
  assert.ok(tradedoubler.detection.priority < admitad.detection.priority);
  assert.ok(admitad.detection.priority < generic.detection.priority);
  assert.equal(generic.detection.fallback, true);

  assert.equal(detectCatalogProfile(["product_id", "product_name", "deep_link"]).id, "awin-csv");
  assert.equal(detectCatalogProfile(["product_id", "product_name", "deep_link", "offer_id"]).id, "awin-csv");
  assert.equal(detectCatalogProfile(["productURL", "imageURL"]).id, "tradedoubler-csv");
  assert.equal(detectCatalogProfile(["program_name"]).id, "tradedoubler-csv");
  assert.equal(detectCatalogProfile(["shipping_cost", "offer_id"]).id, "tradedoubler-csv");
  assert.equal(detectCatalogProfile(["offer_id"]).id, "admitad-csv");
  assert.equal(detectCatalogProfile(["title", "price"]).id, "generico-csv");
  assert.equal(detectCatalogProfile([], { format: "json" }).id, "generico-json");
  assert.equal(detectCatalogProfile([], { format: "xml" }).id, "generico-xml");
  assert.equal(detectCatalogProfile([], { requested: "awin" }).id, "awin-csv");
  assert.equal(detectCatalogProfile([], { requested: "awin-csv" }).id, "awin-csv");
  assert.equal(detectCatalogProfile([], { requested: "generic", format: "json" }).id, "generico-json");
  expectProfileError(() => detectCatalogProfile([], { requested: "desconocido" }), "unknown_profile");
  expectProfileError(() => detectCatalogProfile([], { format: "json", requested: "awin-csv" }), "unknown_profile");
  expectProfileError(() => detectCatalogProfile([], { format: "csv", requested: "generico-json" }), "unknown_profile");

  assert.equal(detectSource(["product_id", "product_name", "deep_link", "offer_id"]), "awin");
  assert.equal(detectSource(["productURL", "imageURL", "offer_id"]), "tradedoubler");
  assert.equal(detectSource(["offer_id"]), "admitad");
  assert.equal(detectSource(["title"]), "generic");
  assert.equal(detectSource(["product_id", "product_name", "deep_link"], "generic"), "generic");
  assert.equal(detectSource([], "awin"), "awin");

  const recognized = recognizedCatalogHeaders("generic");
  assert.deepEqual(recognized.get("sourceproductid"), ["productId"]);
  assert.deepEqual(recognized.get("colour"), ["variant", "color"]);
  assert.deepEqual(recognized.get("capacity"), ["variant", "capacity"]);
  assert.deepEqual(recognizedCatalogHeaders("awin").get("deeplink"), ["url"]);
  assert.deepEqual(recognizedCatalogHeaders("admitad").get("vendor"), ["brand"]);
  assert.deepEqual(recognizedCatalogHeaders("desconocido").get("sourceproductid"), ["productId"]);
});

test("CSV facade maps through profiles and preserves legacy field selection and source behavior", async () => {
  const cases = [
    { fixture: "ficticio-generico.csv", source: "generic", profile: "generico-csv" },
    { fixture: "ficticio-awin.csv", source: "awin", profile: "awin-csv" },
    { fixture: "ficticio-tradedoubler.csv", source: "tradedoubler", profile: "tradedoubler-csv" },
  ];
  for (const item of cases) {
    const text = await fixtureText(item.fixture);
    const parsed = parseCsvForTest(text);
    for (const row of parsed.rows) {
      assert.deepEqual(
        mapCatalogRow(row, item.source),
        mapCatalogRecord(row, getCatalogProfile(item.profile)),
        `El perfil ${item.profile} debe conservar el mapeo CSV de ${item.fixture}`,
      );
    }
  }

  const unknown = mapCatalogRow({ title: "Producto", price: "10" }, "desconocido");
  assert.equal(unknown.source, "desconocido");
  assert.equal(unknown.title, "Producto");
  assert.equal(unknown.price, "10");

  const variant = mapCatalogRow({
    variant: "base",
    colour: "negro",
    color: "rojo",
    size: "L",
    capacity: "128 GB",
    storage: "256 GB",
    variation: "pro",
  }, "generic");
  assert.equal(variant.variant, "base | negro | rojo | L | 128 GB | 256 GB | pro");
  assert.equal(variant.variantDetails, "base | L | pro");
  assert.equal(variant.capacity, "128 GB");
  assert.equal(variant.color, "negro");

  const repeatedVariant = mapCatalogRow({ variant: "negro", colour: "negro", color: " negro ", size: "L" }, "generic");
  assert.equal(repeatedVariant.variant, "negro | L");
  assert.equal(repeatedVariant.variantDetails, "negro | L");

  const gtin = mapCatalogRow({ title: "Producto", gtin: "malo", ean: "4006381333931" }, "generic");
  assert.equal(gtin.gtin, "4006381333931");
});

function parseCsvForTest(text) {
  const read = readCatalogText(text, { format: "csv" });
  return read;
}

test("generic JSON and XML profiles select records through their declared paths", async () => {
  const jsonProfileDefinition = getCatalogProfile("generico-json");
  const jsonRead = readCatalogText(await fixtureText("ficticio-catalogo.json"));
  assert.equal(jsonProfileDefinition.recordsPath, "$");
  assert.equal(jsonRead.records.length, 2);
  const jsonFirst = mapCatalogRecord(jsonRead.records[0], jsonProfileDefinition);
  assert.equal(jsonFirst.source, "generic");
  assert.equal(jsonFirst.sourceProductId, "demo-json-001");
  assert.equal(jsonFirst.title, "Teléfono Aurora 8 128 GB negro");
  assert.equal(jsonFirst.brand, "Marca ficticia Norte");
  assert.equal(jsonFirst.model, "Aurora 8 128 GB");
  assert.equal(jsonFirst.gtin, "4006381333931");
  assert.equal(jsonFirst.price, 249.9);
  assert.equal(jsonFirst.currency, "EUR");
  assert.equal(jsonFirst.shipping, 0);
  assert.equal(jsonFirst.availability, "in_stock");
  assert.equal(jsonFirst.store, "Comercio ficticio J");
  assert.equal(jsonFirst.url, "https://shop.example.test/json/001");
  assert.equal(jsonFirst.updatedAt, "2026-01-15");
  assert.equal(jsonFirst.image, "");
  const jsonSecond = mapCatalogRecord(jsonRead.records[1], jsonProfileDefinition);
  assert.equal(jsonSecond.gtin, "96385074");
  assert.equal(jsonSecond.price, 279.9);
  assert.equal(jsonSecond.shipping, 4.99);

  const xmlProfileDefinition = getCatalogProfile("generico-xml");
  const xmlRead = readCatalogText(await fixtureText("ficticio-catalogo.xml"), {
    recordsPath: xmlProfileDefinition.recordsPath,
  });
  assert.equal(xmlProfileDefinition.recordsPath, "catalogo.producto");
  assert.equal(xmlRead.records.length, 2);
  const xmlFirst = mapCatalogRecord(xmlRead.records[0], xmlProfileDefinition);
  assert.equal(xmlFirst.source, "generic");
  assert.equal(xmlFirst.sourceProductId, "demo-xml-001");
  assert.equal(xmlFirst.title, "Teléfono Aurora 8 128 GB negro");
  assert.equal(xmlFirst.brand, "Marca ficticia Norte");
  assert.equal(xmlFirst.model, "Aurora 8 128 GB");
  assert.equal(xmlFirst.gtin, "4006381333931");
  assert.equal(xmlFirst.price, "249.90");
  assert.equal(xmlFirst.currency, "EUR");
  assert.equal(xmlFirst.shipping, "0");
  assert.equal(xmlFirst.availability, "in_stock");
  assert.equal(xmlFirst.store, "Comercio ficticio X");
  assert.equal(xmlFirst.url, "https://shop.example.test/xml/001");
  assert.equal(xmlFirst.updatedAt, "2026-01-15");
  const xmlSecond = mapCatalogRecord(xmlRead.records[1], xmlProfileDefinition);
  assert.equal(xmlSecond.gtin, "96385074");
  assert.equal(xmlSecond.price, "279.90");
  assert.equal(xmlSecond.shipping, "4.99");
});

test("profile validation rejects unknown fields, unsafe paths and ambiguous configurations", () => {
  const normalized = validateCatalogProfile(csvProfile({ fields: { title: { aliases: ["titulo"] } } }));
  assert.equal(normalized.fields.title.mode, "first");
  assert.equal(Object.isFrozen(normalized), true);
  assert.equal(Object.isFrozen(normalized.fields.title.aliases), true);

  const original = jsonProfile();
  const validated = validateCatalogProfile(original);
  assert.notEqual(validated, original);
  assert.equal(Object.isFrozen(original), false);
  assert.equal(validated.recordsPath, "data.items");

  expectProfileError(() => validateCatalogProfile(null), "invalid_profile");
  expectProfileError(() => validateCatalogProfile({ ...csvProfile(), extra: true }), "invalid_profile");
  expectProfileError(() => validateCatalogProfile(csvProfile({ id: "Prueba CSV" })), "invalid_profile");
  expectProfileError(() => validateCatalogProfile(csvProfile({ version: 0 })), "invalid_profile");
  expectProfileError(() => validateCatalogProfile(csvProfile({ version: 1.5 })), "invalid_profile");
  expectProfileError(() => validateCatalogProfile(csvProfile({ format: "yaml" })), "invalid_profile");
  expectProfileError(() => validateCatalogProfile(csvProfile({ source: "auto" })), "invalid_profile");
  expectProfileError(() => validateCatalogProfile(csvProfile({ recordsPath: "otra.ruta" })), "invalid_profile");
  expectProfileError(() => validateCatalogProfile(jsonProfile({ fields: {} })), "invalid_profile");
  expectProfileError(() => validateCatalogProfile(jsonProfile({ fields: { desconocido: { paths: ["x"] } } })), "invalid_profile");
  expectProfileError(() => validateCatalogProfile(jsonProfile({ fields: { title: { paths: ["name"], extra: true } } })), "invalid_profile");
  expectProfileError(() => validateCatalogProfile(jsonProfile({ fields: { title: { paths: ["name"], aliases: ["name"] } } })), "invalid_profile");
  expectProfileError(() => validateCatalogProfile(jsonProfile({ fields: { title: { mode: "first" } } })), "invalid_profile");
  expectProfileError(() => validateCatalogProfile(csvProfile({ fields: { title: { paths: ["name"] } } })), "invalid_profile");
  expectProfileError(() => validateCatalogProfile(jsonProfile({ fields: { title: { aliases: ["name"] } } })), "invalid_profile");
  expectProfileError(() => validateCatalogProfile(jsonProfile({ fields: { title: { paths: ["name"], mode: "last" } } })), "invalid_profile");
  expectProfileError(() => validateCatalogProfile(jsonProfile({ fields: { title: { paths: ["name"], mode: "first", separator: "," } } })), "invalid_profile");
  expectProfileError(() => validateCatalogProfile(jsonProfile({ fields: { title: { paths: ["name"], mode: "join", separator: "" } } })), "invalid_profile");
  expectProfileError(() => validateCatalogProfile(jsonProfile({ fields: { title: { paths: [] } } })), "invalid_profile");
  expectProfileError(() => validateCatalogProfile(jsonProfile({ fields: { title: { paths: ["name", "name"] } } })), "invalid_profile");
  expectProfileError(() => validateCatalogProfile(csvProfile({ fields: { title: { aliases: ["---"] } } })), "invalid_profile");

  expectProfileError(() => validateCatalogProfile(jsonProfile({ detection: { priority: 1, rules: [{ all: [] }] } })), "invalid_profile");
  expectProfileError(() => validateCatalogProfile(jsonProfile({ detection: { priority: 1, rules: [{ all: ["offer_id", "offerid"] }] } })), "invalid_profile");
  expectProfileError(() => validateCatalogProfile(jsonProfile({ detection: { priority: 1, rules: [{ all: ["a"] }, { all: ["A"] }] } })), "invalid_profile");
  expectProfileError(() => validateCatalogProfile(jsonProfile({ detection: { priority: 1, rules: [], fallback: false } })), "invalid_profile");
  expectProfileError(() => validateCatalogProfile(jsonProfile({ detection: { priority: 1, rules: [{ all: ["a"] }], fallback: true } })), "invalid_profile");
  expectProfileError(() => validateCatalogProfile(jsonProfile({ detection: { priority: -1, rules: [{ all: ["a"] }] } })), "invalid_profile");
  expectProfileError(() => validateCatalogProfile(jsonProfile({ detection: { priority: 1, rules: [{ all: ["a"] }], extra: true } })), "invalid_profile");
  expectProfileError(() => validateCatalogProfile(jsonProfile({ detection: { priority: 1, rules: [{ all: ["a"] }], fallback: null } })), "invalid_profile");
  expectProfileError(() => validateCatalogProfile(jsonProfile({ fields: { title: { paths: ["name"], mode: null } } })), "invalid_profile");
  expectProfileError(() => validateCatalogProfile(jsonProfile({ detection: { priority: 1, rules: Array(1) } })), "invalid_profile");
  expectProfileError(() => validateCatalogProfile(jsonProfile({ detection: { priority: 1, rules: [{ all: Array(1) }] } })), "invalid_profile");
  expectProfileError(() => validateCatalogProfile(jsonProfile({ fields: { title: { paths: Array(1) } } })), "invalid_profile");
  expectProfileError(() => validateCatalogProfile(csvProfile({ fields: { title: { aliases: Array(1) } } })), "invalid_profile");

  expectProfileError(() => validateCatalogProfile(jsonProfile({ recordsPath: "__proto__" })), "invalid_path");
  expectProfileError(() => validateCatalogProfile(jsonProfile({ recordsPath: "constructor.prototype.polluted" })), "invalid_path");
  expectProfileError(() => validateCatalogProfile(jsonProfile({ recordsPath: "data..items" })), "invalid_path");
  expectProfileError(() => validateCatalogProfile(jsonProfile({ fields: { title: { paths: ["__proto__"] } } })), "invalid_path");
  expectProfileError(() => validateCatalogProfile(jsonProfile({ fields: { title: { paths: ["a.constructor.prototype"] } } })), "invalid_path");
  expectProfileError(() => validateCatalogProfile(jsonProfile({ fields: { title: { paths: ["data..items"] } } })), "invalid_path");
  expectProfileError(() => validateCatalogProfile(jsonProfile({ fields: { title: { paths: ["$"] } } })), "invalid_profile");
  expectProfileError(() => validateCatalogProfile(jsonProfile({ recordsPath: "" })), "invalid_profile");
  expectProfileError(() => validateCatalogProfile(jsonProfile({ recordsPath: "$." })), "invalid_path");
});

test("isolated profile registries validate custom CSV, JSON and XML profiles and reject ambiguity", () => {
  const customCsv = csvProfile();
  const customJson = jsonProfile();
  const customXml = {
    id: "prueba-xml",
    version: 1,
    format: "xml",
    source: "generic",
    detection: { priority: 1000, rules: [], fallback: true },
    recordsPath: "r.p",
    fields: {
      title: { paths: ["nombre"], mode: "first" },
      variant: { paths: ["etiqueta"], mode: "join", separator: " | " },
      price: { paths: ["precio"], mode: "first" },
      store: { paths: ["tienda"], mode: "first" },
    },
  };

  const csvRegistry = createCatalogProfileRegistry([...BUILTIN_CATALOG_PROFILES, customCsv]);
  assert.equal(csvRegistry.detect(["prueba_id"]).id, "prueba-csv");
  assert.equal(csvRegistry.detect(["title"]).id, "generico-csv");
  assert.deepEqual(csvRegistry.get("prueba-csv"), validateCatalogProfile(customCsv));
  assert.equal(csvRegistry.has("prueba-csv"), true);
  assert.equal(csvRegistry.list({ format: "csv" }).length, 5);
  assert.equal(csvRegistry.map({ prueba_id: "p1", titulo: "Producto", precio: "10" }, "prueba-csv").title, "Producto");
  assert.equal(csvRegistry.map({ prueba_id: "p1", titulo: "Producto", precio: "10" }, "prueba-csv").sourceProductId, "p1");

  const jsonRegistry = createCatalogProfileRegistry([customJson]);
  const jsonRead = readCatalogText('{"data":{"items":[{"id":"j1","name":"Producto","price":{"amount":10,"currency":"EUR"},"tags":["a","b"],"color":"negro","store":"Tienda"}]}}', {
    recordsPath: jsonRegistry.get("prueba-json").recordsPath,
  });
  const jsonMapped = jsonRegistry.map(jsonRead.records[0], "prueba-json");
  assert.equal(jsonMapped.sourceProductId, "j1");
  assert.equal(jsonMapped.title, "Producto");
  assert.equal(jsonMapped.price, 10);
  assert.equal(jsonMapped.currency, "EUR");
  assert.equal(jsonMapped.variant, "a, b, negro");
  assert.equal(jsonMapped.store, "Tienda");
  const scalarPrice = jsonRegistry.map({ id: "j2", name: "Otro", price: 12.5 }, "prueba-json");
  assert.equal(scalarPrice.price, 12.5);
  const repeatedJson = jsonRegistry.map({ id: "j3", name: "Otro", price: 12.5, tags: ["a", "b"], color: "a" }, "prueba-json");
  assert.equal(repeatedJson.variant, "a, b");

  const xmlRegistry = createCatalogProfileRegistry([customXml]);
  const xmlRead = readCatalogText(
    "<r><p><nombre>Producto XML</nombre><etiqueta>uno</etiqueta><etiqueta>dos</etiqueta><precio>10</precio><tienda>Tienda X</tienda></p></r>",
    { recordsPath: xmlRegistry.get("prueba-xml").recordsPath },
  );
  const xmlMapped = xmlRegistry.map(xmlRead.records[0], "prueba-xml");
  assert.equal(xmlMapped.title, "Producto XML");
  assert.equal(xmlMapped.variant, "uno | dos");
  assert.equal(xmlMapped.price, "10");
  assert.equal(xmlMapped.store, "Tienda X");

  expectProfileError(() => createCatalogProfileRegistry([...BUILTIN_CATALOG_PROFILES, getCatalogProfile("awin-csv")]), "duplicate_profile");
  expectProfileError(() => createCatalogProfileRegistry([...BUILTIN_CATALOG_PROFILES, csvProfile({ id: "prioridad-csv", detection: { priority: 10, rules: [{ all: ["x"] }] } })]), "ambiguous_profile_detection");
  expectProfileError(() => createCatalogProfileRegistry([...BUILTIN_CATALOG_PROFILES, csvProfile({ id: "respaldo-csv", detection: { priority: 2000, rules: [], fallback: true } })]), "ambiguous_profile_detection");
  expectProfileError(() => createCatalogProfileRegistry([customJson, jsonProfile({ id: "otro-json" })]), "ambiguous_profile_detection");
  expectProfileError(() => createCatalogProfileRegistry("no-es-lista"), "invalid_profile");
});

test("registerCatalogProfile adds validated custom profiles while legacy detection stays unchanged", () => {
  const definition = {
    id: "registro-prueba-csv",
    version: 1,
    format: "csv",
    source: "generic",
    detection: { priority: 500, rules: [{ all: ["cabeceraprueba"] }], fallback: false },
    recordsPath: "$",
    fields: {
      title: { aliases: ["cabeceraprueba"], mode: "first" },
      price: { aliases: ["precio"], mode: "first" },
    },
  };
  const registered = registerCatalogProfile(definition);
  assert.equal(getCatalogProfile("registro-prueba-csv"), registered);
  assert.equal(detectCatalogProfile(["cabeceraprueba"]).id, "registro-prueba-csv");
  assert.equal(detectSource(["cabeceraprueba"], "auto"), "generic");
  expectProfileError(() => registerCatalogProfile(definition), "duplicate_profile");
  expectProfileError(() => registerCatalogProfile(csvProfile({ id: "registro-invalido", version: 0 })), "invalid_profile");
});
