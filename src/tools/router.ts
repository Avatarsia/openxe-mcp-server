import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { OpenXEClient } from "../client/openxe-client.js";
import { formatZodErrorResult } from "../utils/zod-error.js";
import { handleReadTool } from "./read-tools.js";
import { handleDocumentReadTool } from "./document-read-tools.js";
import { handleDocumentTool } from "./document-tools.js";
import { handleAddressTool } from "./address-tools.js";
import { handleArticleTool } from "./article-tools.js";
import { handleSubscriptionTool } from "./subscription-tools.js";
import { handleTimeTool } from "./time-tools.js";
import { handleBusinessQueryTool } from "./business-query-tools.js";
import { handleBatchPDFTool } from "./batch-pdf-tools.js";
import { handleDashboardTool } from "./dashboard-tools.js";
import { handleProcurementTool } from "./procurement-tools.js";
import { handleReportTool } from "./report-tools.js";
import { handleShopTool } from "./shop-tools.js";
import { handleShopAssignmentTool } from "./shop-assignment-tools.js";
import { BUSINESS_PRESETS } from "../utils/smart-filters.js";
import type { AccessPolicy } from "../scopes.js";

// --- Types ---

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

// --- Action Registry ---

type Category = "stammdaten" | "belege" | "beschaffung" | "berichte" | "business" | "shop" | "zeiterfassung" | "system" | "dashboard";

interface ActionEntry {
  action: string;
  label: string;
  category: Category;
  handler: "read" | "document-read" | "document" | "address" | "article" | "subscription" | "time" | "business-query" | "batch-pdf" | "dashboard" | "procurement" | "report" | "shop" | "shop-assignment";
  toolName: string; // original openxe-* tool name
}

