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
    const groupPattern = new RegExp(`^[1-9]\\d{0,2}(?:\\${grouping}\\d{3})+$`);
    if (!groupPattern.test(whole) || !/^\d{1,3}$/.test(fraction)) return null;
    canonical = `${whole.split(grouping).join("")}.${fraction}`;
  } else if (commas || dots) {
    const mark = commas ? "," : ".";
    const parts = text.split(mark);
    if (parts.length > 2) {
      if (!/^[1-9]\d{0,2}$/.test(parts[0]) || parts.slice(1).some((part) => !/^\d{3}$/.test(part))) return null;
      canonical = parts.join("");
    } else {
      const [whole, fraction] = parts;
      if (!whole || !fraction) return null;
      if (fraction.length === 3 && /^[1-9]\d{0,2}$/.test(whole)) canonical = whole + fraction;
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

/** Infers the currency declared inside an amount cell without applying a default. */
export function inferCurrency(value) {
  const text = String(value ?? "").trim();
  const code = text.match(/^\s*([A-Z]{3})(?=[\s$£€¥]*[\d.,])|[\d.,]\s*([A-Z]{3})\s*$/i);
  if (code) return normalizeCurrency(code[1] || code[2]);
  if (text.includes("€")) return "EUR";
  if (text.includes("£")) return "GBP";
  if (text.includes("$") || text.includes("¥")) return "?";
  return "";
}

/** Checks the currency declared inside a shipping cell against the offer currency. */
export function shippingCurrencyIssue(shipping, currency) {
  const shippingCurrency = inferCurrency(shipping);
  if (shippingCurrency && shippingCurrency !== "?" && currency && shippingCurrency !== currency) return "mismatch";
  if (shippingCurrency === "?" && currency === "EUR") return "ambiguous_symbol";
  return "";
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
  const model = normalizeProductFacet(offer.model);
  if (gtin) {
    const descriptors = [
      ["model", model], ["capacity", normalizeCapacity(offer.capacity)], ["color", normalizeProductFacet(offer.color)],
      ["variant", normalizeProductFacet(offer.variantDetails === undefined ? offer.variant : offer.variantDetails)],
    ].filter(([, value]) => value).map(([name, value]) => `${name}:${value}`);
    return `gtin:${gtin}${descriptors.length ? `|${descriptors.join("|")}` : ""}`;
  }
  const variant = normalizeText(offer.variant);
  const title = normalizeText(offer.title);
  return `text:${normalizeText(offer.brand)}|${normalizeText(offer.model)}|${variant}|${title}`;
}

function normalizeProductFacet(value) {
  return String(value ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/(\d(?:[\d.,]*))\s+(tb|gb|mb|kb)\b/g, "$1$2")
    .replace(/[^a-z0-9.,]+/g, " ").replace(/\s+/g, " ").trim();
}

function normalizeCapacity(value) {
  return normalizeProductFacet(value).replace(/\s+(tb|gb|mb|kb)\b/g, "$1");
}

function productFacets(offer) {
  return {
    model: normalizeProductFacet(offer.model),
    capacity: normalizeCapacity(offer.capacity),
    color: normalizeProductFacet(offer.color),
    variant: normalizeProductFacet(offer.variantDetails === undefined ? offer.variant : offer.variantDetails),
  };
}

function conflictingFacets(left, right) {
  const a = productFacets(left); const b = productFacets(right);
  return Object.keys(a).filter((key) => a[key] && b[key] && a[key] !== b[key]);
}

export function productFacetConflicts(left, right) {
  return conflictingFacets(left, right);
}

function facetProfile(offer) {
  const facets = productFacets(offer);
  return Object.keys(facets).filter((key) => facets[key]).map((key) => `${key}:${facets[key]}`).join("|");
}

export function groupOffersByProduct(offers) {
  const familyOrder = [];
  const buckets = new Map();
  const textGroups = new Map();
  for (const offer of offers) {
    const gtin = normalizeGTIN(offer.gtin);
    if (gtin) {
      if (!buckets.has(gtin)) { buckets.set(gtin, []); familyOrder.push({ type: "gtin", gtin }); }
      buckets.get(gtin).push(offer);
    } else {
      const key = productKey(offer);
      if (!textGroups.has(key)) {
        const group = { key, offers: [], ambiguous: false };
        textGroups.set(key, group);
        familyOrder.push({ type: "text", group });
      }
      textGroups.get(key).offers.push(offer);
    }
  }

  const discrepancies = [];
  const unresolved = [];
  const groups = [];
  for (const family of familyOrder) {
    if (family.type === "text") { groups.push(family.group); continue; }
    const gtin = family.gtin;
    const ordered = [...buckets.get(gtin)].sort((a, b) => {
      const aCount = Object.values(productFacets(a)).filter(Boolean).length;
      const bCount = Object.values(productFacets(b)).filter(Boolean).length;
      return bCount - aCount || facetProfile(a).localeCompare(facetProfile(b));
    });
    const variants = [];
    for (const offer of ordered) {
      const matches = variants.filter((group) => !group.ambiguous && group.offers.every((member) => conflictingFacets(member, offer).length === 0));
      if (matches.length === 1) matches[0].offers.push(offer);
      else if (matches.length > 1) {
        const profile = facetProfile(offer);
        let group = variants.find((candidate) => candidate.ambiguous && candidate.profile === profile);
        if (!group) {
          group = { key: `gtin:${gtin}|unresolved:${profile || "unknown"}`, offers: [], ambiguous: true, profile };
          variants.push(group);
          unresolved.push({ gtin, profile, offer });
        }
        group.offers.push(offer);
      } else variants.push({ key: productKey(offer), offers: [offer], ambiguous: false });
    }
    const members = buckets.get(gtin);
    for (let i = 0; i < members.length; i += 1) for (let j = i + 1; j < members.length; j += 1) {
      const fields = conflictingFacets(members[i], members[j]);
      if (fields.length) discrepancies.push({ gtin, fields, left: members[i], right: members[j] });
    }
    groups.push(...variants.map(({ profile: _profile, ...group }) => group));
  }
  return { groups, discrepancies, unresolved };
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
