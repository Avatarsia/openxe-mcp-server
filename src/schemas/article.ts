import { z } from "zod";
import { PaginationParams, SortDirection, BinaryFlag } from "./common.js";

export const SalesPriceValidityEditInput = z.object({
  id: z.number().int().positive().max(2147483647).describe("Verkaufspreis-ID (nicht Artikel-ID)"),
  gueltig_bis: z.string().regex(/^[1-9][0-9]{3}-[0-9]{2}-[0-9]{2}$/).refine((value) => {
    const [year, month, day] = value.split("-").map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  }, "Echter Kalendertag zwischen 1000-01-01 und 9999-12-31 erforderlich").nullable().default(null)
    .describe("Gueltigkeitsende YYYY-MM-DD; Ohne Angabe oder bei null unbefristet (SQL 0000-00-00)."),
});

// --- Lagerbestand absolut korrigieren (Inventur) ---

/** Absolute Zielmenge: Zahl oder Zahl-String ("2,5" erlaubt). Leer/null/bool werden abgelehnt statt 0. */
const StockQuantity = z.preprocess(
  (v) => {
    if (typeof v !== "string") return v;
    const s = v.trim().replace(",", ".");
    return /^\d+(\.\d+)?$/.test(s) ? Number(s) : v;
  },
  z
    .number({ invalid_type_error: "menge muss eine Zahl >= 0 sein (z.B. 12 oder 2.5)" })
    .finite()
    .min(0, "menge darf nicht negativ sein")
    .max(9999999999)
    .refine(
      (n) => Math.abs(n * 10000 - Math.round(n * 10000)) < 1e-6,
      "menge darf hoechstens 4 Nachkommastellen haben"
    )
);

/** Zahl oder String zu getrimmtem, nicht-leerem String (Artikelnummer, Lagerplatz). */
const NonEmptyText = z.preprocess(
  (v) => (typeof v === "number" && Number.isFinite(v) ? String(v) : v),
  z.string().trim().min(1)
);

const CoerceBoolean = z.preprocess((v) => {
  if (v === "true" || v === "1" || v === 1) return true;
  if (v === "false" || v === "0" || v === 0) return false;
  return v;
}, z.boolean());

const StockCorrectionFields = {
  id: z.coerce.number().int().positive().max(2147483647).optional().describe("Artikel-ID (alternativ zu nummer)"),
  nummer: NonEmptyText.optional().describe("Artikelnummer (alternativ zu id)"),
  lager_platz: NonEmptyText.optional().describe(
    "Lagerplatz (Kurzbezeichnung oder ID). Ohne Angabe: der einzige Platz mit Bestand, bei keinem Bestand der Standard-Lagerplatz; bei Bestand auf mehreren Plaetzen Fehler"
  ),
  grund: z.string().trim().max(200).optional().describe("Grund fuer die Lagerbewegung, z.B. 'Inventur 27.11.2026'"),
};

export const StockCorrectionPosition = z
  .object({
    ...StockCorrectionFields,
    menge: StockQuantity.describe("Neuer absoluter Bestand auf dem Lagerplatz (>= 0, max. 4 Nachkommastellen)"),
  })
  .refine((p) => p.id !== undefined || p.nummer !== undefined, {
    message: "id oder nummer ist erforderlich",
    path: ["nummer"],
  });