const ACTION_REGISTRY: ActionEntry[] = [
  // === Stammdaten ===
  { action: "list-addresses", label: "Kunden/Adressen auflisten [+Smart Filter] (Filter: kundennummer, name, land)", category: "stammdaten", handler: "read", toolName: "openxe-list-addresses" },
  { action: "get-address", label: "Adresse nach ID abrufen (alle Details)", category: "stammdaten", handler: "read", toolName: "openxe-get-address" },
  { action: "list-articles", label: "Artikel auflisten [+Smart Filter] (Filter: nummer, name_de; Include: verkaufspreise, lagerbestand)", category: "stammdaten", handler: "read", toolName: "openxe-list-articles" },
  { action: "get-article", label: "Artikel nach ID (alle Details + Preise + Lager + Einkaufspreise via includeEinkaufspreise)", category: "stammdaten", handler: "read", toolName: "openxe-get-article" },
  { action: "create-article", label: "Artikel anlegen (name_de Pflicht; nummer leer=automatisch; einmalartikel=true fuer Dummy-Ersatz in Kategorie 'Einmalartikel' ohne Shop; alle WordPress-/SEO-Felder: shop_name_de, kurztext_de, uebersicht_de, beschreibung_de, metatitle_de, metadescription_de, metakeywords_de, gewicht/laenge/breite/hoehe, ean, hersteller, shopartikel, freifeld1..40; Preise direkt via preis/preis_brutto/einkaufspreis)", category: "stammdaten", handler: "article", toolName: "openxe-create-article" },
  { action: "edit-article", label: "Artikel bearbeiten (id oder nummer + zu aendernde Felder; nicht angegebene Felder bleiben erhalten; kein geloescht=1, nutze inaktiv=1)", category: "stammdaten", handler: "article", toolName: "openxe-edit-article" },
  { action: "edit-article-price", label: "Artikelpreise (VK/EK & Staffeln) setzen (id oder nummer; Netto-Standard, optional preis_brutto mit Auto-Umrechnung 19%/7%/0%)", category: "stammdaten", handler: "article", toolName: "openxe-edit-article-price" },
  { action: "create-address", label: "Kunde/Lieferant anlegen — System vergibt kundennummer/lieferantennummer automatisch, NICHT selbst angeben. Felder: name, typ, strasse, plz, ort, land, email, telefon, telefax, mobil, internetseite, ansprechpartner, anschreiben (Briefanrede), iban, swift, inhaber, bank, zahlungszieltage, ustid, rolle, Dokumentversand: angebot_email/auftrag_email/rechnungs_email/gutschrift_email/lieferschein_email/bestellung_email + *_cc, rechnung_permail, rechnung_papier, abweichende_rechnungsadresse, Lieferant-Konditionen: zahlungsweiselieferant/zahlungszieltagelieferant/zahlungszielskontolieferant, PayPal: paypal/paypalinhaber/paypalwaehrung, SEPA: mandatsreferenz/glaeubigeridentnr, geburtstag", category: "stammdaten", handler: "address", toolName: "openxe-create-address" },
  { action: "edit-address", label: "Adresse bearbeiten", category: "stammdaten", handler: "address", toolName: "openxe-edit-address" },
  { action: "create-delivery-address", label: "Lieferadresse anlegen", category: "stammdaten", handler: "address", toolName: "openxe-create-delivery-address" },
  { action: "edit-delivery-address", label: "Lieferadresse bearbeiten", category: "stammdaten", handler: "address", toolName: "openxe-edit-delivery-address" },
  { action: "delete-delivery-address", label: "Lieferadresse loeschen", category: "stammdaten", handler: "address", toolName: "openxe-delete-delivery-address" },
  { action: "list-categories", label: "Artikelkategorien [+Smart Filter]", category: "stammdaten", handler: "read", toolName: "openxe-list-categories" },
  { action: "create-category", label: "Artikelkategorie anlegen (bezeichnung Pflicht; optional parent, projekt, next_nummer)", category: "stammdaten", handler: "article", toolName: "openxe-create-category" },
  { action: "edit-category", label: "Artikelkategorie bearbeiten (id Pflicht; optional bezeichnung, parent, projekt)", category: "stammdaten", handler: "article", toolName: "openxe-edit-category" },
  { action: "list-properties", label: "Artikeleigenschaften auflisten (Filter: artikel, name, typ, projekt)", category: "stammdaten", handler: "article", toolName: "openxe-list-properties" },
  { action: "create-property", label: "Artikeleigenschaft anlegen (name Pflicht, z.B. 'Farbe', 'Material')", category: "stammdaten", handler: "article", toolName: "openxe-create-property" },
  { action: "edit-property", label: "Artikeleigenschaft bearbeiten (id Pflicht)", category: "stammdaten", handler: "article", toolName: "openxe-edit-property" },
  { action: "list-property-values", label: "Eigenschaftswerte eines Artikels auflisten (Filter: artikel, artikeleigenschaften, wert)", category: "stammdaten", handler: "article", toolName: "openxe-list-property-values" },
  { action: "set-property-value", label: "Eigenschaftswert an einem Artikel setzen (artikel, wert + artikeleigenschaften oder eigenschaft_name)", category: "stammdaten", handler: "article", toolName: "openxe-set-property-value" },
  { action: "list-article-shop-categories", label: "Shopkategorie-Zuordnungen im Artikelbaum auflisten (Filter: artikel, kategorie, haupt; loest Namen & Pfad auf)", category: "stammdaten", handler: "article", toolName: "openxe-list-article-shop-categories" },
  { action: "set-article-shop-categories", label: "Mehrfach-Shopkategorien im Artikelbaum am Artikel setzen (artikel, kategorien [IDs/Namen], optional hauptkategorie, replace, autoCreate)", category: "stammdaten", handler: "article", toolName: "openxe-set-article-shop-categories" },
  { action: "remove-article-shop-category", label: "Shopkategorie-Zuordnung im Artikelbaum entfernen (id oder artikel+kategorie)", category: "stammdaten", handler: "article", toolName: "openxe-remove-article-shop-category" },
  { action: "list-article-onlineshops", label: "Onlineshop-Zuordnungen eines Artikels auflisten (Reiter Onlineshop; Filter: artikel, shop, aktiv)", category: "stammdaten", handler: "article", toolName: "openxe-list-article-onlineshops" },
  { action: "set-article-onlineshop", label: "Einzelfelder einer Onlineshop-Zuordnung setzen (artikel, shop, aktiv, remove). Aus dem Shop nehmen: shop-remove-article, hineinstellen: shop-add-article", category: "stammdaten", handler: "article", toolName: "openxe-set-article-onlineshop" },
  { action: "list-shipping", label: "Versandarten [+Smart Filter]", category: "stammdaten", handler: "read", toolName: "openxe-list-shipping-methods" },
  { action: "list-files", label: "Dateien/Anhaenge auflisten [+Smart Filter]", category: "stammdaten", handler: "read", toolName: "openxe-list-files" },

  { action: "correct-stock", label: "Lagerbestand absolut korrigieren / Inventur ohne Beleg (id oder nummer + menge >= 0, optional lager_platz, grund; Batch via positionen=[...]; dry_run Standard true = nur Vorschau, dry_run=false bucht)", category: "stammdaten", handler: "article", toolName: "openxe-correct-stock" },
  { action: "edit-sales-price-validity", label: "Verkaufspreis-Gueltigkeitsende aendern (id=Preis-ID; gueltig_bis: optional, YYYY-MM-DD oder Standard null fuer unbefristet; kein Preisbetrag)", category: "stammdaten", handler: "article", toolName: "openxe-edit-sales-price-validity" },

  // === Belege ===
  { action: "list-orders", label: "Auftraege auflisten [+Smart Filter] (belegnr, kundennummer, status_preset: offen|entwurf, zeitraum, where inkl. positionen.nummer, format: csv-positions)", category: "belege", handler: "document-read", toolName: "openxe-list-orders" },
  { action: "get-order", label: "Auftrag nach ID (include=positionen fuer Details)", category: "belege", handler: "document-read", toolName: "openxe-get-order" },
  { action: "list-invoices", label: "Rechnungen auflisten [+Smart Filter] (belegnr, kundennummer, status_preset: offen|unbezahlt|bezahlt|ueberfaellig|entwurf|mahnkandidaten, zeitraum, where inkl. positionen.nummer, format: csv-positions)", category: "belege", handler: "document-read", toolName: "openxe-list-invoices" },
  { action: "get-invoice", label: "Rechnung nach ID (include=positionen fuer Details)", category: "belege", handler: "document-read", toolName: "openxe-get-invoice" },
  { action: "list-quotes", label: "Angebote auflisten [+Smart Filter] (belegnr, kundennummer, status_preset: offen|angenommen|abgelehnt, zeitraum, where inkl. positionen.nummer, format: csv-positions)", category: "belege", handler: "document-read", toolName: "openxe-list-quotes" },
  { action: "get-quote", label: "Angebot nach ID (include=positionen fuer Details)", category: "belege", handler: "document-read", toolName: "openxe-get-quote" },
  { action: "list-delivery-notes", label: "Lieferscheine auflisten [+Smart Filter] (belegnr, kundennummer, zeitraum, where inkl. positionen.nummer, format: csv-positions). status_preset wird fuer dieses Tool nicht unterstuetzt.", category: "belege", handler: "document-read", toolName: "openxe-list-delivery-notes" },
  { action: "get-delivery-note", label: "Lieferschein nach ID (include=positionen fuer Details)", category: "belege", handler: "document-read", toolName: "openxe-get-delivery-note" },
  { action: "list-credit-memos", label: "Gutschriften auflisten [+Smart Filter] (belegnr, kundennummer, zeitraum, where inkl. positionen.nummer, format: csv-positions). status_preset wird fuer dieses Tool nicht unterstuetzt.", category: "belege", handler: "document-read", toolName: "openxe-list-credit-memos" },
  { action: "get-credit-memo", label: "Gutschrift nach ID (include=positionen fuer Details)", category: "belege", handler: "document-read", toolName: "openxe-get-credit-memo" },
  { action: "create-order", label: "Neuen Auftrag erstellen (adresse=Kunden-ID, positionen: [{nummer, menge, preis}], keine bezeichnung in Positionen). kundennummer wird automatisch aus der Adresse gezogen — NICHT selbst angeben. Adresse muss eine Kundennummer haben, sonst Fehler.", category: "belege", handler: "document", toolName: "openxe-create-order" },
  { action: "create-quote", label: "Neues Angebot erstellen (adresse=Kunden-ID, positionen: [{nummer, menge, preis}], optional gueltigbis). kundennummer wird automatisch aus der Adresse gezogen.", category: "belege", handler: "document", toolName: "openxe-create-quote" },
  { action: "create-invoice", label: "Neue Rechnung erstellen (adresse=Kunden-ID, positionen: [{nummer, menge, preis}] — preis ist Pflicht). kundennummer automatisch aus Adresse.", category: "belege", handler: "document", toolName: "openxe-create-invoice" },
  { action: "create-credit-note", label: "Gutschrift erstellen (adresse=Kunden-ID, positionen: [{nummer, menge, preis}], optional rechnungid). kundennummer automatisch aus Adresse.", category: "belege", handler: "document", toolName: "openxe-create-credit-note" },
  { action: "edit-order", label: "Auftrag bearbeiten (Header-Felder: id, lieferdatum, versandart, zahlungsweise, freitext, internebezeichnung)", category: "belege", handler: "document", toolName: "openxe-edit-order" },
  { action: "edit-invoice", label: "Rechnung bearbeiten (id, zahlungsweise, zahlungszieltage, freitext, internebezeichnung)", category: "belege", handler: "document", toolName: "openxe-edit-invoice" },
  { action: "edit-quote", label: "Angebot bearbeiten (id, gueltigbis, zahlungsweise, freitext, internebezeichnung, lieferbedingung)", category: "belege", handler: "document", toolName: "openxe-edit-quote" },
  { action: "edit-delivery-note", label: "Lieferschein bearbeiten (id, versandart, freitext, internebezeichnung)", category: "belege", handler: "document", toolName: "openxe-edit-delivery-note" },
  { action: "edit-credit-memo", label: "Gutschrift bearbeiten (id, zahlungsweise, freitext, internebezeichnung)", category: "belege", handler: "document", toolName: "openxe-edit-credit-memo" },
  { action: "convert-quote-to-order", label: "Angebot zu Auftrag weiterfuehren", category: "belege", handler: "document", toolName: "openxe-convert-quote-to-order" },
  { action: "convert-to-invoice", label: "Auftrag zu Rechnung weiterfuehren", category: "belege", handler: "document", toolName: "openxe-convert-order-to-invoice" },
  { action: "release-order", label: "Auftrag freigeben", category: "belege", handler: "document", toolName: "openxe-release-order" },
  { action: "release-invoice", label: "Rechnung freigeben", category: "belege", handler: "document", toolName: "openxe-release-invoice" },
  { action: "mark-invoice-paid", label: "Rechnung als bezahlt markieren", category: "belege", handler: "document", toolName: "openxe-mark-invoice-paid" },
  { action: "delete-draft-invoice", label: "Entwurfs-Rechnung loeschen", category: "belege", handler: "document", toolName: "openxe-delete-draft-invoice" },
  { action: "get-document-pdf", label: "PDF eines Belegs abrufen (typ + id)", category: "belege", handler: "document", toolName: "openxe-get-document-pdf" },
  { action: "batch-pdf", label: "Mehrere Beleg-PDFs herunterladen (max 20, Filter: ids/status_preset/zeitraum/where)", category: "belege", handler: "batch-pdf", toolName: "openxe-batch-pdf" },

  // === Beschaffung (Einkauf) ===
  { action: "list-purchase-orders", label: "Bestellungen auflisten [+Smart Filter] (Filter: status, belegnr, lieferantennummer, name, zeitraum)", category: "beschaffung", handler: "procurement", toolName: "openxe-list-purchase-orders" },
  { action: "get-purchase-order", label: "Einzelne Bestellung mit Positionen abrufen", category: "beschaffung", handler: "procurement", toolName: "openxe-get-purchase-order" },
  { action: "create-purchase-order", label: "Neue Bestellung anlegen (adresse, positionen [{nummer, menge, preis}], lieferdatum, einkaeufer)", category: "beschaffung", handler: "procurement", toolName: "openxe-create-purchase-order" },
  { action: "edit-purchase-order", label: "Bestellung bearbeiten (id, lieferdatum, einkaeufer, versandart, ...)", category: "beschaffung", handler: "procurement", toolName: "openxe-edit-purchase-order" },
  { action: "release-purchase-order", label: "Bestellung freigeben", category: "beschaffung", handler: "procurement", toolName: "openxe-release-purchase-order" },

  // === Berichte ===
  { action: "report-revenue", label: "Umsatzbericht (nach Kunde/Artikel/Monat/Quartal/Jahr/Projekt)", category: "berichte", handler: "report", toolName: "openxe-report-revenue" },
  { action: "report-open-items", label: "Offene-Posten-Liste / Altersstruktur / Kreditlimit-Auslastung", category: "berichte", handler: "report", toolName: "openxe-report-open-items" },
  { action: "report-stock", label: "Lagerbestand / Nachbestellbedarf / Lagerwert", category: "berichte", handler: "report", toolName: "openxe-report-stock" },
  { action: "report-procurement", label: "Beschaffungsbericht (Volumen/Lieferant, offene Bestellungen)", category: "berichte", handler: "report", toolName: "openxe-report-procurement" },
  { action: "report-period-comparison", label: "Periodenvergleich (aktuell vs. Vorperiode)", category: "berichte", handler: "report", toolName: "openxe-report-period-comparison" },
  { action: "report-dummy-articles", label: "Dummy-Artikel-Auswertung (Nr. 100000 nach Bezeichnung, Umsatz, Haeufigkeit & Stammartikel-Kandidaten)", category: "berichte", handler: "report", toolName: "openxe-report-dummy-articles" },

  // === Shop / Sonstiges ===
  { action: "list-subscriptions", label: "Abo-Artikel auflisten [+Smart Filter] (Filter: adresse, artikel, gruppe, projekt, bezeichnung)", category: "shop", handler: "subscription", toolName: "openxe-list-subscriptions" },
  { action: "get-subscription", label: "Abo-Artikel nach ID abrufen (alle Details)", category: "shop", handler: "subscription", toolName: "openxe-get-subscription" },
  { action: "create-subscription", label: "Abo-Artikel anlegen (bezeichnung, adresse, preisart: monat/jahr/wochen/einmalig/30tage/360tage)", category: "shop", handler: "subscription", toolName: "openxe-create-subscription" },
  { action: "edit-subscription", label: "Abo-Artikel bearbeiten", category: "shop", handler: "subscription", toolName: "openxe-edit-subscription" },
  { action: "delete-subscription", label: "Abo-Artikel kuendigen", category: "shop", handler: "subscription", toolName: "openxe-delete-subscription" },
  { action: "create-crm-document", label: "CRM-Dokument anlegen (Notiz/Email/Telefonat)", category: "shop", handler: "subscription", toolName: "openxe-create-crm-document" },
  { action: "create-tracking", label: "Trackingnummer anlegen", category: "shop", handler: "subscription", toolName: "openxe-create-tracking" },
  { action: "create-resubmission", label: "Wiedervorlage/Aufgabe anlegen", category: "shop", handler: "subscription", toolName: "openxe-create-resubmission" },
  { action: "upload-file", label: "Datei hochladen (an Auftrag/Kunde/Artikel etc. anhaengen)", category: "shop", handler: "subscription", toolName: "openxe-upload-file" },
  { action: "list-shops", label: "Onlineshops auflisten (ID, Name, aktiv, ausblenden_aktiv)", category: "shop", handler: "shop-assignment", toolName: "openxe-list-shops" },
  { action: "shop-remove-article", label: "Artikel aus einem Onlineshop nehmen, wird beim naechsten Sync ausgeblendet (nummern=[...], shop=ID oder Name; ohne shop nur bei genau einem aktiven Shop, sonst nachfragen)", category: "shop", handler: "shop-assignment", toolName: "openxe-shop-remove-article" },
  { action: "shop-add-article", label: "Artikel in einen Onlineshop stellen, wird beim naechsten Sync uebertragen (nummern=[...], shop=ID oder Name)", category: "shop", handler: "shop-assignment", toolName: "openxe-shop-add-article" },
  { action: "shop-status", label: "Onlineshop-Status (verbunden? + Verbindungstest; Shop = der mit dem API-Account verknuepfte, kein Shop-Parameter)", category: "shop", handler: "shop", toolName: "openxe-shop-status" },
  { action: "shop-statistics", label: "Onlineshop-Kennzahlen (Auftraege offen/im Versand, Pakete, Umsatz/DB heute/gestern)", category: "shop", handler: "shop", toolName: "openxe-shop-statistics" },
  { action: "shop-push-article", label: "SCHREIBT IM SHOP: Artikel an Onlineshop uebertragen (articlenumber; Matrix-Elternartikel inkl. Varianten als Variationen, wenn 'Varianten uebertragen' im Shop aktiv)", category: "shop", handler: "shop", toolName: "openxe-shop-push-article" },
  { action: "shop-sync-stock", label: "SCHREIBT IM SHOP: Lagerbestand eines Artikels an den Shop senden (articlenumber; Varianten einzeln)", category: "shop", handler: "shop", toolName: "openxe-shop-sync-stock" },
  { action: "shop-import-order", label: "SCHREIBT: einzelne Shop-Bestellung nach OpenXE importieren (ordernumber; legt Auftrag an, meldet Status an Shop)", category: "shop", handler: "shop", toolName: "openxe-shop-import-order" },

  // === Zeiterfassung ===
  { action: "clock-status", label: "Stechuhr-Status abfragen (ein-/ausgestempelt)", category: "zeiterfassung", handler: "time", toolName: "openxe-clock-status" },
  { action: "clock-action", label: "Ein-/Ausstempeln (kommen/gehen/pausestart/pausestop)", category: "zeiterfassung", handler: "time", toolName: "openxe-clock-action" },
  { action: "clock-summary", label: "Wochen-Zeituebersicht (Soll/Ist, Ueberstunden, Urlaub)", category: "zeiterfassung", handler: "time", toolName: "openxe-clock-summary" },
  { action: "list-time-entries", label: "Zeiteintraege auflisten [+Smart Filter] (Filter: adresse, projekt, von, bis)", category: "zeiterfassung", handler: "time", toolName: "openxe-list-time-entries" },
  { action: "create-time-entry", label: "Zeiteintrag erstellen", category: "zeiterfassung", handler: "time", toolName: "openxe-create-time-entry" },
  { action: "edit-time-entry", label: "Zeiteintrag bearbeiten", category: "zeiterfassung", handler: "time", toolName: "openxe-edit-time-entry" },
  { action: "delete-time-entry", label: "Zeiteintrag loeschen", category: "zeiterfassung", handler: "time", toolName: "openxe-delete-time-entry" },

  // === Business Queries ===
  ...Object.entries(BUSINESS_PRESETS).map(([key, preset]) => ({
    action: `bq-${key}`,
    label: preset.description,
    category: "business" as Category,
    handler: "business-query" as const,
    toolName: "openxe-business-query",
  })),

  // === System ===
  { action: "server-time", label: "Serverzeit abrufen", category: "system", handler: "subscription", toolName: "openxe-server-time" },

  // === Dashboard ===
  { action: "dashboard", label: "KPI abrufen (umsatz-monat, umsatz-jahr, offene-auftraege, offene-rechnungen, ueberfaellige-rechnungen, top-kunde, auftragseingang-woche, artikel-anzahl, kunden-anzahl, offene-bestellungen, bestellvolumen-monat)", category: "dashboard", handler: "dashboard", toolName: "openxe-dashboard" },
];

