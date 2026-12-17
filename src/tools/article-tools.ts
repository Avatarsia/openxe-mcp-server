import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { OpenXEClient, OpenXEApiError, EndpointNotAvailableError } from "../client/openxe-client.js";
import {
  ArticleCreateInput,
  ArticleEditInput,
  PriceEditInput,
  SalesPriceValidityEditInput,
  CategoryCreateInput,
  CategoryEditInput,
  PropertyListInput,
  PropertyCreateInput,
  PropertyEditInput,
  PropertyValueListInput,
  PropertyValueSetInput,
  ArticleShopCategoryListInput,
  ArticleShopCategoriesSetInput,
  ArticleShopCategoryRemoveInput,
  ArticleOnlineShopListInput,
  ArticleOnlineShopSetInput,
  StockCorrectionInput,
  StockCorrectionPosition,
} from "../schemas/article.js";

interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: {
    title?: string;
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
}

interface ToolResult {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

const DEFAULT_ONEOFF_CATEGORY = "Einmalartikel";

/**
 * Valid DB columns on OpenXE's `artikel` table that `ArtikelCreate` / `ArtikelEdit`
 * can safely UPDATE. OpenXE runs `UPDATE artikel SET $key = '$value'` for every
 * key in the payload — sending any non-column key (like `verkaufspreise` or
 * `einmalartikel`) causes MySQL strict-mode error 7499.
 */
const ALLOWED_ARTICLE_DB_COLUMNS = new Set<string>([
  "typ", "nummer", "projekt", "inaktiv", "ausverkauft", "warengruppe",
  "name_de", "name_en", "kurztext_de", "kurztext_en",
  "beschreibung_de", "beschreibung_en", "uebersicht_de", "uebersicht_en",
  "links_de", "links_en", "startseite_de", "startseite_en",
  "standardbild", "herstellerlink", "hersteller", "herstellernummer",
  "teilbar", "nteile", "seriennummern", "lager_platz", "lieferzeit",
  "lieferzeitmanuell", "lieferzeitmanuell_en", "sonstiges", "gewicht",
  "nettogewicht", "endmontage", "funktionstest", "artikelcheckliste",
  "stueckliste", "juststueckliste", "barcode", "lagerartikel", "porto",
  "chargenverwaltung", "provisionsartikel", "gesperrt", "sperrgrund",
  "gueltigbis", "umsatzsteuer", "klasse", "adresse",
  "shopartikel", "shop", "shop2", "shop3", "shop_name_de", "shop_name_en",
  "unishopartikel", "journalshopartikel", "katalog",
  "katalogtext_de", "katalogtext_en", "katalogbezeichnung_de", "katalogbezeichnung_en",
  "neu", "topseller", "startseite", "wichtig",
  "mindestlager", "mindestbestellung", "internerkommentar", "internkommentar",
  "anabregs_text", "anabregs_text_en", "autobestellung", "produktion",
  "restmenge", "mindesthaltbarkeitsdatum", "individualartikel",
  "keinrabatterlaubt", "rabatt", "rabatt_prozent", "geraet",
  "serviceartikel", "autoabgleicherlaubt", "pseudopreis",
  "freigabenotwendig", "freigaberegel", "ean", "einheit", "webid",
  "variante", "variante_von", "produktioninfo", "sonderaktion", "sonderaktion_en",
  "autolagerlampe", "zolltarifnummer", "herkunftsland", "ursprungsregion",
  "laenge", "breite", "hoehe", "gebuehr", "pseudolager",
  "downloadartikel", "matrixprodukt",
  "metatitle_de", "metatitle_en",
  "metadescription_de", "metadescription_en",
  "metakeywords_de", "metakeywords_en",
  "externeproduktion", "inventursperre", "unikat", "tagespreise",
  "rohstoffe", "ohnepreisimpdf", "provisionssperre", "dienstleistung",
  "inventurekaktiv", "inventurek", "altersfreigabe", "keinskonto",
  "berechneterek", "berechneterekwaehrung", "kostenstelle", "abckategorie",
  "xvp", "steuersatz", "steuergruppe", "kontorahmen",
  // Freifelder 1..40
  ...Array.from({ length: 40 }, (_, i) => `freifeld${i + 1}`),
]);

// --- Tax & Price Helpers ---

export function getTaxRate(umsatzsteuer?: string): number {
  switch ((umsatzsteuer ?? "normal").toLowerCase()) {
    case "ermaessigt":
      return 0.07;
    case "befreit":
    case "steuerfrei":
      return 0;
    case "normal":
    default:
      return 0.19;
  }
}

/** Convert a gross (Brutto) price to net (Netto) with 4-decimal OpenXE precision. */
export function bruttoToNetto(brutto: number, umsatzsteuer?: string): number {
  const rate = getTaxRate(umsatzsteuer);
  if (rate === 0) return Math.round(brutto * 10000) / 10000;
  return Math.round((brutto / (1 + rate)) * 10000) / 10000;
}

function escapeXml(value: string | number): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

// --- Field Normalization ---

const ARTICLE_FIELD_ALIASES: Record<string, string> = {
  name: "name_de",
  titel: "name_de",
  title: "name_de",
  bezeichnung: "name_de",
  artikelnummer: "nummer",
  sku: "nummer",
  category: "kategorie",
  artikelkategorie: "kategorie",
  kurzbeschreibung: "kurztext_de",
  short_description: "kurztext_de",
  kurztext: "kurztext_de",
  uebersicht: "uebersicht_de",
  beschreibung: "beschreibung_de",
  description: "beschreibung_de",
  shop_name: "shop_name_de",
  wp_title: "shop_name_de",
  seo_title: "metatitle_de",
  meta_title: "metatitle_de",
  metatitle: "metatitle_de",
  seo_description: "metadescription_de",
  meta_description: "metadescription_de",
  metadescription: "metadescription_de",
  meta_keywords: "metakeywords_de",
  metakeywords: "metakeywords_de",
  belegtext: "anabregs_text",
  gewicht_kg: "gewicht",
  weight: "gewicht",
  vk: "preis",
  verkaufspreis: "preis",
  vk_netto: "preis",
  vk_brutto: "preis_brutto",
  ek: "einkaufspreis",
  ek_netto: "einkaufspreis",
  ek_brutto: "einkaufspreis_brutto",
  streichpreis: "pseudopreis",
  uvp: "pseudopreis",
  mpn: "herstellernummer",
  gtin: "ean",
  unit: "einheit",
};

/** Normalize common LLM field aliases, null/"-" placeholders, and {de,en} wrappers. */
export function normalizeArticleFields(input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...input };

  for (const [alias, canonical] of Object.entries(ARTICLE_FIELD_ALIASES)) {
    if (alias in out && !(canonical in out)) {
      out[canonical] = out[alias];
    }
    if (alias in out) {
      delete out[alias];
    }
  }