export const StockCorrectionInput = z
  .object({
    ...StockCorrectionFields,
    menge: StockQuantity.optional().describe(
      "Neuer absoluter Bestand (Einzelposition; >= 0, Dezimal erlaubt fuer Meterware)"
    ),
    positionen: z
      .array(StockCorrectionPosition)
      .min(1)
      .max(500)
      .optional()
      .describe("Liste von Positionen fuer Inventur-Batch [{nummer|id, menge, lager_platz?, grund?}]"),
    dry_run: CoerceBoolean.default(true).describe(
      "true (Standard) = nur Vorschau ohne Buchung; false = Differenz wirklich buchen"
    ),
  })
  .superRefine((v, ctx) => {
    if (v.positionen) {
      for (const key of ["id", "nummer", "menge", "lager_platz"] as const) {
        if (v[key] !== undefined) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [key],
            message: `${key} nicht zusammen mit positionen angeben (in die Position verschieben)`,
          });
        }
      }
      return;
    }
    if (v.id === undefined && v.nummer === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["nummer"], message: "id oder nummer (oder positionen) ist erforderlich" });
    }
    if (v.menge === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["menge"], message: "menge ist erforderlich" });
    }
  });

const CoerceBinaryFlag = z.preprocess(
  (v) => {
    if (v === true || v === "true") return 1;
    if (v === false || v === "false") return 0;
    if (typeof v === "string" && (v === "0" || v === "1")) return Number(v);
    return v;
  },
  z.number().int().min(0).max(1)
);

export const ArticleListParams = PaginationParams.extend({
  typ: z.string().optional().describe("Article type (LIKE)"),
  name_de: z.string().optional().describe("German name (%LIKE%)"),
  nummer: z.string().optional().describe("Article number (%LIKE%)"),
  nummer_equals: z.string().optional().describe("Exact article number"),
  projekt: z.number().int().optional().describe("Project ID"),
  ausverkauft: BinaryFlag.optional().describe("Sold out flag"),
  topseller: BinaryFlag.optional().describe("Topseller flag"),
  include: z
    .string()
    .optional()
    .describe(
      "Comma-separated includes: verkaufspreise,lagerbestand,dateien,projekt"
    ),
  sort: z.enum(["name_de", "name_en", "nummer", "typ"]).optional(),
  direction: SortDirection,
});

export const ArticleGetParams = z.object({
  id: z.number().int().positive().describe("Article ID"),
  include: z
    .string()
    .optional()
    .describe(
      "Comma-separated includes: verkaufspreise,lagerbestand,dateien,projekt"
    ),
});