// Build lookup map
const ACTION_MAP = new Map<string, ActionEntry>();
for (const entry of ACTION_REGISTRY) {
  ACTION_MAP.set(entry.action, entry);
}

// --- Discover Loop Protection ---
//
// Counter is keyed on (session id, call signature). The session part
// isolates HTTP clients from each other. The signature part (`category`)
// prevents legitimate narrowing — discover() -> discover({category: "belege"})
// — from being throttled as if it were a repetition loop.

const DISCOVER_WINDOW_MS = 60_000; // 60 seconds
const DISCOVER_MAX_FULL = 1; // first call returns full listing
const DISCOVER_MAX_SHORT = 3; // calls 2-3 return short reminder
// calls 4+ return STOP message

const DEFAULT_SESSION = "__default__";
// Non-printing separator. Session ids come from MCP transports (UUIDs) and
// category comes from a Zod enum — neither can contain this char, so the
// (session, category) tuple round-trips unambiguously.
const BUCKET_SEPARATOR = "\u0000";
const discoverCallLogs = new Map<string, number[]>();

function bucketKey(sessionId: string, category: string): string {
  return `${sessionId}${BUCKET_SEPARATOR}${category}`;
}

function getDiscoverCallCount(
  sessionId: string = DEFAULT_SESSION,
  category: string = "alle"
): number {
  const now = Date.now();
  const key = bucketKey(sessionId, category);
  const pruned = (discoverCallLogs.get(key) ?? []).filter(
    (ts) => now - ts < DISCOVER_WINDOW_MS
  );
  pruned.push(now);
  discoverCallLogs.set(key, pruned);
  return pruned.length;
}