  for (const [key, value] of Object.entries(out)) {
    if (value === null || value === undefined) {
      delete out[key];
      continue;
    }
    if (typeof value === "string" && value.trim() === "-") {
      delete out[key];
      continue;
    }
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const vals = Object.values(value as Record<string, unknown>);
      const allStrings =
        vals.length > 0 &&
        vals.every((v) => typeof v === "string" || v === null || v === undefined);
      if (allStrings) {
        const de = (value as Record<string, unknown>).de;
        const first = vals.find((v): v is string => typeof v === "string" && v.trim() !== "");
        if (typeof de === "string" && de.trim() !== "") {
          out[key] = de;
        } else if (first !== undefined) {
          out[key] = first;
        } else {
          delete out[key];
        }
      }
    }
  }

  return out;
}

/** Hard guardrail: never allow geloescht=1 on articles. */
function checkNoHardDelete(input: Record<string, unknown>): ToolResult | null {
  const g = input.geloescht;
  if (g === 1 || g === "1" || g === true || g === "true") {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text:
            "Blockiert: Hartes Loeschen von Artikeln (geloescht=1) ist im Artikelpflege-MCP nicht erlaubt. " +
            "Setze stattdessen inaktiv=1, um den Artikel zu deaktivieren.",
        },
      ],
    };
  }
  return null;
}

/** Resolve category name or ID to OpenXE's `typ` value (`"<id>_kat"`). Auto-creates if requested. */
async function resolveCategoryToTyp(
  client: OpenXEClient,
  kategorie: string | number,
  autoCreateIfMissing = false
): Promise<{ typ: string; categoryId: number; categoryName: string; created?: boolean }> {
  if (typeof kategorie === "number" || /^\d+$/.test(String(kategorie).trim())) {
    const id = Number(kategorie);
    return { typ: `${id}_kat`, categoryId: id, categoryName: String(kategorie) };
  }

  const wanted = String(kategorie).trim();
  const resp = await client.get<any>("/v1/artikelkategorien", { items: 200 });
  const raw = resp.data;
  const list: any[] = Array.isArray(raw) ? raw : Array.isArray(raw?.data) ? raw.data : [];

  const match = list.find(
    (c) => String(c?.bezeichnung ?? "").trim().toLowerCase() === wanted.toLowerCase()
  );
  if (match && match.id) {
    return {
      typ: `${match.id}_kat`,
      categoryId: Number(match.id),
      categoryName: String(match.bezeichnung),
    };
  }

  if (autoCreateIfMissing) {
    const created = await client.post<any>("/v1/artikelkategorien", {
      bezeichnung: wanted,
    });
    const obj = created.data?.data ?? created.data;
    const newId = Number(obj?.id);
    if (newId > 0) {
      return {
        typ: `${newId}_kat`,
        categoryId: newId,
        categoryName: wanted,
        created: true,
      };
    }
  }

  const available = list
    .map((c) => `${c.id}: ${c.bezeichnung}`)
    .slice(0, 20)
    .join(", ");
  throw new Error(
    `Artikelkategorie "${wanted}" nicht gefunden. Verfuegbare Kategorien: ${available || "(keine)"}. ` +
      `Du kannst sie mit create-category anlegen.`
  );
}

/** Build OpenXE ApiPreiseEdit XML payload. */
export function buildPreiseEditXml(opts: {
  id?: number;
  nummer?: string;
  vkTiers: Array<{
    ab_menge: number;
    preis: number;
    waehrung: string;
    kundennummer?: string;
    gruppe?: number;
    adresse?: number;
  }>;
  ekTiers: Array<{
    ab_menge: number;
    preis: number;
    waehrung: string;
    lieferantennummer: string;
    bestellnummer?: string;
    bezeichnunglieferant?: string;
  }>;
}): string {
  const parts: string[] = ["<data><xml><artikel>"];
  if (opts.id) parts.push(`<id>${escapeXml(opts.id)}</id>`);
  if (opts.nummer) parts.push(`<nummer>${escapeXml(opts.nummer)}</nummer>`);

  if (opts.vkTiers.length > 0) {
    parts.push("<verkaufspreise>");
    for (const t of opts.vkTiers) {
      parts.push("<staffelpreis>");
      parts.push(`<ab_menge>${escapeXml(t.ab_menge)}</ab_menge>`);
      parts.push(`<preis>${escapeXml(t.preis)}</preis>`);
      parts.push(`<waehrung>${escapeXml(t.waehrung)}</waehrung>`);
      parts.push(`<kundennummer>${escapeXml(t.kundennummer ?? "")}</kundennummer>`);
      parts.push(`<gruppe>${escapeXml(t.gruppe ?? 0)}</gruppe>`);
      parts.push(`<adresse>${escapeXml(t.adresse ?? 0)}</adresse>`);
      parts.push("</staffelpreis>");
    }
    parts.push("</verkaufspreise>");
  }

  if (opts.ekTiers.length > 0) {
    parts.push("<einkaufspreise>");
    for (const t of opts.ekTiers) {
      parts.push("<staffelpreis>");
      parts.push(`<ab_menge>${escapeXml(t.ab_menge)}</ab_menge>`);
      parts.push(`<preis>${escapeXml(t.preis)}</preis>`);
      parts.push(`<waehrung>${escapeXml(t.waehrung)}</waehrung>`);
      parts.push(`<lieferantennummer>${escapeXml(t.lieferantennummer)}</lieferantennummer>`);
      parts.push(`<bestellnummer>${escapeXml(t.bestellnummer ?? "")}</bestellnummer>`);
      parts.push(`<bezeichnunglieferant>${escapeXml(t.bezeichnunglieferant ?? "")}</bezeichnunglieferant>`);
      parts.push("</staffelpreis>");
    }
    parts.push("</einkaufspreise>");
  }

  parts.push("</artikel></xml></data>");
  return parts.join("");
}

interface PriceUpdateSummary {
  attempted: boolean;
  ok: boolean;
  vkNetto?: number[];
  ekNetto?: number[];
  warning?: string;
}

