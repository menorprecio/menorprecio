import { normalizeGTIN, normalizeHeader } from "./normalize.js";

const COMMON = {
  productId: ["productid", "sourceproductid", "id", "sku", "itemid", "merchantproductid", "productcode"],
  title: ["title", "name", "productname", "merchantproductname", "producttitle"],
  brand: ["brand", "manufacturer", "brandname"],
  model: ["model", "modelno", "modelnumber", "mpn", "manufacturerpartnumber"],
  gtin: ["gtin", "ean", "eangtIN", "upc", "isbn", "barcode"],
  price: ["price", "searchprice", "saleprice", "currentprice", "productprice"],
  shipping: ["shipping", "shippingcost", "shippingcosteur", "delcost", "deliverycost", "deliverycharge", "shippingprice"],
  shippingDestination: ["shippingdestination", "shipdestination", "deliverydestination"],
  shippingMethod: ["shippingmethod", "deliverymethod"],
  shippingMinimumPurchase: ["shippingminimumpurchase", "minimumpurchaseamount", "minimumorderamount"],
  availability: ["availability", "instock", "stockstatus", "stock", "quantity", "stockquantity"],
  image: ["image", "imageurl", "image_url", "imgurl", "merchantimageurl", "largeimage", "productimage", "productimageurl"],
  store: ["store", "merchant", "merchantname", "advertiser", "advertisername", "programname", "shop", "shopname"],
  url: ["url", "producturl", "deep_link", "deeplink", "purl", "link", "awdeeplink"],
  updatedAt: ["updatedat", "lastupdated", "modified", "modifiedat", "lastmodified", "updated"],
  currency: ["currency", "currencycode", "pricecurrency"],
  variant: ["variant", "colour", "color", "size", "capacity", "storage", "variation"],
  capacity: ["capacity", "storage"],
  color: ["colour", "color"],
};

const AWIN = {
  productId: ["productid"], title: ["productname"], gtin: ["ean", "upc"], price: ["price"], shipping: ["delcost"],
  image: ["imageurl", "largeimage"], store: ["merchantname", "advertisername"], url: ["deeplink"],
};
const TRADEDOUBLER = {
  productId: ["productid", "id", "sku"], title: ["name"], gtin: ["ean", "upc", "identifiers"], price: ["price"],
  shipping: ["shippingcost"], image: ["imageurl", "productimage"], store: ["programname", "merchantname", "advertisername"],
  url: ["producturl", "deeplink"], updatedAt: ["modified", "lastupdated"],
};

const ADMITAD = {
  productId: ["offer_id"], image: ["picture", "photo"], brand: ["vendor"], availability: ["available"], currency: ["currencyId"],
};

export function detectSource(headers, requested = "auto") {
  if (requested && requested !== "auto") return requested;
  const names = new Set(headers.map(normalizeHeader));
  if (names.has("deeplink") && names.has("productname") && names.has("productid")) return "awin";
  if ((names.has("producturl") && names.has("imageurl")) || names.has("programname") || names.has("shippingcost")) return "tradedoubler";
  if (names.has("offerid")) return "admitad";
  return "generic";
}

/** Returns the normalized headings recognized by the existing field maps. */
export function recognizedCatalogHeaders(source = "generic") {
  const fields = Object.keys(COMMON);
  const headers = new Map();
  for (const field of fields) {
    const sourceAliases = source === "awin" ? AWIN[field] ?? [] : source === "tradedoubler" ? TRADEDOUBLER[field] ?? [] : source === "admitad" ? ADMITAD[field] ?? [] : [];
    const aliases = [...sourceAliases, ...COMMON[field]];
    for (const alias of aliases) {
      const key = normalizeHeader(alias);
      if (!headers.has(key)) headers.set(key, new Set());
      headers.get(key).add(field);
    }
  }
  return new Map([...headers].map(([header, mappedFields]) => [header, [...mappedFields]]));
}

function fieldCandidates(row, canonical, source) {
  const aliases = [...(source === "awin" ? AWIN[canonical] ?? [] : []), ...(source === "tradedoubler" ? TRADEDOUBLER[canonical] ?? [] : []), ...(source === "admitad" ? ADMITAD[canonical] ?? [] : []), ...COMMON[canonical]];
  const indexed = new Map(Object.entries(row).map(([key, value]) => [normalizeHeader(key), value]));
  return aliases.map((alias) => indexed.get(normalizeHeader(alias))).filter((value) => String(value ?? "").trim() !== "");
}

function fieldValue(row, canonical, source) {
  return fieldCandidates(row, canonical, source)[0] ?? "";
}

function variantValue(row, includeStructured = true) {
  const aliases = [...(AWIN.variant ?? []), ...(TRADEDOUBLER.variant ?? []), ...COMMON.variant].map(normalizeHeader);
  const structured = new Set(["colour", "color", "capacity", "storage"]);
  const indexed = new Map(Object.entries(row).map(([key, value]) => [normalizeHeader(key), value]));
  return [...new Set(aliases.filter((alias) => includeStructured || !structured.has(alias)).map((alias) => String(indexed.get(alias) ?? "").trim()).filter(Boolean))].join(" | ");
}

export function mapCatalogRow(row, source) {
  const gtinCandidates = fieldCandidates(row, "gtin", source);
  const rawGtin = gtinCandidates.find((value) => normalizeGTIN(value)) ?? gtinCandidates[0] ?? "";
  const brand = fieldValue(row, "brand", source);
  const model = fieldValue(row, "model", source);
  const title = fieldValue(row, "title", source);
  const variant = variantValue(row);
  const variantDetails = variantValue(row, false);
  return {
    source,
    sourceProductId: fieldValue(row, "productId", source),
    title: String(title).trim(), brand: String(brand).trim(), model: String(model).trim(), gtin: String(rawGtin).trim(),
    variant: String(variant).trim(), variantDetails: String(variantDetails).trim(),
    capacity: String(fieldValue(row, "capacity", source)).trim(), color: String(fieldValue(row, "color", source)).trim(),
    price: fieldValue(row, "price", source), shipping: fieldValue(row, "shipping", source),
    shippingDestination: fieldValue(row, "shippingDestination", source), shippingMethod: fieldValue(row, "shippingMethod", source),
    shippingMinimumPurchase: fieldValue(row, "shippingMinimumPurchase", source),
    availability: fieldValue(row, "availability", source), image: fieldValue(row, "image", source), store: fieldValue(row, "store", source),
    url: fieldValue(row, "url", source), updatedAt: fieldValue(row, "updatedAt", source), currency: fieldValue(row, "currency", source),
  };
}