/**
 * Drop the discover log for a session — call on session close so the Map
 * doesn't grow unbounded across long-lived server processes. Removes all
 * call-signature buckets that belong to the given session.
 */
export function forgetDiscoverCallLog(sessionId: string): void {
  const prefix = `${sessionId}${BUCKET_SEPARATOR}`;
  for (const key of discoverCallLogs.keys()) {
    if (key.startsWith(prefix)) {
      discoverCallLogs.delete(key);
    }
  }
}

/** Reset all loop protection (used in tests). */
export function resetDiscoverCallLog(): void {
  discoverCallLogs.clear();
}

// --- Discover Tool ---

const DiscoverInput = z.object({
  category: z
    .enum(["stammdaten", "belege", "beschaffung", "berichte", "business", "shop", "zeiterfassung", "system", "dashboard", "alle"])
    .optional()
    .default("alle")
    .describe("Kategorie-Filter (default: alle)"),
});

export const DISCOVER_TOOL_DEFINITION: ToolDefinition = {
  name: "openxe-discover",
  description:
    "Shows available OpenXE actions. Call ONCE at conversation start, then use 'openxe' tool to execute actions. Do NOT call more than once per conversation. Optional: category filter.",
  inputSchema: zodToJsonSchema(DiscoverInput) as Record<string, unknown>,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};