async function applyPricesIfRequested(
  client: OpenXEClient,
  target: { id?: number; nummer?: string; umsatzsteuer?: string },
  priceArgs: {
    preis?: number;
    preis_brutto?: number;
    ab_menge?: number;
    waehrung?: string;
    kundennummer?: string;
    gruppe?: number;
    einkaufspreis?: number;
    einkaufspreis_brutto?: number;
    lieferantennummer?: string;
    bestellnummer?: string;
    bezeichnunglieferant?: string;
    verkaufspreise?: Array<{
      preis?: number;
      preis_brutto?: number;
      ab_menge?: number;
      waehrung?: string;
      kundennummer?: string;
      gruppe?: number;
      adresse?: number;
    }>;
    einkaufspreise?: Array<{
      preis?: number;
      preis_brutto?: number;
      ab_menge?: number;
      waehrung?: string;
      lieferantennummer: string;
      bestellnummer?: string;
      bezeichnunglieferant?: string;
    }>;
  }
): Promise<PriceUpdateSummary> {
  const vkTiers: Array<{
    ab_menge: number;
    preis: number;
    waehrung: string;
    kundennummer?: string;
    gruppe?: number;
    adresse?: number;
  }> = [];
  const ekTiers: Array<{
    ab_menge: number;
    preis: number;
    waehrung: string;
    lieferantennummer: string;
    bestellnummer?: string;
    bezeichnunglieferant?: string;
  }> = [];

  const tax = target.umsatzsteuer ?? "normal";

  if (priceArgs.preis !== undefined || priceArgs.preis_brutto !== undefined) {
    const netto =
      priceArgs.preis !== undefined
        ? priceArgs.preis
        : bruttoToNetto(priceArgs.preis_brutto!, tax);
    vkTiers.push({
      ab_menge: priceArgs.ab_menge ?? 1,
      preis: netto,
      waehrung: priceArgs.waehrung ?? "EUR",
      kundennummer: priceArgs.kundennummer,
      gruppe: priceArgs.gruppe,
    });
  }

  if (priceArgs.verkaufspreise) {
    for (const tier of priceArgs.verkaufspreise) {
      if (tier.preis === undefined && tier.preis_brutto === undefined) continue;
      const netto =
        tier.preis !== undefined ? tier.preis : bruttoToNetto(tier.preis_brutto!, tax);
      vkTiers.push({
        ab_menge: tier.ab_menge ?? 1,
        preis: netto,
        waehrung: tier.waehrung ?? "EUR",
        kundennummer: tier.kundennummer,
        gruppe: tier.gruppe,
        adresse: tier.adresse,
      });
    }
  }

  if (priceArgs.einkaufspreis !== undefined || priceArgs.einkaufspreis_brutto !== undefined) {
    if (!priceArgs.lieferantennummer) {
      return {
        attempted: true,
        ok: false,
        warning:
          "Einkaufspreis wurde uebersprungen: OpenXE erfordert fuer EK-Staffelpreise eine 'lieferantennummer' (alternativ kann 'inventurek' direkt am Artikel gesetzt werden).",
      };
    }
    const netto =
      priceArgs.einkaufspreis !== undefined
        ? priceArgs.einkaufspreis
        : bruttoToNetto(priceArgs.einkaufspreis_brutto!, tax);
    ekTiers.push({
      ab_menge: priceArgs.ab_menge ?? 1,
      preis: netto,
      waehrung: priceArgs.waehrung ?? "EUR",
      lieferantennummer: priceArgs.lieferantennummer,
      bestellnummer: priceArgs.bestellnummer,
      bezeichnunglieferant: priceArgs.bezeichnunglieferant,
    });
  }

  if (priceArgs.einkaufspreise) {
    for (const tier of priceArgs.einkaufspreise) {
      if (tier.preis === undefined && tier.preis_brutto === undefined) continue;
      const netto =
        tier.preis !== undefined ? tier.preis : bruttoToNetto(tier.preis_brutto!, tax);
      ekTiers.push({
        ab_menge: tier.ab_menge ?? 1,
        preis: netto,
        waehrung: tier.waehrung ?? "EUR",
        lieferantennummer: tier.lieferantennummer,
        bestellnummer: tier.bestellnummer,
        bezeichnunglieferant: tier.bezeichnunglieferant,
      });
    }
  }

  if (vkTiers.length === 0 && ekTiers.length === 0) {
    return { attempted: false, ok: true };
  }

  const xml = buildPreiseEditXml({
    id: target.id,
    nummer: target.nummer,
    vkTiers,
    ekTiers,
  });

  try {
    await client.postForm("/PreiseEdit?json=1", { xml });
    return {
      attempted: true,
      ok: true,
      vkNetto: vkTiers.map((t) => t.preis),
      ekNetto: ekTiers.map((t) => t.preis),
    };
  } catch (err) {
    const msg =
      err instanceof OpenXEApiError
        ? `OpenXE ${err.code}: ${err.message}`
        : err instanceof Error
          ? err.message
          : String(err);
    return {
      attempted: true,
      ok: false,
      vkNetto: vkTiers.map((t) => t.preis),
      ekNetto: ekTiers.map((t) => t.preis),
      warning:
        `Preise konnten via PreiseEdit nicht gespeichert werden (${msg}). ` +
        `Auf OpenXE v1.12 mit PHP 8 tritt ein bekannter Server-Bug in ApiPreiseEdit (SimpleXML-Typcast) auf — ` +
        `falls noetig VK-Preis (${vkTiers.map((t) => t.preis + " " + t.waehrung).join(", ") || "-"}) in OpenXE nachtragen oder den Upstream-Fix in www/pages/api.php einspielen.`,
    };
  }
}

// --- Stock correction (Inventur) ---

type StockCorrectionPositionInput = z.infer<typeof StockCorrectionPosition>;

/** Flat Legacy-Payload fuer ArtikelLagerKorrektur (legacyPost wrapt in {data: ...}). */
export function buildStockCorrectionPayload(
  position: StockCorrectionPositionInput,
  defaultGrund: string | undefined,
  dryRun: boolean
): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  if (position.id !== undefined) payload.id = position.id;
  if (position.nummer !== undefined) payload.nummer = position.nummer;
  payload.menge = position.menge;
  if (position.lager_platz !== undefined) payload.lager_platz = position.lager_platz;
  const grund = position.grund || defaultGrund;
  if (grund) payload.grund = grund;
  payload.dry_run = dryRun ? 1 : 0;
  return payload;
}

function describeStockCorrectionError(err: unknown): string {
  if (err instanceof OpenXEApiError) {
    if (err.httpCode === 401 || err.httpCode === 403) {
      return `${err.message} - der OpenXE-API-Account braucht das Recht standard_artikellagerkorrektur.`;
    }
    if (err.httpCode >= 500 || err.code === 7499) {
      return `${err.message} - pruefe, ob die Legacy-Aktion ArtikelLagerKorrektur auf dem OpenXE-Server eingespielt ist.`;
    }
    return err.message;
  }
  return err instanceof Error ? err.message : String(err);
}

async function correctStock(args: Record<string, unknown>, client: OpenXEClient): Promise<ToolResult> {
  const parsed = StockCorrectionInput.parse(args);
  const positions: StockCorrectionPositionInput[] = parsed.positionen ?? [
    {
      id: parsed.id,
      nummer: parsed.nummer,
      menge: parsed.menge as number,
      lager_platz: parsed.lager_platz,
      grund: parsed.grund,
    },
  ];

  const results: Array<Record<string, unknown>> = [];
  const seen = new Set<string>();
  for (const [index, position] of positions.entries()) {
    const ref = {
      ...(position.id !== undefined ? { id: position.id } : {}),
      ...(position.nummer !== undefined ? { nummer: position.nummer } : {}),
      ...(position.lager_platz !== undefined ? { lager_platz: position.lager_platz } : {}),
      menge: position.menge,
    };
    const key = `${position.id ?? ""}|${position.nummer ?? ""}|${position.lager_platz ?? ""}`;
    if (seen.has(key)) {
      results.push({ index, ok: false, ...ref, error: "Doppelte Position (gleicher Artikel und Lagerplatz) - nicht ausgefuehrt" });
      continue;
    }
    seen.add(key);

    try {
      const res = await client.legacyPost<Record<string, unknown>>(
        "ArtikelLagerKorrektur",
        buildStockCorrectionPayload(position, parsed.grund, parsed.dry_run)
      );
      const data = res.data && typeof res.data === "object" ? res.data : {};
      results.push({ index, ok: true, ...data });
    } catch (err) {
      results.push({ index, ok: false, ...ref, error: describeStockCorrectionError(err) });
    }
  }

  const okCount = results.filter((r) => r.ok === true).length;
  const failed = results.length - okCount;
  const summary = {
    dry_run: parsed.dry_run,
    ...(parsed.dry_run ? { hinweis: "Vorschau - nichts gebucht. Mit dry_run=false wirklich buchen." } : {}),
    positionen: results.length,
    ok: okCount,
    fehler: failed,
    ergebnisse: results,
  };
  return {
    isError: okCount === 0,
    content: [{ type: "text", text: JSON.stringify(summary, null, 2) }],
  };
}