/** Shared optional fields for article creation & editing (standard + WordPress/Connector fields). */
const ArticleOptionalFields = {
  // Basics & classification
  name_en: z.string().optional().describe("Englischer Artikelname"),
  nummer: z
    .string()
    .optional()
    .describe("Artikelnummer (leer lassen fuer automatischen OpenXE-Nummernkreis)"),
  typ: z
    .string()
    .optional()
    .describe("Artikeltyp / Kategorie-Key im OpenXE-Format, z.B. '8_kat' oder '10_kat'"),
  kategorie: z
    .union([z.string(), z.number().int().positive()])
    .optional()
    .describe("Artikelkategorie als Name (z.B. 'Einmalartikel', '3D Drucker') oder ID — wird automatisch zu typ='<id>_kat' aufgeloest"),
  projekt: z
    .union([z.string(), z.number().int().positive()])
    .optional()
    .describe("Projekt-Abkuerzung (z.B. 'STANDARD') oder Projekt-ID"),
  einheit: z.string().optional().describe("Einheit (z.B. 'Stueck', 'Std', 'Set', 'm')"),
  umsatzsteuer: z
    .enum(["normal", "ermaessigt", "befreit"])
    .optional()
    .describe("Steuersatz: normal (19%), ermaessigt (7%), befreit (0%)"),
  lagerartikel: CoerceBinaryFlag.optional().describe("Lagerartikel-Flag (0=nein, 1=ja)"),
  inaktiv: CoerceBinaryFlag.optional().describe("Inaktiv-Flag (0=aktiv, 1=inaktiv; statt Loeschen nutzen)"),
  dienstleistung: CoerceBinaryFlag.optional().describe("Dienstleistungs-Flag (0/1)"),
  serviceartikel: CoerceBinaryFlag.optional().describe("Serviceartikel-Flag (0/1)"),
  porto: CoerceBinaryFlag.optional().describe("Porto-/Versandartikel-Flag (0/1)"),
  downloadartikel: CoerceBinaryFlag.optional().describe("Downloadartikel-Flag (0/1)"),

  // Texts & WordPress / Shop SEO
  shop_name_de: z.string().optional().describe("Abweichender Shop-/WordPress-Titel (DE)"),
  shop_name_en: z.string().optional().describe("Abweichender Shop-/WordPress-Titel (EN)"),
  kurztext_de: z.string().optional().describe("Kurztext DE (Belege & WordPress-Kurzbeschreibung)"),
  kurztext_en: z.string().optional().describe("Kurztext EN"),
  uebersicht_de: z.string().optional().describe("Online-Shop Uebersicht / Produkttext DE (WordPress)"),
  uebersicht_en: z.string().optional().describe("Online-Shop Uebersicht EN"),
  beschreibung_de: z.string().optional().describe("Ausfuehrliche Beschreibung DE (HTML moeglich)"),
  beschreibung_en: z.string().optional().describe("Ausfuehrliche Beschreibung EN"),
  anabregs_text: z.string().optional().describe("Belegtext (Angebot/Auftrag/Rechnung/Gutschrift) DE"),
  anabregs_text_en: z.string().optional().describe("Belegtext EN"),
  metatitle_de: z.string().optional().describe("SEO Meta-Title DE (WordPress)"),
  metatitle_en: z.string().optional().describe("SEO Meta-Title EN"),
  metadescription_de: z.string().optional().describe("SEO Meta-Description DE (WordPress)"),
  metadescription_en: z.string().optional().describe("SEO Meta-Description EN"),
  metakeywords_de: z.string().optional().describe("SEO Meta-Keywords DE"),
  metakeywords_en: z.string().optional().describe("SEO Meta-Keywords EN"),
  links_de: z.string().optional().describe("Links / Datenblaetter DE"),
  links_en: z.string().optional().describe("Links / Datenblaetter EN"),
  katalogbezeichnung_de: z.string().optional().describe("Katalogbezeichnung DE"),
  katalogbezeichnung_en: z.string().optional().describe("Katalogbezeichnung EN"),
  katalogtext_de: z.string().optional().describe("Katalogtext DE"),
  katalogtext_en: z.string().optional().describe("Katalogtext EN"),

  // Shop flags & visibility
  shopartikel: CoerceBinaryFlag.optional().describe("Shopartikel-Flag (0=nicht im Shop, 1=im Shop)"),
  shop: z.coerce.number().int().min(0).optional().describe("Shop-ID Zuordnung (0=kein Shop)"),
  shop2: z.coerce.number().int().min(0).optional().describe("Shop-2-ID"),
  shop3: z.coerce.number().int().min(0).optional().describe("Shop-3-ID"),
  katalog: CoerceBinaryFlag.optional().describe("Katalog-Flag (0/1)"),
  neu: CoerceBinaryFlag.optional().describe("Neuheit-Flag im Shop (0/1)"),
  topseller: CoerceBinaryFlag.optional().describe("Topseller-Flag im Shop (0/1)"),
  startseite: CoerceBinaryFlag.optional().describe("Startseite-Flag im Shop (0/1)"),
  ausverkauft: CoerceBinaryFlag.optional().describe("Ausverkauft-Flag (0/1)"),
  pseudopreis: z.coerce.number().min(0).optional().describe("Streichpreis / UVP (Pseudopreis)"),
  webid: z.string().optional().describe("Externe Shop-/WordPress-Produkt-ID"),

  // Logistics, dimensions & manufacturer
  gewicht: z.coerce.number().min(0).optional().describe("Bruttogewicht in kg"),
  nettogewicht: z.coerce.number().min(0).optional().describe("Nettogewicht in kg"),
  laenge: z.coerce.number().min(0).optional().describe("Laenge in cm"),
  breite: z.coerce.number().min(0).optional().describe("Breite in cm"),
  hoehe: z.coerce.number().min(0).optional().describe("Hoehe in cm"),
  ean: z.string().optional().describe("EAN / GTIN Barcode"),
  hersteller: z.string().optional().describe("Herstellername"),
  herstellernummer: z.string().optional().describe("Hersteller-Artikelnummer (MPN)"),
  herstellerlink: z.string().optional().describe("Hersteller-URL"),
  herkunftsland: z.string().optional().describe("Herkunftsland (ISO-2, z.B. DE, CN)"),
  zolltarifnummer: z.string().optional().describe("Zolltarifnummer (HS-Code)"),
  mindestlager: z.coerce.number().min(0).optional().describe("Mindestlagerbestand"),
  mindestbestellung: z.coerce.number().min(0).optional().describe("Mindestbestellmenge"),
  lager_platz: z.string().optional().describe("Standard-Lagerplatz"),
  lieferzeit: z.string().optional().describe("Lieferzeit"),
  lieferzeitmanuell: z.string().optional().describe("Manuelle Lieferzeit-Angabe (DE)"),

  // Variants & internal
  variante: CoerceBinaryFlag.optional().describe("Ist Variante (0/1)"),
  variante_von: z.coerce.number().int().min(0).optional().describe("Artikel-ID des Hauptartikels bei Varianten"),
  matrixprodukt: CoerceBinaryFlag.optional().describe("Matrix-/Hauptprodukt-Flag (0/1)"),
  inventurek: z.coerce.number().min(0).optional().describe("Kalkulatorischer / Inventur-EK (Netto)"),
  internerkommentar: z.string().optional().describe("Interner Kommentar (nicht oeffentlich)"),

  // One-step pricing shortcuts (handled via PreiseEdit after article save)
  preis: z.coerce.number().min(0).optional().describe("Verkaufspreis Netto (Standard-VK ab Menge 1)"),
  preis_brutto: z.coerce.number().min(0).optional().describe("Verkaufspreis Brutto (wird anhand umsatzsteuer automatisch in Netto umgerechnet)"),
  ab_menge: z.coerce.number().positive().optional().describe("Staffel-Mindestmenge fuer VK (Standard: 1)"),
  waehrung: z.string().optional().describe("Waehrung fuer Preise (Standard: EUR)"),
  einkaufspreis: z.coerce.number().min(0).optional().describe("Einkaufspreis Netto (erfordert lieferantennummer)"),
  einkaufspreis_brutto: z.coerce.number().min(0).optional().describe("Einkaufspreis Brutto (automatisch in Netto umgerechnet; erfordert lieferantennummer)"),
  lieferantennummer: z.string().optional().describe("Lieferantennummer fuer Einkaufspreis"),
  bestellnummer: z.string().optional().describe("Lieferanten-Bestellnummer fuer Einkaufspreis"),
  bezeichnunglieferant: z.string().optional().describe("Artikelbezeichnung beim Lieferanten"),
};

