export function normalizeHeader(value) {
  return String(value ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");
}

export function parseAmount(value) {
  if (value === null || value === undefined) return null;
  let text = String(value).trim().replace(/\u00a0/g, " ");
  if (!text) return null;
  text = text.replace(/^[A-Z]{3}(?=[\s$£€¥]*[\d.,])/i, "").replace(/([\d.,])\s*[A-Z]{3}$/i, "$1");
  text = text.replace(/(?:EUR|USD|GBP|JPY|CAD|AUD|NZD|MXN|CHF|SEK|NOK|DKK|PLN|CZK|HUF|CNY)/gi, "").replace(/[€$£¥]/g, "").replace(/\s/g, "");
  let negative = false;
  if (text.startsWith("(") || text.endsWith(")")) {
    if (!/^\(.+\)$/.test(text)) return null;
    negative = true;
    text = text.slice(1, -1);
  } else if (text.startsWith("-") || text.startsWith("+")) {
    negative = text.startsWith("-");
    text = text.slice(1);
  }
  if (/[()\-+]/.test(text)) return null;
  if (/^[.,]\d+$/.test(text)) text = `0${text}`;
  if (!/^\d[\d.,]*$/.test(text)) return null;

  const commas = [...text].filter((char) => char === ",").length;
  const dots = [...text].filter((char) => char === ".").length;
  let canonical;
  if (commas && dots) {
    const decimal = text.lastIndexOf(",") > text.lastIndexOf(".") ? "," : ".";
    const grouping = decimal === "," ? "." : ",";
    const decimalIndex = text.lastIndexOf(decimal);
    const whole = text.slice(0, decimalIndex);
    const fraction = text.slice(decimalIndex + 1);
    const groupPattern = new RegExp(`^\\d{1,3}(?:\\${grouping}\\d{3})+$`);
    if (!groupPattern.test(whole) || !/^\d{1,3}$/.test(fraction)) return null;
    canonical = `${whole.split(grouping).join("")}.${fraction}`;
  } else if (commas || dots) {
    const mark = commas ? "," : ".";
    const parts = text.split(mark);
    if (parts.length > 2) {
      if (!/^\d{1,3}$/.test(parts[0]) || parts.slice(1).some((part) => !/^\d{3}$/.test(part))) return null;
      canonical = parts.join("");
    } else {
      const [whole, fraction] = parts;
      if (!whole || !fraction) return null;
      if (fraction.length === 3 && whole.length <= 3) canonical = whole + fraction;
      else if (/^\d{1,3}$/.test(fraction)) canonical = `${whole}.${fraction}`;
      else return null;
    }
  } else canonical = text;

  const number = Number(canonical);
  return Number.isFinite(number) ? (negative ? -number : number) : null;
}

export function normalizeGTIN(value) {
  let text = String(value ?? "").trim();
  text = text.replace(/^(?:GTIN|EAN(?:-?(?:8|12|13|14))?|UPC|ISBN)\s*[:#]?\s*/i, "");
  if (!/^[\d\s-]+$/.test(text)) return "";
  const digits = text.replace(/[\s-]/g, "");
  if (![8, 12, 13, 14].includes(digits.length)) return "";
  const body = digits.slice(0, -1);
  const sum = [...body].reverse().reduce((total, digit, index) => total + Number(digit) * (index % 2 === 0 ? 3 : 1), 0);
  const checkDigit = (10 - (sum % 10)) % 10;
  return checkDigit === Number(digits.at(-1)) ? digits : "";
}

export function normalizeAvailability(value) {
  const text = String(value ?? "").trim().toLowerCase();
  if (!text) return "unknown";
  if (/^\d+$/.test(text)) return Number(text) > 0 ? "in_stock" : "out_of_stock";
  if (/^(1|true|yes|y|in stock|instock|available|available for order|in_stock|disponible|en stock|sí|si)$/.test(text)) return "in_stock";
  if (/^(0|false|no|n|out of stock|outofstock|unavailable|out_of_stock|agotado|sin stock|not available)$/.test(text)) return "out_of_stock";
  return "unknown";
}

export function normalizeShipping(value) {
  const text = String(value ?? "").trim();
  if (!text) return { amount: null, status: "unknown" };
  if (/^(free|gratis|grátis|free shipping|env[ií]o gratis|kostenlos|kostenfrei|gratuit|0(?:[.,]0{1,2})?(?:\s*(?:€|eur))?)$/i.test(text)) return { amount: 0, status: "free" };
  const amount = parseAmount(text);
  if (amount === null || amount < 0) return { amount: null, status: "unknown" };
  return { amount, status: amount === 0 ? "free" : "paid" };
}

export function normalizeCurrency(value) {
  const text = String(value ?? "").trim().toUpperCase();
  if (!text) return "EUR";
  if (["EUR", "€"].includes(text)) return "EUR";
  if (text === "USD") return "USD";
  if (["GBP", "£"].includes(text)) return "GBP";
  if (text === "JPY") return "JPY";
  if (["$", "¥"].includes(text)) return null;
  return /^[A-Z]{3}$/.test(text) ? text : null;
}

export function formatEuro(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return "";
  const [whole, fraction] = Math.abs(amount).toFixed(2).split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${amount < 0 ? "-" : ""}${grouped},${fraction} €`;
}

export function normalizeUrl(value) {
  try {
    const url = new URL(String(value ?? "").trim());
    if (!["http:", "https:"].includes(url.protocol)) return "";
    return url.href;
  } catch { return ""; }
}

export function normalizeDate(value) {
  const text = String(value ?? "").trim();
  if (!text) return "";
  if (/^\d{10}$/.test(text) || /^\d{13}$/.test(text)) {
    const epoch = Number(text) * (text.length === 10 ? 1000 : 1);
    const epochDate = new Date(epoch);
    return Number.isNaN(epochDate.valueOf()) ? "" : epochDate.toISOString();
  }
  const date = new Date(text);
  return Number.isNaN(date.valueOf()) ? "" : date.toISOString();
}

export function productKey(offer) {
  const gtin = normalizeGTIN(offer.gtin);
  const normalizeText = (value) => String(value ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
  const model = normalizeText(offer.model);
  const variant = normalizeText(offer.variant);
  const title = normalizeText(offer.title);
  if (gtin) {
    const descriptor = [model, variant].filter(Boolean).join("|") || title;
    return `gtin:${gtin}${descriptor ? `|variant:${descriptor}` : ""}`;
  }
  return `text:${normalizeText(offer.brand)}|${model}|${variant}|${title}`;
}

export function offerTotal(offer) {
  if (!offer.currency) return null;
  const price = parseAmount(offer.price);
  const shipping = offer.shipping === null || offer.shipping === undefined || offer.shipping === "" ? null : parseAmount(offer.shipping);
  if (price === null || price < 0 || shipping === null || shipping < 0) return null;
  return price + shipping;
}

export function sortOffersByTotal(offers) {
  const currencies = [...new Set(offers.map((offer) => offer.currency || "UNKNOWN"))]
    .sort((a, b) => a === "EUR" ? -1 : b === "EUR" ? 1 : a === "UNKNOWN" ? 1 : b === "UNKNOWN" ? -1 : a.localeCompare(b));
  return currencies.flatMap((currency) => offers.filter((offer) => (offer.currency || "UNKNOWN") === currency)
    .map((offer, index) => ({ offer, index, total: offerTotal(offer) }))
    .sort((a, b) => {
      if (a.total === null && b.total !== null) return 1;
      if (a.total !== null && b.total === null) return -1;
      return a.total === null ? a.index - b.index : a.total - b.total;
    })
    .map(({ offer }) => offer));
}
