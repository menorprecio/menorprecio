import { CatalogFormatError } from "./errors.js";
import { resolveCatalogLimits } from "./limits.js";
import { selectPathRecords } from "./path.js";

const NAME_START = /[\p{L}_:]/u;
const NAME_CHAR = /[\p{L}\p{N}_.:-]/u;
const WHITESPACE = /[\t\n\r ]/;
const PREDEFINED_ENTITIES = Object.freeze({ amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'" });

class XMLScanner {
  constructor(text, limits) {
    this.text = text;
    this.index = 0;
    this.line = 1;
    this.column = 1;
    this.nodes = 0;
    this.maxDepth = limits.maxDepth;
    this.maxNodes = limits.maxNodes;
    this.stack = [];
    this.root = null;
  }

  error(message, code = "invalid_xml") {
    throw new CatalogFormatError(`El XML no es válido (línea ${this.line}, columna ${this.column}): ${message}`, {
      code,
      format: "xml",
      line: this.line,
      column: this.column,
      offset: this.index,
    });
  }

  eof() {
    return this.index >= this.text.length;
  }

  startsWith(value) {
    return this.text.startsWith(value, this.index);
  }

  advance(count = 1) {
    const end = Math.min(this.index + count, this.text.length);
    while (this.index < end) {
      const char = this.text[this.index];
      this.index += 1;
      if (char === "\n") {
        this.line += 1;
        this.column = 1;
      } else if (char === "\r") {
        if (this.text[this.index] !== "\n") {
          this.line += 1;
          this.column = 1;
        }
      } else {
        this.column += 1;
      }
    }
  }

  skipWhitespace() {
    const start = this.index;
    while (!this.eof() && WHITESPACE.test(this.text[this.index])) this.advance();
    return this.index > start;
  }

  readName() {
    if (this.eof() || !NAME_START.test(this.text[this.index])) {
      this.error("se esperaba un nombre XML válido.");
    }
    const start = this.index;
    this.advance();
    while (!this.eof() && NAME_CHAR.test(this.text[this.index])) this.advance();
    return this.text.slice(start, this.index);
  }

  consumeUntil(terminator, code, message) {
    const end = this.text.indexOf(terminator, this.index);
    if (end === -1) this.error(message, code);
    const content = this.text.slice(this.index, end);
    this.advance(end - this.index + terminator.length);
    return content;
  }

  decodeEntities(raw) {
    if (!raw.includes("&")) return raw;
    let result = "";
    for (let index = 0; index < raw.length; index += 1) {
      const char = raw[index];
      if (char !== "&") {
        result += char;
        continue;
      }
      const end = raw.indexOf(";", index + 1);
      if (end === -1) this.error("hay una entidad sin cerrar.");
      const entity = raw.slice(index + 1, end);
      if (!entity) this.error("hay una entidad vacía.");
      if (entity.startsWith("#")) {
        let codePoint;
        if (entity[1] === "x" || entity[1] === "X") {
          if (!/^[0-9a-fA-F]+$/.test(entity.slice(2))) this.error("referencia numérica hexadecimal no válida.");
          codePoint = Number.parseInt(entity.slice(2), 16);
        } else {
          if (!/^[0-9]+$/.test(entity.slice(1))) this.error("referencia numérica no válida.");
          codePoint = Number.parseInt(entity.slice(1), 10);
        }
        const allowedControl = codePoint === 0x09 || codePoint === 0x0a || codePoint === 0x0d;
        if (!Number.isInteger(codePoint) || codePoint <= 0 || codePoint > 0x10ffff
          || (codePoint >= 0xd800 && codePoint <= 0xdfff)
          || (codePoint < 0x20 && !allowedControl)
          || codePoint === 0xfffe || codePoint === 0xffff) {
          this.error("referencia numérica fuera de rango.");
        }
        result += String.fromCodePoint(codePoint);
      } else if (Object.hasOwn(PREDEFINED_ENTITIES, entity)) {
        result += PREDEFINED_ENTITIES[entity];
      } else {
        this.error("hay una entidad no admitida.", "unsupported_entity");
      }
      index = end;
    }
    return result;
  }

  parseProcessingInstruction() {
    this.advance(2);
    const content = this.consumeUntil("?>", "invalid_xml", "instrucción de procesamiento sin cerrar.");
    const match = /^\s*([^\s?]+)([\s\S]*)$/.exec(content);
    if (!match) this.error("instrucción de procesamiento sin destino.");
    if (match[1].toLowerCase() === "xml") {
      const encoding = /\bencoding\s*=\s*(["'])([^"']+)\1/i.exec(match[2]);
      if (encoding && encoding[2].trim().toLowerCase() !== "utf-8") {
        this.error("la declaración XML indica una codificación no admitida; usa UTF-8.", "unsupported_encoding");
      }
    }
  }

  parseComment() {
    this.advance(4);
    const content = this.consumeUntil("-->", "invalid_xml", "comentario XML sin cerrar.");
    if (content.includes("--") || content.endsWith("-")) {
      this.error("los comentarios XML no pueden contener «--» ni terminar en «-».");
    }
  }

  parseCDATA() {
    if (!this.stack.length) this.error("se encontró CDATA fuera del elemento raíz.");
    this.advance(9);
    const content = this.consumeUntil("]]>", "invalid_xml", "sección CDATA sin cerrar.");
    this.stack.at(-1).text += content;
  }

  parseDeclaration() {
    if (this.startsWith("<!DOCTYPE")) {
      this.error("DOCTYPE no está admitido por seguridad.", "unsupported_doctype");
    }
    this.error("declaración XML no admitida.", "unsupported_declaration");
  }

  parseStartTag() {
    this.advance(1);
    const name = this.readName();
    const attributes = Object.create(null);
    let selfClosing = false;
    while (true) {
      const hadWhitespace = this.skipWhitespace();
      if (this.eof()) this.error("hay una etiqueta sin cerrar.");
      if (this.startsWith("/>")) {
        this.advance(2);
        selfClosing = true;
        break;
      }
      if (this.startsWith(">")) {
        this.advance(1);
        break;
      }
      if (!hadWhitespace) this.error("falta un espacio antes de un atributo.");
      const attributeName = this.readName();
      this.skipWhitespace();
      if (!this.startsWith("=")) this.error("hay un atributo sin valor.");
      this.advance(1);
      this.skipWhitespace();
      const quote = this.text[this.index];
      if (quote !== "\"" && quote !== "'") this.error("el valor de un atributo debe ir entre comillas.");
      this.advance(1);
      const end = this.text.indexOf(quote, this.index);
      if (end === -1) this.error("el valor de un atributo no está cerrado.");
      const rawValue = this.text.slice(this.index, end);
      if (rawValue.includes("<")) this.error("un atributo contiene un < sin escapar.");
      this.advance(end - this.index + 1);
      if (Object.hasOwn(attributes, attributeName)) this.error("hay un atributo repetido.");
      attributes[attributeName] = this.decodeEntities(rawValue);
    }

    if (this.stack.length + 1 > this.maxDepth) {
      this.error("se superó la profundidad máxima de XML.", "xml_limit_exceeded");
    }
    this.nodes += 1;
    if (this.nodes > this.maxNodes) {
      this.error("se superó el número máximo de nodos XML.", "xml_limit_exceeded");
    }
    const node = { name, attributes, children: [], text: "" };
    if (this.stack.length) {
      this.stack.at(-1).children.push(node);
    } else {
      if (this.root) this.error("el documento XML contiene más de un elemento raíz.");
      this.root = node;
    }
    if (!selfClosing) this.stack.push(node);
  }

  parseEndTag() {
    this.advance(2);
    const name = this.readName();
    this.skipWhitespace();
    if (!this.startsWith(">")) this.error("la etiqueta de cierre no termina con >.");
    this.advance(1);
    const open = this.stack.at(-1);
    if (!open) this.error("la etiqueta de cierre no tiene apertura.");
    if (open.name !== name) this.error("la etiqueta de cierre no coincide con la de apertura.");
    this.stack.pop();
  }

  parseText() {
    const end = this.text.indexOf("<", this.index);
    const stop = end === -1 ? this.text.length : end;
    const raw = this.text.slice(this.index, stop);
    if (raw.includes("]]>")) this.error("el texto XML no puede contener la secuencia «]]>» sin escapar.");
    this.advance(raw.length);
    if (!this.stack.length) {
      if (raw.trim()) this.error("hay texto fuera del elemento raíz.");
      return;
    }
    if (raw) this.stack.at(-1).text += this.decodeEntities(raw);
  }

  parse() {
    while (!this.eof()) {
      if (this.stack.length === 0) {
        this.skipWhitespace();
        if (this.eof()) break;
        if (this.startsWith("<!--")) {
          this.parseComment();
          continue;
        }
        if (this.startsWith("<?")) {
          this.parseProcessingInstruction();
          continue;
        }
        if (this.startsWith("<!")) this.parseDeclaration();
        if (this.startsWith("</")) this.error("etiqueta de cierre sin apertura.");
        if (this.startsWith("<")) {
          this.parseStartTag();
          continue;
        }
        this.error("hay texto fuera del elemento raíz.");
      } else {
        if (this.startsWith("</")) {
          this.parseEndTag();
          continue;
        }
        if (this.startsWith("<!--")) {
          this.parseComment();
          continue;
        }
        if (this.startsWith("<![CDATA[")) {
          this.parseCDATA();
          continue;
        }
        if (this.startsWith("<?")) {
          this.parseProcessingInstruction();
          continue;
        }
        if (this.startsWith("<!")) this.parseDeclaration();
        if (this.startsWith("<")) {
          this.parseStartTag();
          continue;
        }
        this.parseText();
      }
    }
    if (this.stack.length) this.error("hay una etiqueta sin cerrar.");
    if (!this.root) this.error("no se encontró un elemento raíz.");
    return this.root;
  }
}

function isXMLCharacter(codePoint) {
  return codePoint === 0x09 || codePoint === 0x0a || codePoint === 0x0d
    || (codePoint >= 0x20 && codePoint <= 0xd7ff)
    || (codePoint >= 0xe000 && codePoint <= 0xfffd)
    || (codePoint >= 0x10000 && codePoint <= 0x10ffff);
}

function assertXMLCharacters(text) {
  let line = 1;
  let column = 1;
  for (let index = 0; index < text.length;) {
    const codePoint = text.codePointAt(index);
    if (!isXMLCharacter(codePoint)) {
      throw new CatalogFormatError(`El XML no es válido (línea ${line}, columna ${column}): contiene un carácter no admitido.`, {
        code: "invalid_xml",
        format: "xml",
        line,
        column,
        offset: index,
      });
    }
    if (codePoint === 0x0a) {
      line += 1;
      column = 1;
    } else if (codePoint === 0x0d) {
      if (text[index + 1] !== "\n") {
        line += 1;
        column = 1;
      }
    } else {
      column += 1;
    }
    index += codePoint > 0xffff ? 2 : 1;
  }
}

/** Converts a parsed XML element into a null-prototype object with @attributes, #text and repeated arrays. */
export function xmlElementToValue(node) {
  const attributeNames = Object.keys(node.attributes);
  const text = node.text.trim();
  if (!attributeNames.length && !node.children.length) return text;

  const value = Object.create(null);
  for (const name of attributeNames) value[`@${name}`] = node.attributes[name];

  const grouped = new Map();
  for (const child of node.children) {
    if (!grouped.has(child.name)) grouped.set(child.name, []);
    grouped.get(child.name).push(child);
  }
  for (const [name, children] of grouped) {
    value[name] = children.length === 1 ? xmlElementToValue(children[0]) : children.map(xmlElementToValue);
  }
  if (text) value["#text"] = text;
  return value;
}

/**
 * Parses a safe XML subset: no DOCTYPE, no external entities, only predefined and numeric
 * references, with node/depth limits. Qualified names are preserved as-is.
 */
export function parseXMLDocument(text, { limits = {} } = {}) {
  const input = String(text ?? "").replace(/^\uFEFF/, "");
  if (!input.trim()) {
    throw new CatalogFormatError("El documento XML está vacío.", { code: "empty_file", format: "xml" });
  }
  const resolvedLimits = resolveCatalogLimits(limits);
  if (input.length > resolvedLimits.maxCharacters) {
    throw new CatalogFormatError("El documento XML supera el tamaño máximo permitido.", {
      code: "file_too_large",
      format: "xml",
    });
  }
  assertXMLCharacters(input);
  const scanner = new XMLScanner(input, resolvedLimits);
  const root = scanner.parse();
  const value = Object.create(null);
  value[root.name] = xmlElementToValue(root);
  return { root, value };
}

/** Parses XML and optionally selects records by a dot path over element names. */
export function readXMLDocument(text, { recordsPath = null, limits = {} } = {}) {
  const resolvedLimits = resolveCatalogLimits(limits);
  const { root, value } = parseXMLDocument(text, { limits: resolvedLimits });
  const path = typeof recordsPath === "string" ? recordsPath.trim() : recordsPath;
  if (!path) return { root, value, records: null, recordPath: null, matched: false };
  const selection = selectPathRecords(value, path);
  if (!selection.matched) {
    throw new CatalogFormatError(`No se encontraron registros XML en la ruta «${path}».`, {
      code: "records_path_not_found",
      format: "xml",
    });
  }
  if (selection.records.length > resolvedLimits.maxRecords) {
    throw new CatalogFormatError("El documento XML supera el número máximo de registros permitido.", {
      code: "record_limit_exceeded",
      format: "xml",
    });
  }
  return { root, value, records: selection.records, recordPath: path, matched: true };
}
