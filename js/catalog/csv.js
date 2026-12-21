const DELIMITERS = [",", ";", "\t", "|", "--"];

export function decodeCSVBuffer(buffer) {
  return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
}

function countOutsideQuotes(line, delimiter) {
  let count = 0;
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === '"' && line[i + 1] === '"' && quoted) i += 1;
    else if (line[i] === '"') quoted = !quoted;
    else if (!quoted && line.startsWith(delimiter, i)) { count += 1; i += delimiter.length - 1; }
  }
  return count;
}

export function detectDelimiter(text) {
  const firstLine = String(text).replace(/^\uFEFF/, "").split(/\r\n|\n|\r/, 1)[0] || "";
  return DELIMITERS.map((delimiter) => ({ delimiter, count: countOutsideQuotes(firstLine, delimiter) }))
    .sort((a, b) => b.count - a.count)[0].delimiter;
}

export function parseCSV(text, delimiter = null) {
  const input = String(text ?? "").replace(/^\uFEFF/, "");
  const separator = delimiter || detectDelimiter(input);
  if (!DELIMITERS.includes(separator)) throw new Error("Separador CSV no admitido.");

  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  let quoteClosed = false;
  for (let i = 0; i < input.length; i += 1) {
    const char = input[i];
    const next = input[i + 1];
    if (char === '"' && quoted && next === '"') { cell += '"'; i += 1; }
    else if (char === '"' && quoted) { quoted = false; quoteClosed = true; }
    else if (char === '"') {
      if (quoteClosed || cell.trim() !== "") throw new Error("CSV no válido: comillas dentro de un campo sin escapar.");
      cell = "";
      quoted = true;
    }
    else if (!quoted && quoteClosed && !input.startsWith(separator, i) && char !== "\n" && char !== "\r" && !/\s/.test(char)) {
      throw new Error("CSV no válido: hay texto después de cerrar un campo entrecomillado.");
    }
    else if (!quoted && input.startsWith(separator, i)) { row.push(cell); cell = ""; quoteClosed = false; i += separator.length - 1; }
    else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && next === "\n") i += 1;
      row.push(cell);
      if (row.some((value) => value.trim() !== "")) rows.push(row);
      row = [];
      cell = "";
      quoteClosed = false;
    } else if (!(quoteClosed && !quoted && /\s/.test(char))) cell += char;
  }
  if (quoted) throw new Error("CSV no válido: hay un campo entrecomillado sin cerrar.");
  row.push(cell);
  if (row.some((value) => value.trim() !== "")) rows.push(row);
  if (rows.length < 2) return { headers: [], rows: [], delimiter: separator };

  const headers = rows.shift().map((header) => header.trim().toLowerCase().replace(/^\uFEFF/, ""));
  while (headers.length && !headers.at(-1)) {
    const emptyIndex = headers.length - 1;
    if (rows.some((values) => String(values[emptyIndex] ?? "").trim() !== "")) throw new Error("CSV no válido: hay datos en una columna sin encabezado.");
    headers.pop();
    rows.forEach((values) => values.splice(emptyIndex, 1));
  }
  if (headers.some((header) => !header)) throw new Error("CSV no válido: hay un encabezado vacío.");
  const normalizedHeaders = headers.map((header) => header.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, ""));
  if (new Set(normalizedHeaders).size !== normalizedHeaders.length) throw new Error("CSV no válido: hay encabezados repetidos o equivalentes.");
  const objects = rows.map((values, index) => {
    if (values.length > headers.length && values.slice(headers.length).some((value) => value.trim())) {
      throw new Error(`CSV no válido en la fila ${index + 2}: hay más columnas que encabezados.`);
    }
    return Object.fromEntries(headers.map((header, column) => [header, (values[column] ?? "").trim()]));
  });
  return { headers, rows: objects, delimiter: separator };
}