export const ArticleCreateInput = z.object({
  name_de: z.string().min(1).describe("Deutscher Artikelname (Pflichtfeld)"),
  einmalartikel: z
    .boolean()
    .optional()
    .describe(
      "Schnellanlage fuer Einmalartikel (Dummy-Ersatz): nutzt regulaeren OpenXE-Nummernkreis, setzt automatisch Kategorie 'Einmalartikel', lagerartikel=0 und shopartikel=0 (nicht im Onlineshop)."
    ),
  ...ArticleOptionalFields,
}).catchall(z.unknown());

export const ArticleEditInput = z.object({
  id: z.coerce.number().int().positive().optional().describe("Artikel-ID (wird automatisch zu nummer aufgeloest)"),
  name_de: z.string().min(1).optional().describe("Deutscher Artikelname"),
  ...ArticleOptionalFields,
}).catchall(z.unknown()).refine(
  (d) => d.id !== undefined || (typeof d.nummer === "string" && d.nummer.trim() !== ""),
  { message: "Entweder 'id' oder 'nummer' muss angegeben werden." }
);

const SalesPriceTierSchema = z.object({
  preis: z.coerce.number().min(0).optional().describe("VK-Preis Netto"),
  preis_brutto: z.coerce.number().min(0).optional().describe("VK-Preis Brutto (wird anhand umsatzsteuer umgerechnet)"),
  ab_menge: z.coerce.number().positive().default(1).describe("Ab Menge (Standard: 1)"),
  waehrung: z.string().default("EUR").describe("Waehrung (Standard: EUR)"),
  kundennummer: z.string().optional().describe("Optionale Kundennummer fuer kundenindividuellen Preis"),
  gruppe: z.coerce.number().int().min(0).optional().describe("Optionale Preisgruppen-ID"),
  adresse: z.coerce.number().int().min(0).optional().describe("Optionale Adress-ID"),
});