/** Extract only valid `artikel` DB columns from normalized input. */
function pickDbArticleFields(input: Record<string, unknown>): Record<string, unknown> {
  const dbFields: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (ALLOWED_ARTICLE_DB_COLUMNS.has(k) && v !== undefined && v !== null) {
      dbFields[k] = v;
    }
  }
  return dbFields;
}

// --- Tool Definitions ---

export const ARTICLE_TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: "openxe-create-article",
    description:
      "Neuen Artikel in OpenXE anlegen (Legacy API ArtikelCreate) inkl. aller WordPress-/Connector-Felder und optionalem Einmalartikel-Modus. " +
      "Pflichtfeld: name_de. Artikelnummer (nummer) weglassen fuer automatischen OpenXE-Nummernkreis. " +
      "Setze einmalartikel=true fuer schnelle Einmalartikel (Dummy-Ersatz): setzt automatisch Kategorie 'Einmalartikel', lagerartikel=0, shopartikel=0 (nicht im Onlineshop). " +
      "Unterstuetzt Texte/SEO (shop_name_de, kurztext_de, uebersicht_de, beschreibung_de, anabregs_text, metatitle_de, metadescription_de, metakeywords_de), " +
      "Shop-Flags (shopartikel, shop, neu, topseller, startseite, ausverkauft, pseudopreis), " +
      "Masse/Logistik (gewicht, laenge, breite, hoehe, ean, hersteller, herstellernummer, herstellerlink, einheit, lager_platz), " +
      "Varianten (variante, variante_von, matrixprodukt), Kalkulation (inventurek) und freifeld1..freifeld40. " +
      "Preise direkt in einem Schritt: preis (VK Netto) oder preis_brutto (auto-umgerechnet nach umsatzsteuer: normal=19%, ermaessigt=7%, befreit=0%), optional einkaufspreis + lieferantennummer. " +
      "Kein automatischer Shop-Push.",
    inputSchema: zodToJsonSchema(ArticleCreateInput) as Record<string, unknown>,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "openxe-edit-article",
    description:
      "Bestehenden Artikel in OpenXE bearbeiten (Legacy API ArtikelEdit). Patches nur die uebergebenen Felder — nicht angegebene Felder bleiben unveraendert. " +
      "Identifikation ueber id ODER nummer (id wird automatisch zu nummer aufgeloest). " +
      "Unterstuetzt alle Standard-, WordPress-/SEO-, Logistik-, Varianten- und Freifelder sowie optional preis/preis_brutto/einkaufspreis. " +
      "Hartes Loeschen (geloescht=1) ist blockiert — nutze inaktiv=1 zum Deaktivieren. Kein automatischer Shop-Push.",
    inputSchema: zodToJsonSchema(ArticleEditInput) as Record<string, unknown>,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "openxe-edit-sales-price-validity",
    description: "Nur das Gueltigkeitsende einer bestehenden Verkaufspreis-ID aendern (PUT /v1/verkaufspreise/{id}/gueltigkeit). gueltig_bis: optionaler Kalendertag YYYY-MM-DD (1000-9999, auch vergangen); Standard null fuer unbefristet. Keine Betragsaenderung, kein Legacy-Fallback.",
    inputSchema: zodToJsonSchema(SalesPriceValidityEditInput) as Record<string, unknown>,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  {
    name: "openxe-edit-article-price",
    description:
      "Verkaufs- und Einkaufspreise (inkl. Staffelpreise) fuer einen Artikel setzen (Legacy API PreiseEdit). " +
      "Identifikation ueber id/artikel ODER nummer. " +
      "Netto als Standard (preis / einkaufspreis), optional preis_brutto / einkaufspreis_brutto mit automatischer Umrechnung anhand umsatzsteuer (19%/7%/0%). " +
      "Fuer mehrere Staffeln: verkaufspreise=[{ab_menge, preis|preis_brutto, waehrung, kundennummer?, gruppe?}] und einkaufspreise=[{ab_menge, preis|preis_brutto, lieferantennummer, bestellnummer?}].",
    inputSchema: zodToJsonSchema(PriceEditInput) as Record<string, unknown>,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "openxe-correct-stock",
    description:
      "Lagerbestand eines Lagerartikels absolut korrigieren (Inventur) ohne Beleg (Legacy API ArtikelLagerKorrektur). " +
      "Bucht die Differenz als Ein-/Auslagerung mit Grund in die Lagerbewegung; Reservierungen bleiben unberuehrt. " +
      "Einzelposition: id oder nummer + menge (absolut, >= 0, Dezimal fuer Meterware, auch 0), optional lager_platz (Kurzbezeichnung oder ID), grund. " +
      "Batch: positionen=[{nummer|id, menge, lager_platz?, grund?}] - Fehler einer Position brechen den Batch nicht ab. " +
      "Ohne lager_platz: einziger Platz mit Bestand, sonst Standard-Lagerplatz; bei Bestand auf mehreren Plaetzen Fehler. " +
      "dry_run ist standardmaessig true (nur Vorschau) - erst nach Pruefung mit dry_run=false buchen. Nur fuer Artikel mit lagerartikel=1 ohne Chargen/MHD/Seriennummern.",
    inputSchema: zodToJsonSchema(StockCorrectionInput) as Record<string, unknown>,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "openxe-create-category",
    description:
      "Neue Artikelkategorie anlegen (POST /v1/artikelkategorien). Pflichtfeld: bezeichnung (eindeutig). Optional: parent (Eltern-ID), projekt, next_nummer.",
    inputSchema: zodToJsonSchema(CategoryCreateInput) as Record<string, unknown>,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "openxe-edit-category",
    description:
      "Bestehende Artikelkategorie bearbeiten (PUT /v1/artikelkategorien/{id}). Pflichtfeld: id. Optional: bezeichnung, parent, projekt, next_nummer.",
    inputSchema: zodToJsonSchema(CategoryEditInput) as Record<string, unknown>,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "openxe-list-properties",
    description:
      "Artikeleigenschaften auflisten (GET /v1/eigenschaften). Optionale Filter: artikel, name, typ, projekt.",
    inputSchema: zodToJsonSchema(PropertyListInput) as Record<string, unknown>,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "openxe-create-property",
    description:
      "Neue Artikeleigenschaft anlegen (POST /v1/eigenschaften), z.B. 'Farbe', 'Material', 'Durchmesser'. Pflichtfeld: name (eindeutig). Optional: typ (Default 'text'), projekt, artikel.",
    inputSchema: zodToJsonSchema(PropertyCreateInput) as Record<string, unknown>,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "openxe-edit-property",
    description:
      "Bestehende Artikeleigenschaft bearbeiten (PUT /v1/eigenschaften/{id}). Pflichtfeld: id. Optional: name, typ, projekt.",
    inputSchema: zodToJsonSchema(PropertyEditInput) as Record<string, unknown>,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "openxe-list-property-values",
    description:
      "Eigenschaftswerte eines Artikels oder einer Eigenschaft auflisten (GET /v1/eigenschaftenwerte). Optionale Filter: artikel, artikeleigenschaften, wert.",
    inputSchema: zodToJsonSchema(PropertyValueListInput) as Record<string, unknown>,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "openxe-set-property-value",
    description:
      "Eigenschaftswert an einem Artikel setzen oder aktualisieren (POST/PUT /v1/eigenschaftenwerte). " +
      "Pflichtfelder: artikel (Artikel-ID), wert, sowie artikeleigenschaften (ID) ODER eigenschaft_name (wird automatisch nachgeschlagen bzw. neu angelegt). " +
      "Optional id zum Aktualisieren eines bestehenden Wertes.",
    inputSchema: zodToJsonSchema(PropertyValueSetInput) as Record<string, unknown>,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "openxe-list-article-shop-categories",
    description:
      "Shopkategorie-Mehrfachzuordnungen eines Artikels im Artikelbaum auflisten (GET /v1/artikelbaum_artikel). " +
      "Loest standardmaessig Kategorienamen inkl. Eltern-Kind-Pfad aus /v1/artikelkategorien auf. " +
      "Filter: artikel, kategorie, haupt. Hinweis: erfordert den OpenXE-API-Patch fuer /v1/artikelbaum_artikel (docs/openxe-patches/artikelbaum-onlineshops/).",
    inputSchema: zodToJsonSchema(ArticleShopCategoryListInput) as Record<string, unknown>,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "openxe-set-article-shop-categories",
    description:
      "Einem Artikel eine oder mehrere Shopkategorien im Artikelbaum zuweisen (POST/DELETE /v1/artikelbaum_artikel). " +
      "Pflichtfelder: artikel (ID), kategorien (Array von Kategorie-IDs oder Namen). " +
      "Optional: hauptkategorie (ID/Name -> haupt=1), replace=true (bestehende Zuordnungen ersetzen), autoCreate=true (fehlende Kategorien automatisch anlegen). " +
      "Erfordert den OpenXE-API-Patch fuer /v1/artikelbaum_artikel.",
    inputSchema: zodToJsonSchema(ArticleShopCategoriesSetInput) as Record<string, unknown>,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "openxe-remove-article-shop-category",
    description:
      "Eine Shopkategorie-Zuordnung im Artikelbaum entfernen (DELETE /v1/artikelbaum_artikel/{id}). " +
      "Identifikation ueber id (Zuordnungs-ID) ODER artikel + kategorie (ID oder Name).",
    inputSchema: zodToJsonSchema(ArticleShopCategoryRemoveInput) as Record<string, unknown>,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "openxe-list-article-onlineshops",
    description:
      "Online-Shop-Zuordnungen eines Artikels (Reiter 'Onlineshop') auflisten (GET /v1/artikel_onlineshops). " +
      "Filter: artikel, shop, aktiv. Erfordert den OpenXE-API-Patch fuer /v1/artikel_onlineshops.",
    inputSchema: zodToJsonSchema(ArticleOnlineShopListInput) as Record<string, unknown>,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "openxe-set-article-onlineshop",
    description:
      "Artikel einem Onlineshop (Reiter 'Onlineshop') zuordnen, aktualisieren oder entfernen (POST/PUT/DELETE /v1/artikel_onlineshops). " +
      "Um Artikel aus dem Shop zu nehmen oder hineinzustellen, openxe-shop-remove-article / openxe-shop-add-article nutzen. " +
      "Pflichtfelder: artikel (ID), shop (Shop-ID). Optional: aktiv (Default 1), autolagerlampe, ausartikel, subshop, id, remove=true. " +
      "Erfordert den OpenXE-API-Patch fuer /v1/artikel_onlineshops.",
    inputSchema: zodToJsonSchema(ArticleOnlineShopSetInput) as Record<string, unknown>,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];