const CATEGORY_LABELS: Record<Category, string> = {
  stammdaten: "Stammdaten",
  belege: "Belege",
  beschaffung: "Beschaffung (Einkauf)",
  berichte: "Berichte (Reports)",
  business: "Business Queries",
  shop: "Shop / CRM / Sonstiges",
  zeiterfassung: "Zeiterfassung",
  system: "System",
  dashboard: "Dashboard",
};

const CATEGORY_ORDER: Category[] = ["stammdaten", "belege", "beschaffung", "berichte", "business", "shop", "zeiterfassung", "system", "dashboard"];

export function handleDiscover(
  args: Record<string, unknown>,
  sessionId?: string,
  policy?: AccessPolicy
): ToolResult {
  const { category } = DiscoverInput.parse(args);
  const callCount = getDiscoverCallCount(sessionId, category);

  // Empty error for excessive calls (4+) — minimal response to starve the loop
  if (callCount > DISCOVER_MAX_SHORT) {
    return {
      content: [{
        type: "text",
        text: "Error: tool rate limit exceeded.",
      }],
      isError: true,
    };
  }

  // Short reminder for repeated calls (2-3)
  if (callCount > DISCOVER_MAX_FULL) {
    return {
      content: [{
        type: "text",
        text: "You already have the action list. Do NOT call openxe-discover again. Use the 'openxe' tool with action=<name> and params={...} to execute an action. Example: openxe action=dashboard params={kpi:\"umsatz-monat\"}",
      }],
      isError: true,
    };
  }

  const categories = category === "alle" ? CATEGORY_ORDER : [category as Category];
  const visibleEntries = policy?.isRestricted
    ? ACTION_REGISTRY.filter((e) => policy.isActionAllowed(e.action))
    : ACTION_REGISTRY;

  const lines: string[] = [];

  if (policy?.isRestricted) {
    lines.push(`=== Aktiver Zugriffs-Scope: ${policy.describe()} ===`);
    if (policy.allowedUploadObjektTypes) {
      lines.push(`Hinweis: upload-file ist auf objekt_typ=[${[...policy.allowedUploadObjektTypes].join(", ")}] beschraenkt.`);
    }
    lines.push("");
  }

  // Smart Filter documentation (shown at top for "alle" or when list categories are included)
  const hasListAction = visibleEntries.some((e) => e.action.startsWith("list-"));
  if (hasListAction && (category === "alle" || ["stammdaten", "belege", "beschaffung"].includes(category as string))) {
    lines.push("=== Smart Filter (verfuegbar auf allen list-* Aktionen) ===");
    lines.push('where         Client-seitige Filter: {plz: {startsWith: "2"}}, {email: {empty: true}}, {name: {contains: "Mueller"}}');
    lines.push("              Operatoren: equals, contains, startsWith, endsWith, gt, lt, gte, lte, range, empty, notEmpty, in, containsAny, containsAll");
    lines.push('              Dot-Notation fuer verschachtelte Array-Felder: {"positionen.nummer": {containsAll: ["ART-001", "ART-002"]}}');
    lines.push('fields        Nur bestimmte Felder: ["kundennummer", "name", "plz"]');
    lines.push('sort_field    Sortieren nach Feld (z.B. "gesamtsumme", "datum", "name"). list-purchase-orders akzeptiert zusaetzlich die legacy-Form sort="field_asc".');
    lines.push('sort_order    "asc" oder "desc" (Paar mit sort_field)');
    lines.push("limit         Max. Ergebnisse (z.B. 10 fuer Top-10)");
    lines.push("format        Ausgabeformat: json, table, csv, csv-positions, ids");
    lines.push("              csv-positions: eine CSV-Zeile pro Belegposition (nur fuer Beleg-List-Tools wie list-invoices, list-orders; nicht fuer list-purchase-orders)");
    lines.push('zeitraum      Datum-Shortcut: "heute", "diese-woche", "letzter-monat", "oktober-2025", "Q3-2025", "2025"');
    lines.push("status_preset Status-Filter, entity-spezifisch:");
    lines.push("              list-quotes: offen | angenommen | abgelehnt");
    lines.push("              list-orders: offen | entwurf");
    lines.push("              list-invoices: offen | unbezahlt | bezahlt | ueberfaellig | entwurf | mahnkandidaten");
    lines.push("              list-delivery-notes / list-credit-memos: nicht unterstuetzt");
    lines.push("              list-purchase-orders: offen | freigegeben | bestellt | angemahnt | empfangen | aktiv");
    lines.push("              (fuer business-query-Presets openxe-business-query nutzen)");
    lines.push('aggregate     Aggregation: "count", {sum: "gesamtsumme"}, {groupBy: "land", count: true}');
    lines.push("");
  }

  for (const cat of categories) {
    const entries = visibleEntries.filter((e) => e.category === cat);
    if (entries.length === 0) continue;

    lines.push(`=== ${CATEGORY_LABELS[cat]} ===`);
    for (const entry of entries) {
      const padded = entry.action.padEnd(26);
      lines.push(`${padded}${entry.label}`);
    }
    lines.push("");
  }

  lines.push("Nutze openxe mit action=<name> und params={...} um eine Aktion auszufuehren.");

  if (category === "alle" && !policy?.isRestricted) {
    lines.push("");
    lines.push("=== Beispiel-Workflows ===");
    lines.push('Kunden suchen: openxe action=list-addresses params={where:{name:{contains:"Mueller"}}}');
    lines.push('Top 5 Auftraege: openxe action=list-orders params={sort_field:"gesamtsumme",sort_order:"desc",limit:5}');
    lines.push('Umsatz diesen Monat: openxe action=dashboard params={kpi:"umsatz-monat"}');
    lines.push('Unbezahlte Rechnungen: openxe action=business-query params={preset:"offene-rechnungen"}');
    lines.push('Rechnungen mit Artikel A+B: openxe action=list-invoices params={where:{"positionen.nummer":{containsAll:["ART-001","ART-002"]}},format:"csv-positions"}');
  }

  return {
    content: [{ type: "text", text: lines.join("\n") }],
  };
}