const PurchasePriceTierSchema = z.object({
  preis: z.coerce.number().min(0).optional().describe("EK-Preis Netto"),
  preis_brutto: z.coerce.number().min(0).optional().describe("EK-Preis Brutto (wird anhand umsatzsteuer umgerechnet)"),
  ab_menge: z.coerce.number().positive().default(1).describe("Ab Menge (Standard: 1)"),
  waehrung: z.string().default("EUR").describe("Waehrung (Standard: EUR)"),
  lieferantennummer: z.string().min(1).describe("Lieferantennummer (Pflicht fuer EK-Preis)"),
  bestellnummer: z.string().optional().describe("Bestellnummer beim Lieferanten"),
  bezeichnunglieferant: z.string().optional().describe("Bezeichnung beim Lieferanten"),
});

export const PriceEditInput = z.object({
  id: z.coerce.number().int().positive().optional().describe("Artikel-ID"),
  artikel: z.coerce.number().int().positive().optional().describe("Alias fuer id (Artikel-ID)"),
  nummer: z.string().optional().describe("Artikelnummer (alternativ zu id)"),
  umsatzsteuer: z
    .enum(["normal", "ermaessigt", "befreit"])
    .optional()
    .describe("Steuersatz fuer Brutto->Netto-Umrechnung (Standard: vom Artikel oder 'normal'=19%)"),
  // Shorthand single VK
  preis: z.coerce.number().min(0).optional().describe("Kurzform: einzelner VK-Preis Netto"),
  preis_brutto: z.coerce.number().min(0).optional().describe("Kurzform: einzelner VK-Preis Brutto"),
  ab_menge: z.coerce.number().positive().optional().describe("Ab Menge fuer Kurzform-VK (Standard: 1)"),
  waehrung: z.string().optional().describe("Waehrung fuer Kurzform (Standard: EUR)"),
  kundennummer: z.string().optional().describe("Kundennummer fuer Kurzform-VK"),
  gruppe: z.coerce.number().int().min(0).optional().describe("Preisgruppe fuer Kurzform-VK"),
  // Shorthand single EK
  einkaufspreis: z.coerce.number().min(0).optional().describe("Kurzform: einzelner EK-Preis Netto"),
  einkaufspreis_brutto: z.coerce.number().min(0).optional().describe("Kurzform: einzelner EK-Preis Brutto"),
  lieferantennummer: z.string().optional().describe("Lieferantennummer fuer Kurzform-EK"),
  bestellnummer: z.string().optional().describe("Bestellnummer fuer Kurzform-EK"),
  bezeichnunglieferant: z.string().optional().describe("Bezeichnung Lieferant fuer Kurzform-EK"),
  // Full tier arrays
  verkaufspreise: z.array(SalesPriceTierSchema).optional().describe("Liste von VK-Staffelpreisen"),
  einkaufspreise: z.array(PurchasePriceTierSchema).optional().describe("Liste von EK-Staffelpreisen"),
}).refine(
  (d) =>
    d.id !== undefined ||
    d.artikel !== undefined ||
    (typeof d.nummer === "string" && d.nummer.trim() !== ""),
  { message: "Entweder 'id'/'artikel' oder 'nummer' muss angegeben werden." }
);