function unwrapList(raw: any): any[] {
  if (Array.isArray(raw)) return raw;
  if (Array.isArray(raw?.data)) return raw.data;
  return [];
}

function patchMissingResult(endpoint: string, err: unknown): ToolResult {
  const detail = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [
      {
        type: "text",
        text:
          `Endpunkt ${endpoint} ist auf dieser OpenXE-Instanz noch nicht registriert (${detail}). ` +
          `Spiele den beiliegenden OpenXE-1.13-Patch aus docs/openxe-patches/artikelbaum-onlineshops/ ` +
          `auf deinem OpenXE-Server ein und aktiviere die neuen API-Permissions am API-Account.`,
      },
    ],
  };
}

function isEndpointMissingError(err: unknown): boolean {
  if (err instanceof EndpointNotAvailableError) return true;
  if (err instanceof OpenXEApiError && err.httpCode === 404) return true;
  return false;
}

/** Build category lookup maps (by ID and lowercase name) + full parent>child path. */
async function loadCategoryTree(client: OpenXEClient): Promise<{
  byId: Map<number, { id: number; bezeichnung: string; parent: number }>;
  byName: Map<string, { id: number; bezeichnung: string; parent: number }>;
  pathOf: (id: number) => string;
}> {
  const resp = await client.get<any>("/v1/artikelkategorien", { items: 500 });
  const list = unwrapList(resp.data);
  const byId = new Map<number, { id: number; bezeichnung: string; parent: number }>();
  const byName = new Map<string, { id: number; bezeichnung: string; parent: number }>();
  for (const c of list) {
    if (!c?.id) continue;
    const rec = {
      id: Number(c.id),
      bezeichnung: String(c.bezeichnung ?? ""),
      parent: Number(c.parent ?? 0),
    };
    byId.set(rec.id, rec);
    byName.set(rec.bezeichnung.trim().toLowerCase(), rec);
  }
  const pathOf = (id: number): string => {
    const parts: string[] = [];
    let cur = byId.get(id);
    const seen = new Set<number>();
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      parts.unshift(cur.bezeichnung);
      cur = cur.parent > 0 ? byId.get(cur.parent) : undefined;
    }
    return parts.join(" > ");
  };
  return { byId, byName, pathOf };
}

// --- Handler ---

