/** Error with stable metadata for catalog format, encoding and profile problems. */
export class CatalogFormatError extends Error {
  constructor(message, { code = "format_error", format = null, line = null, column = null, offset = null, cause } = {}) {
    super(String(message));
    this.name = "CatalogFormatError";
    this.code = code;
    this.format = format;
    this.line = line;
    this.column = column;
    this.offset = offset;
    if (cause !== undefined) this.cause = cause;
  }
}