export const CategoryCreateInput = z.object({
  bezeichnung: z.string().min(1).describe("Eindeutiger Name der Artikelkategorie (Pflichtfeld)"),
  parent: z.coerce.number().int().min(0).optional().describe("Eltern-Kategorie-ID (0 = Hauptkategorie)"),
  projekt: z.coerce.number().int().min(0).optional().describe("Projekt-ID"),
  next_nummer: z.string().optional().describe("Optionaler eigener Nummernkreis-Start fuer diese Kategorie"),
});

export const CategoryEditInput = z.object({
  id: z.coerce.number().int().positive().describe("Kategorie-ID"),
  bezeichnung: z.string().min(1).optional().describe("Neuer Kategoriename"),
  parent: z.coerce.number().int().min(0).optional().describe("Eltern-Kategorie-ID"),
  projekt: z.coerce.number().int().min(0).optional().describe("Projekt-ID"),
  next_nummer: z.string().optional().describe("Nummernkreis-Start"),
});

export const PropertyListInput = z.object({
  artikel: z.coerce.number().int().optional().describe("Filter nach Artikel-ID"),
  name: z.string().optional().describe("Filter nach Eigenschaftsname"),
  typ: z.string().optional().describe("Filter nach Typ"),
  projekt: z.coerce.number().int().optional().describe("Filter nach Projekt-ID"),
});

export const PropertyCreateInput = z.object({
  name: z.string().min(1).describe("Eindeutiger Eigenschaftsname (z.B. 'Farbe', 'Material', 'Durchmesser')"),
  typ: z.string().optional().default("text").describe("Eigenschaftstyp (Standard: 'text')"),
  projekt: z.coerce.number().int().min(0).optional().describe("Projekt-ID"),
  artikel: z.coerce.number().int().min(0).optional().describe("Optional Artikel-ID (0 = global)"),
});

export const PropertyEditInput = z.object({
  id: z.coerce.number().int().positive().describe("Eigenschafts-ID"),
  name: z.string().min(1).optional().describe("Neuer Eigenschaftsname"),
  typ: z.string().optional().describe("Typ"),
  projekt: z.coerce.number().int().min(0).optional().describe("Projekt-ID"),
});

export const PropertyValueListInput = z.object({
  artikel: z.coerce.number().int().optional().describe("Filter nach Artikel-ID"),
  artikeleigenschaften: z.coerce.number().int().optional().describe("Filter nach Eigenschafts-ID"),
  wert: z.string().optional().describe("Filter nach exaktem Wert"),
});

export const PropertyValueSetInput = z.object({
  id: z.coerce.number().int().positive().optional().describe("Falls angegeben: bestehenden Eigenschaftswert aktualisieren"),
  artikel: z.coerce.number().int().positive().describe("Artikel-ID"),
  artikeleigenschaften: z.coerce.number().int().positive().optional().describe("Eigenschafts-ID (alternativ eigenschaft_name angeben)"),
  eigenschaft_name: z.string().min(1).optional().describe("Name der Eigenschaft — wird automatisch nachgeschlagen oder neu angelegt, wenn artikeleigenschaften fehlt"),
  wert: z.string().describe("Wert der Eigenschaft fuer diesen Artikel (z.B. 'Schwarz', '0.4mm', 'PLA')"),
}).refine(
  (d) => d.artikeleigenschaften !== undefined || (typeof d.eigenschaft_name === "string" && d.eigenschaft_name.trim() !== ""),
  { message: "Entweder 'artikeleigenschaften' (ID) oder 'eigenschaft_name' muss angegeben werden." }
);