export async function handleArticleTool(
  toolName: string,
  args: Record<string, unknown>,
  client: OpenXEClient
): Promise<ToolResult> {
  switch (toolName) {
    case "openxe-correct-stock":
      return correctStock(args, client);
    case "openxe-edit-sales-price-validity": {
      const parsed = SalesPriceValidityEditInput.parse(args);
      const result = await client.put(`/v1/verkaufspreise/${parsed.id}/gueltigkeit`, {
        gueltig_bis: parsed.gueltig_bis,
      });
      return { content: [{ type: "text", text: JSON.stringify(result.data, null, 2) }] };
    }
    case "openxe-create-article": {
      const normalized = normalizeArticleFields(args);
      const deleteBlock = checkNoHardDelete(normalized);
      if (deleteBlock) return deleteBlock;

      const parsed = ArticleCreateInput.parse(normalized);
      const data: Record<string, unknown> = { ...parsed };

      // One-off article defaults (regular OpenXE numbering, Einmalartikel category, no stock, no shop)
      let categoryInfo: { typ: string; categoryId: number; categoryName: string; created?: boolean } | null = null;
      if (parsed.einmalartikel) {
        if (data.lagerartikel === undefined) data.lagerartikel = 0;
        if (data.shopartikel === undefined) data.shopartikel = 0;
        if (data.shop === undefined) data.shop = 0;
        if (data.umsatzsteuer === undefined) data.umsatzsteuer = "normal";
        if (data.kategorie === undefined && data.typ === undefined) {
          categoryInfo = await resolveCategoryToTyp(client, DEFAULT_ONEOFF_CATEGORY, true);
          data.typ = categoryInfo.typ;
        }
      }

      if (data.kategorie !== undefined && data.typ === undefined) {
        try {
          categoryInfo = await resolveCategoryToTyp(
            client,
            data.kategorie as string | number,
            Boolean(parsed.einmalartikel)
          );
          data.typ = categoryInfo.typ;
        } catch (err) {
          return {
            isError: true,
            content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
          };
        }
      }

      // If inventurek wasn't passed explicitly but einkaufspreis was, store kalkulatorischer EK too
      if (data.inventurek === undefined && (parsed.einkaufspreis !== undefined || parsed.einkaufspreis_brutto !== undefined)) {
        const ekNetto =
          parsed.einkaufspreis !== undefined
            ? parsed.einkaufspreis
            : bruttoToNetto(parsed.einkaufspreis_brutto!, parsed.umsatzsteuer);
        data.inventurek = ekNetto;
      }

      const dbPayload = pickDbArticleFields(data);
      const createRes = await client.legacyPost<any>("ArtikelCreate", dbPayload);
      const createdId = Number(createRes?.data?.id ?? (createRes as any)?.id);
      const createdNummer = String(createRes?.data?.nummer ?? (createRes as any)?.nummer ?? "");

      const priceResult = await applyPricesIfRequested(
        client,
        {
          id: createdId > 0 ? createdId : undefined,
          nummer: createdNummer || undefined,
          umsatzsteuer: (data.umsatzsteuer as string) ?? "normal",
        },
        parsed
      );

      const summary: Record<string, unknown> = {
        success: true,
        id: createdId || undefined,
        nummer: createdNummer || undefined,
        name_de: parsed.name_de,
        einmalartikel: Boolean(parsed.einmalartikel),
        ...(categoryInfo ? { kategorie: categoryInfo } : {}),
        ...(priceResult.attempted
          ? {
              preise: {
                ok: priceResult.ok,
                vk_netto: priceResult.vkNetto,
                ek_netto: priceResult.ekNetto,
                ...(priceResult.warning ? { warning: priceResult.warning } : {}),
              },
            }
          : {}),
        raw: createRes,
      };

      return {
        content: [{ type: "text", text: JSON.stringify(summary, null, 2) }],
      };
    }

    case "openxe-edit-article": {
      const normalized = normalizeArticleFields(args);
      const deleteBlock = checkNoHardDelete(normalized);
      if (deleteBlock) return deleteBlock;

      const parsed = ArticleEditInput.parse(normalized);
      const data: Record<string, unknown> = { ...parsed };

      // OpenXE Legacy ArtikelEdit rejects `id` ("400 Invalid key (id)") and requires `nummer`.
      let nummer = parsed.nummer?.trim() ?? "";
      let articleId = parsed.id;
      let articleTax = parsed.umsatzsteuer;

      if (!nummer && articleId) {
        const resp = await client.get<any>(`/v1/artikel/${articleId}`);
        const existing = resp.data?.data ?? resp.data;
        if (!existing || !existing.nummer) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: `Artikel mit ID ${articleId} nicht gefunden oder hat keine Artikelnummer.`,
              },
            ],
          };
        }
        nummer = String(existing.nummer);
        if (!articleTax && existing.umsatzsteuer) {
          articleTax = String(existing.umsatzsteuer) as "normal" | "ermaessigt" | "befreit";
        }
      }

      if (data.kategorie !== undefined && data.typ === undefined) {
        try {
          const cat = await resolveCategoryToTyp(client, data.kategorie as string | number, false);
          data.typ = cat.typ;
        } catch (err) {
          return {
            isError: true,
            content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
          };
        }
      }

      data.nummer = nummer;
      const dbPayload = pickDbArticleFields(data);

      // Only call ArtikelEdit if at least one field besides `nummer` is being changed
      const updatedFields = Object.keys(dbPayload).filter((k) => k !== "nummer");
      let editRes: unknown = null;
      if (updatedFields.length > 0) {
        editRes = await client.legacyPost("ArtikelEdit", dbPayload);
      }

      const priceResult = await applyPricesIfRequested(
        client,
        {
          id: articleId,
          nummer,
          umsatzsteuer: articleTax ?? "normal",
        },
        parsed
      );

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                success: true,
                id: articleId,
                nummer,
                updated_fields: updatedFields,
                ...(priceResult.attempted
                  ? {
                      preise: {
                        ok: priceResult.ok,
                        vk_netto: priceResult.vkNetto,
                        ek_netto: priceResult.ekNetto,
                        ...(priceResult.warning ? { warning: priceResult.warning } : {}),
                      },
                    }
                  : {}),
                ...(editRes ? { raw: editRes } : {}),
              },
              null,
              2
            ),
          },
        ],
      };
    }

    case "openxe-edit-article-price": {
      const normalized = normalizeArticleFields(args);
      const parsed = PriceEditInput.parse(normalized);
      const articleId = parsed.id ?? parsed.artikel;
      let tax = parsed.umsatzsteuer;

      if (!tax && articleId) {
        try {
          const resp = await client.get<any>(`/v1/artikel/${articleId}`);
          const existing = resp.data?.data ?? resp.data;
          if (existing?.umsatzsteuer) {
            tax = String(existing.umsatzsteuer) as "normal" | "ermaessigt" | "befreit";
          }
        } catch {
          // Fall back to default normal (19%)
        }
      }

      const priceResult = await applyPricesIfRequested(
        client,
        { id: articleId, nummer: parsed.nummer, umsatzsteuer: tax ?? "normal" },
        parsed
      );

      if (!priceResult.attempted) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text:
                "Keine Preisdaten uebergeben. Gib mindestens preis / preis_brutto, einkaufspreis / einkaufspreis_brutto, verkaufspreise oder einkaufspreise an.",
            },
          ],
        };
      }

      return {
        isError: !priceResult.ok,
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                success: priceResult.ok,
                id: articleId,
                nummer: parsed.nummer,
                umsatzsteuer_used: tax ?? "normal",
                vk_netto: priceResult.vkNetto,
                ek_netto: priceResult.ekNetto,
                ...(priceResult.warning ? { warning: priceResult.warning } : {}),
              },
              null,
              2
            ),
          },
        ],
      };
    }

    case "openxe-create-category": {
      const parsed = CategoryCreateInput.parse(args);
      const result = await client.post("/v1/artikelkategorien", parsed as Record<string, unknown>);
      return {
        content: [{ type: "text", text: JSON.stringify(result.data, null, 2) }],
      };
    }

    case "openxe-edit-category": {
      const { id, ...rest } = CategoryEditInput.parse(args);
      const result = await client.put(`/v1/artikelkategorien/${id}`, rest as Record<string, unknown>);
      return {
        content: [{ type: "text", text: JSON.stringify(result.data, null, 2) }],
      };
    }

    case "openxe-list-properties": {
      const parsed = PropertyListInput.parse(args);
      const params: Record<string, string | number | undefined> = {
        artikel: parsed.artikel,
        name: parsed.name,
        typ: parsed.typ,
        projekt: parsed.projekt,
        items: 200,
      };
      const result = await client.get("/v1/eigenschaften", params);
      return {
        content: [{ type: "text", text: JSON.stringify(result.data, null, 2) }],
      };
    }

    case "openxe-create-property": {
      const parsed = PropertyCreateInput.parse(args);
      const result = await client.post("/v1/eigenschaften", {
        ...parsed,
        geloescht: 0,
      });
      return {
        content: [{ type: "text", text: JSON.stringify(result.data, null, 2) }],
      };
    }

    case "openxe-edit-property": {
      const { id, ...rest } = PropertyEditInput.parse(args);
      const result = await client.put(`/v1/eigenschaften/${id}`, rest as Record<string, unknown>);
      return {
        content: [{ type: "text", text: JSON.stringify(result.data, null, 2) }],
      };
    }

    case "openxe-list-property-values": {
      const parsed = PropertyValueListInput.parse(args);
      const params: Record<string, string | number | undefined> = {
        artikel: parsed.artikel,
        artikeleigenschaften: parsed.artikeleigenschaften,
        wert: parsed.wert,
        items: 200,
      };
      const result = await client.get("/v1/eigenschaftenwerte", params);
      return {
        content: [{ type: "text", text: JSON.stringify(result.data, null, 2) }],
      };
    }

    case "openxe-set-property-value": {
      const parsed = PropertyValueSetInput.parse(args);
      let propId = parsed.artikeleigenschaften;

      if (!propId && parsed.eigenschaft_name) {
        const listResp = await client.get<any>("/v1/eigenschaften", { items: 200 });
        const raw = listResp.data;
        const list: any[] = Array.isArray(raw) ? raw : Array.isArray(raw?.data) ? raw.data : [];
        const wanted = parsed.eigenschaft_name.trim().toLowerCase();
        const found = list.find(
          (p) => String(p?.name ?? "").trim().toLowerCase() === wanted && String(p?.geloescht ?? "0") !== "1"
        );
        if (found?.id) {
          propId = Number(found.id);
        } else {
          const created = await client.post<any>("/v1/eigenschaften", {
            name: parsed.eigenschaft_name.trim(),
            typ: "text",
            geloescht: 0,
          });
          propId = Number((created.data?.data ?? created.data)?.id);
        }
      }

      if (parsed.id) {
        const result = await client.put(`/v1/eigenschaftenwerte/${parsed.id}`, {
          artikel: parsed.artikel,
          artikeleigenschaften: propId,
          wert: parsed.wert,
        });
        return {
          content: [{ type: "text", text: JSON.stringify(result.data, null, 2) }],
        };
      }

      const result = await client.post("/v1/eigenschaftenwerte", {
        artikel: parsed.artikel,
        artikeleigenschaften: propId,
        wert: parsed.wert,
      });
      return {
        content: [{ type: "text", text: JSON.stringify(result.data, null, 2) }],
      };
    }

    case "openxe-list-article-shop-categories": {
      const parsed = ArticleShopCategoryListInput.parse(args);
      try {
        const resp = await client.get<any>("/v1/artikelbaum_artikel", {
          artikel: parsed.artikel,
          kategorie: parsed.kategorie,
          haupt: parsed.haupt,
          items: 500,
        });
        const items = unwrapList(resp.data);
        if (!parsed.resolveNames || items.length === 0) {
          return {
            content: [{ type: "text", text: JSON.stringify({ count: items.length, data: items }, null, 2) }],
          };
        }
        const tree = await loadCategoryTree(client);
        const enriched = items.map((row) => {
          const katId = Number(row.kategorie);
          const cat = tree.byId.get(katId);
          return {
            ...row,
            kategorie_name: cat?.bezeichnung ?? null,
            kategorie_pfad: cat ? tree.pathOf(katId) : null,
          };
        });
        return {
          content: [{ type: "text", text: JSON.stringify({ count: enriched.length, data: enriched }, null, 2) }],
        };
      } catch (err) {
        if (isEndpointMissingError(err)) return patchMissingResult("/v1/artikelbaum_artikel", err);
        throw err;
      }
    }

    case "openxe-set-article-shop-categories": {
      const parsed = ArticleShopCategoriesSetInput.parse(args);
      const tree = await loadCategoryTree(client);

      const resolveKatId = async (val: string | number): Promise<{ id: number; name: string; created?: boolean }> => {
        if (typeof val === "number" || /^\d+$/.test(String(val).trim())) {
          const id = Number(val);
          const existing = tree.byId.get(id);
          return { id, name: existing?.bezeichnung ?? String(id) };
        }
        const wanted = String(val).trim();
        const found = tree.byName.get(wanted.toLowerCase());
        if (found) return { id: found.id, name: found.bezeichnung };
        if (parsed.autoCreate) {
          const created = await client.post<any>("/v1/artikelkategorien", { bezeichnung: wanted });
          const obj = created.data?.data ?? created.data;
          const newId = Number(obj?.id);
          if (newId > 0) {
            const rec = { id: newId, bezeichnung: wanted, parent: 0 };
            tree.byId.set(newId, rec);
            tree.byName.set(wanted.toLowerCase(), rec);
            return { id: newId, name: wanted, created: true };
          }
        }
        const avail = [...tree.byId.values()].map((c) => `${c.id}: ${c.bezeichnung}`).slice(0, 20).join(", ");
        throw new Error(`Shopkategorie "${wanted}" nicht gefunden. Verfuegbar: ${avail || "(keine)"}. Setze autoCreate=true oder lege sie via create-category an.`);
      };

      const targetKats: Array<{ id: number; name: string; created?: boolean }> = [];
      const seenIds = new Set<number>();
      try {
        for (const k of parsed.kategorien) {
          const r = await resolveKatId(k);
          if (!seenIds.has(r.id)) {
            seenIds.add(r.id);
            targetKats.push(r);
          }
        }
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
        };
      }

      let hauptId: number | null = null;
      if (parsed.hauptkategorie !== undefined) {
        try {
          const h = await resolveKatId(parsed.hauptkategorie);
          hauptId = h.id;
          if (!seenIds.has(h.id)) {
            seenIds.add(h.id);
            targetKats.push(h);
          }
        } catch (err) {
          return {
            isError: true,
            content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
          };
        }
      }

      try {
        const existingResp = await client.get<any>("/v1/artikelbaum_artikel", {
          artikel: parsed.artikel,
          items: 500,
        });
        const existingRows = unwrapList(existingResp.data);
        const existingByKat = new Map<number, any>();
        for (const row of existingRows) {
          existingByKat.set(Number(row.kategorie), row);
        }

        const removed: number[] = [];
        if (parsed.replace) {
          for (const row of existingRows) {
            const katId = Number(row.kategorie);
            if (!seenIds.has(katId) && row.id) {
              await client.delete(`/v1/artikelbaum_artikel/${row.id}`);
              removed.push(katId);
            }
          }
        }

        const added: Array<{ id?: number; kategorie: number; name: string; haupt: number }> = [];
        const updated: Array<{ id: number; kategorie: number; haupt: number }> = [];
        const unchanged: number[] = [];

        for (const t of targetKats) {
          const desiredHaupt = hauptId !== null ? (t.id === hauptId ? 1 : 0) : 0;
          const existing = existingByKat.get(t.id);
          if (!existing) {
            const postRes = await client.post<any>("/v1/artikelbaum_artikel", {
              artikel: parsed.artikel,
              kategorie: t.id,
              haupt: desiredHaupt,
            });
            const createdObj = postRes.data?.data ?? postRes.data;
            added.push({
              id: createdObj?.id ? Number(createdObj.id) : undefined,
              kategorie: t.id,
              name: t.name,
              haupt: desiredHaupt,
            });
          } else if (hauptId !== null && Number(existing.haupt ?? 0) !== desiredHaupt && existing.id) {
            await client.put(`/v1/artikelbaum_artikel/${existing.id}`, {
              artikel: parsed.artikel,
              kategorie: t.id,
              haupt: desiredHaupt,
            });
            updated.push({ id: Number(existing.id), kategorie: t.id, haupt: desiredHaupt });
          } else {
            unchanged.push(t.id);
          }
        }

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  success: true,
                  artikel: parsed.artikel,
                  replace: parsed.replace,
                  added,
                  updated,
                  unchanged,
                  removed,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err) {
        if (isEndpointMissingError(err)) return patchMissingResult("/v1/artikelbaum_artikel", err);
        throw err;
      }
    }

    case "openxe-remove-article-shop-category": {
      const parsed = ArticleShopCategoryRemoveInput.parse(args);
      try {
        let assignmentId = parsed.id;
        if (!assignmentId && parsed.artikel !== undefined && parsed.kategorie !== undefined) {
          let katId: number;
          if (typeof parsed.kategorie === "number" || /^\d+$/.test(String(parsed.kategorie).trim())) {
            katId = Number(parsed.kategorie);
          } else {
            const tree = await loadCategoryTree(client);
            const found = tree.byName.get(String(parsed.kategorie).trim().toLowerCase());
            if (!found) {
              return {
                isError: true,
                content: [{ type: "text", text: `Shopkategorie "${parsed.kategorie}" nicht gefunden.` }],
              };
            }
            katId = found.id;
          }
          const resp = await client.get<any>("/v1/artikelbaum_artikel", {
            artikel: parsed.artikel,
            kategorie: katId,
            items: 50,
          });
          const rows = unwrapList(resp.data);
          if (rows.length === 0 || !rows[0]?.id) {
            return {
              isError: true,
              content: [
                {
                  type: "text",
                  text: `Keine Artikelbaum-Zuordnung fuer artikel=${parsed.artikel} und kategorie=${katId} gefunden.`,
                },
              ],
            };
          }
          assignmentId = Number(rows[0].id);
        }

        await client.delete(`/v1/artikelbaum_artikel/${assignmentId}`);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({ success: true, removed_id: assignmentId }, null, 2),
            },
          ],
        };
      } catch (err) {
        if (isEndpointMissingError(err)) return patchMissingResult("/v1/artikelbaum_artikel", err);
        throw err;
      }
    }

    case "openxe-list-article-onlineshops": {
      const parsed = ArticleOnlineShopListInput.parse(args);
      try {
        const resp = await client.get<any>("/v1/artikel_onlineshops", {
          artikel: parsed.artikel,
          shop: parsed.shop,
          aktiv: parsed.aktiv,
          items: 500,
        });
        const items = unwrapList(resp.data);
        return {
          content: [{ type: "text", text: JSON.stringify({ count: items.length, data: items }, null, 2) }],
        };
      } catch (err) {
        if (isEndpointMissingError(err)) return patchMissingResult("/v1/artikel_onlineshops", err);
        throw err;
      }
    }

    case "openxe-set-article-onlineshop": {
      const parsed = ArticleOnlineShopSetInput.parse(args);
      try {
        if (parsed.remove) {
          let rowId = parsed.id;
          if (!rowId) {
            const resp = await client.get<any>("/v1/artikel_onlineshops", {
              artikel: parsed.artikel,
              shop: parsed.shop,
              items: 50,
            });
            const rows = unwrapList(resp.data);
            rowId = rows[0]?.id ? Number(rows[0].id) : undefined;
          }
          if (!rowId) {
            return {
              isError: true,
              content: [
                {
                  type: "text",
                  text: `Keine Onlineshop-Zuordnung fuer artikel=${parsed.artikel} und shop=${parsed.shop} gefunden.`,
                },
              ],
            };
          }
          const removed = await client.delete<any>(`/v1/artikel_onlineshops/${rowId}`);
          const shopSync = removed.data?.data?.shop_sync;
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  { success: true, removed_id: rowId, ...(shopSync !== undefined ? { shop_sync: shopSync } : {}) },
                  null,
                  2
                ),
              },
            ],
          };
        }

        const body: Record<string, unknown> = {
          artikel: parsed.artikel,
          shop: parsed.shop,
          aktiv: parsed.aktiv,
          ...(parsed.autolagerlampe !== undefined ? { autolagerlampe: parsed.autolagerlampe } : {}),
          ...(parsed.ausartikel !== undefined ? { ausartikel: parsed.ausartikel } : {}),
          ...(parsed.subshop !== undefined ? { subshop: parsed.subshop } : {}),
        };

        // Check for existing row to avoid duplicate shop entries
        let existingId = parsed.id;
        if (!existingId) {
          const resp = await client.get<any>("/v1/artikel_onlineshops", {
            artikel: parsed.artikel,
            shop: parsed.shop,
            items: 50,
          });
          const rows = unwrapList(resp.data);
          if (rows[0]?.id) existingId = Number(rows[0].id);
        }

        const result = existingId
          ? await client.put(`/v1/artikel_onlineshops/${existingId}`, body)
          : await client.post("/v1/artikel_onlineshops", body);

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  success: true,
                  action: existingId ? "updated" : "created",
                  id: existingId ?? (result.data as any)?.data?.id ?? (result.data as any)?.id,
                  data: result.data,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err) {
        if (isEndpointMissingError(err)) return patchMissingResult("/v1/artikel_onlineshops", err);
        throw err;
      }
    }

    default:
      return {
        isError: true,
        content: [{ type: "text", text: `Unknown article tool: ${toolName}` }],
      };
  }
}