// --- Router Tool ---

const RouterInput = z.object({
  action: z
    .string()
    .describe('Aktion (z.B. "list-orders", "get-address", "create-order"). Nutze openxe-discover um verfuegbare Aktionen zu sehen.'),
  params: z
    .record(z.unknown())
    .optional()
    .default({})
    .describe("Aktionsspezifische Parameter (optional)"),
});

export const ROUTER_TOOL_DEFINITION: ToolDefinition = {
  name: "openxe",
  description:
    "Fuehrt eine OpenXE-Aktion aus (Warenwirtschaft / ERP). Rufe openxe-discover EINMAL pro Session fuer die vollstaendige Aktionsliste auf.\n\n" +
    "Beleg-Aktionen (Filter: belegnr, kundennummer, zeitraum, where; status_preset entity-spezifisch — siehe list-*-Label):\n" +
    "  list-invoices       Rechnungen\n" +
    "  list-orders         Auftraege\n" +
    "  list-quotes         Angebote\n" +
    "  list-delivery-notes Lieferscheine\n" +
    "  list-credit-memos   Gutschriften\n" +
    "  get-invoice / get-order / ... (mit id)\n\n" +
    "Zeitraum-Parameter (NICHT filter_jahr o.ae.): 'heute', 'diese-woche', 'dieser-monat', 'letzter-monat', 'letzte-30-tage', 'oktober-2025', 'Q3-2025', '2025'\n\n" +
    "where (clientseitige Filter, auch auf Beleg-Positionen via Dot-Notation):\n" +
    "  Operatoren: equals, contains, startsWith, endsWith, gt, lt, gte, lte, range, empty, notEmpty, in, containsAny, containsAll\n" +
    "  Flach:      {name:{contains:'Mueller'}}, {gesamtsumme:{gt:100}}\n" +
    "  Positionen: {'positionen.nummer':{containsAny:['100003','1000213']}}  -- Rechnungen mit Artikel A oder B\n" +
    "              {'positionen.nummer':{containsAll:['A','B']}}             -- Rechnungen mit BEIDEN Artikeln\n\n" +
    "format: json (default) | table | csv | csv-positions | ids\n" +
    "  csv-positions: EINE CSV-Zeile pro Belegposition mit Kunde+Belegnr+Datum als Prefix und Artikelnummer/Bezeichnung/Beschreibung/Menge/Einheit/Preis/Gesamtpreis als Positionsspalten. Nutzt automatisch include=positionen.\n\n" +
    "Beispiele:\n" +
    "  Rechnungen 2025 mit Artikel 100003 oder 1000213 als Positions-CSV:\n" +
    "    {action:'list-invoices', params:{zeitraum:'2025', where:{'positionen.nummer':{containsAny:['100003','1000213']}}, format:'csv-positions'}}\n" +
    "  Offene Auftraege diesen Monat:\n" +
    "    {action:'list-orders', params:{zeitraum:'dieser-monat', status_preset:'offen'}}\n" +
    "  Umsatz aktueller Monat:\n" +
    "    {action:'dashboard', params:{kpi:'umsatz-monat'}}",
  inputSchema: zodToJsonSchema(RouterInput) as Record<string, unknown>,
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
};