// --- Shop categories (Artikelbaum: artikelbaum_artikel) & Onlineshops (artikel_onlineshops) ---

export const ArticleShopCategoryListInput = z.object({
  artikel: z.coerce.number().int().positive().optional().describe("Filter nach Artikel-ID"),
  kategorie: z.coerce.number().int().positive().optional().describe("Filter nach Kategorie-ID (aus artikelkategorien)"),
  haupt: CoerceBinaryFlag.optional().describe("Filter nach Hauptkategorie-Flag (0 oder 1)"),
  resolveNames: z.boolean().optional().default(true).describe("Kategorienamen + Elternpfad automatisch aus /v1/artikelkategorien aufloesen (Standard: true)"),
});

export const ArticleShopCategoriesSetInput = z.object({
  artikel: z.coerce.number().int().positive().describe("Artikel-ID"),
  kategorien: z
    .array(z.union([z.number().int().positive(), z.string().min(1)]))
    .min(1)
    .describe("Liste von Shopkategorie-IDs oder -Namen (aus artikelkategorien / Artikelbaum)"),
  hauptkategorie: z
    .union([z.number().int().positive(), z.string().min(1)])
    .optional()
    .describe("Optionale Hauptkategorie (ID oder Name) — erhaelt haupt=1"),
  replace: z
    .boolean()
    .optional()
    .default(false)
    .describe("true = bestehende Artikelbaum-Zuordnungen des Artikels ersetzen; false = nur fehlende hinzufuegen (Standard: false)"),
  autoCreate: z
    .boolean()
    .optional()
    .default(false)
    .describe("true = fehlende Kategorie-Namen automatisch ueber POST /v1/artikelkategorien anlegen"),
});

export const ArticleShopCategoryRemoveInput = z.object({
  id: z.coerce.number().int().positive().optional().describe("Zuordnungs-ID aus artikelbaum_artikel"),
  artikel: z.coerce.number().int().positive().optional().describe("Alternativ zu id: Artikel-ID (zusammen mit kategorie)"),
  kategorie: z.union([z.number().int().positive(), z.string().min(1)]).optional().describe("Alternativ zu id: Kategorie-ID oder Name (zusammen mit artikel)"),
}).refine(
  (d) => d.id !== undefined || (d.artikel !== undefined && d.kategorie !== undefined),
  { message: "Entweder 'id' (Zuordnungs-ID) oder 'artikel' + 'kategorie' muss angegeben werden." }
);

export const ArticleOnlineShopListInput = z.object({
  artikel: z.coerce.number().int().positive().optional().describe("Filter nach Artikel-ID"),
  shop: z.coerce.number().int().positive().optional().describe("Filter nach Shop-ID (shopexport.id)"),
  aktiv: CoerceBinaryFlag.optional().describe("Filter nach Aktiv-Flag (0/1)"),
});

export const ArticleOnlineShopSetInput = z.object({
  id: z.coerce.number().int().positive().optional().describe("Falls angegeben: bestehende Shop-Zuordnung aktualisieren oder loeschen"),
  artikel: z.coerce.number().int().positive().describe("Artikel-ID"),
  shop: z.coerce.number().int().positive().describe("Shop-ID (aus shopexport)"),
  aktiv: CoerceBinaryFlag.optional().default(1).describe("Aktiv im Shop (1=ja, 0=nein; Standard: 1)"),
  autolagerlampe: CoerceBinaryFlag.optional().describe("Auto-Lagerlampe (0/1)"),
  ausartikel: CoerceBinaryFlag.optional().describe("Texte/Daten aus Artikel uebernehmen (0/1)"),
  subshop: z.string().optional().describe("Optionaler Subshop-Bezeichner"),
  remove: z.boolean().optional().default(false).describe("true = Zuordnung aus artikel_onlineshops entfernen (DELETE)"),
});