export async function handleRouter(
  args: Record<string, unknown>,
  client: OpenXEClient,
  policy?: AccessPolicy
): Promise<ToolResult> {
  let action: string;
  let params: Record<string, unknown>;
  try {
    ({ action, params } = RouterInput.parse(args));
  } catch (err) {
    if (err instanceof z.ZodError) return formatZodErrorResult("openxe", err);
    throw err;
  }

  const entry = ACTION_MAP.get(action);
  if (!entry) {
    const allowedList = policy?.isRestricted
      ? ACTION_REGISTRY.filter((e) => policy.isActionAllowed(e.action)).map((e) => e.action)
      : ACTION_REGISTRY.map((e) => e.action);
    return {
      content: [
        {
          type: "text",
          text: `Unbekannte Aktion: "${action}". Verfuegbare Aktionen: ${allowedList.join(", ")}`,
        },
      ],
      isError: true,
    };
  }

  if (policy?.isRestricted && !policy.isActionAllowed(entry.action)) {
    const allowedList = ACTION_REGISTRY.filter((e) => policy.isActionAllowed(e.action)).map(
      (e) => e.action
    );
    return {
      content: [
        {
          type: "text",
          text:
            `Blockiert: Aktion "${entry.action}" ist im aktiven Scope (${policy.describe()}) nicht erlaubt. ` +
            `Erlaubte Aktionen: ${allowedList.join(", ")}`,
        },
      ],
      isError: true,
    };
  }

  if (entry.action === "upload-file" && policy?.allowedUploadObjektTypes) {
    const objektTyp = String(params?.objekt_typ ?? "").trim().toLowerCase();
    if (!policy.allowedUploadObjektTypes.has(objektTyp)) {
      return {
        content: [
          {
            type: "text",
            text:
              `Blockiert: upload-file mit objekt_typ="${objektTyp}" ist im aktiven Scope (${policy.describe()}) nicht erlaubt. ` +
              `Erlaubt: ${[...policy.allowedUploadObjektTypes].join(", ")}.`,
          },
        ],
        isError: true,
      };
    }
  }

  // Dispatch to the appropriate handler. ZodError from a handler's input
  // parse is returned as a correction message (isError result) instead of
  // bubbling to the MCP SDK as a raw -32603 protocol error — local LLMs need
  // actionable feedback to fix their parameters and retry.
  try {
    switch (entry.handler) {
      case "read":
        return await handleReadTool(entry.toolName, params, client);
      case "document-read":
        return await handleDocumentReadTool(entry.toolName, params, client);
      case "document":
        return await handleDocumentTool(entry.toolName, params, client);
      case "address":
        return await handleAddressTool(entry.toolName, params, client);
      case "article":
        return await handleArticleTool(entry.toolName, params, client);
      case "subscription":
        return await handleSubscriptionTool(entry.toolName, params, client);
      case "time":
        return await handleTimeTool(entry.toolName, params, client);
      case "business-query":
        return await handleBusinessQueryTool({ preset: action.replace(/^bq-/, ""), ...params }, client);
      case "batch-pdf":
        return await handleBatchPDFTool(entry.toolName, params, client);
      case "dashboard":
        return await handleDashboardTool(entry.toolName, params, client);
      case "procurement":
        return await handleProcurementTool(entry.toolName, params, client);
      case "report":
        return await handleReportTool(entry.toolName, params, client);
      case "shop":
        return await handleShopTool(entry.toolName, params, client);
      case "shop-assignment":
        return await handleShopAssignmentTool(entry.toolName, params, client);
      default:
        return {
          content: [{ type: "text", text: `Internal error: unknown handler "${entry.handler}"` }],
          isError: true,
        };
    }
  } catch (err) {
    if (err instanceof z.ZodError) {
      return formatZodErrorResult(action, err);
    }
    throw err;
  }
}

// Exported for testing
export { ACTION_REGISTRY, ACTION_MAP, CATEGORY_ORDER, CATEGORY_LABELS };
export type { ActionEntry, Category };
