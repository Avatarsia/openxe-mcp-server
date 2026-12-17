import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { OpenXEClient, OpenXEApiError } from "../client/openxe-client.js";

/*
 * Take articles out of an online shop or put them into it, by article number.
 *
 * OpenXE does the work (`/v1/artikel_onlineshops`): it queues the product for
 * hiding or for the next export and reports the effect as `shop_sync`. Servers
 * without `/v1/onlineshops` lack this and would leave the product visible, so
 * the shop list is always loaded before anything is written.
 */

const PERMISSION_MISSING = 7421;
const MAX_NUMBERS = 100;
const HIDE_LIMIT_PER_RUN = 20;

// --- Input Schemas ---

const NumberOrText = z.union([z.string(), z.number()]).transform((v) => String(v).trim());

const AssignmentInput = z.object({
  nummern: z
    .preprocess((v) => (v === undefined || Array.isArray(v) ? v : [v]), z.array(NumberOrText))
    .transform((list) => [...new Set(list)])
    .refine((list) => list.length >= 1 && list.length <= MAX_NUMBERS && list.every((n) => n.length > 0), {
      message: `nummern braucht 1 bis ${MAX_NUMBERS} nicht leere Artikelnummern`,
    }),
  shop: NumberOrText.optional().transform((v) => v || undefined),
});

// JSON schema shown to the LLM (plain shape; runtime parsing above coerces).
const AssignmentJsonSchema = z.object({
  nummern: z.array(z.string()).min(1).max(MAX_NUMBERS).describe("Exakte Artikelnummern (1 bis 100)"),
  shop: z
    .string()
    .optional()
    .describe("Shop-ID oder exakter Shop-Name (siehe list-shops). Nur weglassen, wenn es genau einen aktiven Shop gibt."),
});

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

interface Shop {
  id: number;
  bezeichnung: string;
  aktiv: boolean;
}

type Row = Record<string, unknown>;

interface ArticleResult {
  nummer: string;
  name?: unknown;
  ok: boolean;
  status?: string;
  hinweis?: string;
  fehler?: string;
}

// --- Tool Definitions ---

const SYNC_NOTE =
  "Wirkt im Shop erst beim naechsten Sync. Mehrere Artikel in einem Aufruf uebergeben; ein Aufruf betrifft genau einen Shop. " +
  "Nennt der Nutzer bei mehreren Shops keinen, nachfragen. Varianten folgen dem Hauptartikel.";

export const SHOP_ASSIGNMENT_TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: "openxe-list-shops",
    description:
      "Onlineshops auflisten (GET /v1/onlineshops): id, bezeichnung, aktiv, modulename, ausblenden_aktiv " +
      "(1 = Produkte verschwinden nach dem Entfernen aus dem Shop), abgleich_aktiv (0 = entfernte Produkte bleiben vorerst sichtbar), " +
      "export_aktiv (0 = neue Zuordnungen werden nicht uebertragen). Braucht API-Recht list_onlineshops.",
    inputSchema: zodToJsonSchema(z.object({})) as Record<string, unknown>,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "openxe-shop-remove-article",
    description: "Artikel aus einem Onlineshop nehmen: Zuordnung deaktivieren und Produkt ausblenden (nicht loeschen). " + SYNC_NOTE,
    inputSchema: zodToJsonSchema(AssignmentJsonSchema) as Record<string, unknown>,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "openxe-shop-add-article",
    description: "Artikel in einen Onlineshop stellen: Zuordnung aktivieren und zur Uebertragung vormerken. " + SYNC_NOTE,
    inputSchema: zodToJsonSchema(AssignmentJsonSchema) as Record<string, unknown>,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];

// --- Helpers ---

function textResult(body: unknown, isError = false): ToolResult {
  return { ...(isError ? { isError } : {}), content: [{ type: "text", text: JSON.stringify(body, null, 2) }] };
}

async function fetchRows(client: OpenXEClient, path: string, params: Record<string, string | number>): Promise<Row[]> {
  const { data } = await client.get<unknown>(path, params);
  const rows = Array.isArray(data) ? data : (data as { data?: unknown } | undefined)?.data;
  return Array.isArray(rows) ? (rows as Row[]) : [];
}

/** client.get() turns a 404 into an empty list, so an old server looks like one without shops. */
const NO_SHOPS =
  "Keine Onlineshops abrufbar, nichts geaendert. Moegliche Ursachen: OpenXE-Version ohne GET /v1/onlineshops, " +
  "fehlendes API-Recht list_onlineshops oder kein Shop angelegt.";

function selectShop(shops: Shop[], wanted: string | undefined): Shop | string {
  if (shops.length === 0) return NO_SHOPS;
  if (wanted === undefined) {
    const active = shops.filter((s) => s.aktiv);
    if (active.length === 1) return active[0];
    return active.length === 0 ? "Kein aktiver Onlineshop vorhanden." : "Mehrere aktive Onlineshops: bitte shop angeben.";
  }
  const byId = /^\d+$/.test(wanted) ? shops.filter((s) => s.id === Number(wanted)) : [];
  const matches = byId.length > 0 ? byId : shops.filter((s) => s.bezeichnung.toLowerCase() === wanted.toLowerCase());
  if (matches.length === 0) return `Onlineshop "${wanted}" nicht gefunden.`;
  if (matches.length > 1) return `Onlineshop "${wanted}" ist mehrdeutig: bitte die ID angeben.`;
  if (!matches[0].aktiv) return `Onlineshop "${matches[0].bezeichnung}" ist inaktiv und wird nicht synchronisiert.`;
  return matches[0];
}

async function findArticle(client: OpenXEClient, nummer: string): Promise<Row> {
  // nummer_exakt is a LIKE filter: wildcards and case must be ruled out here.
  const rows = await fetchRows(client, "/v1/artikel", { nummer_exakt: nummer, items: 100 });
  const matches = rows.filter((a) => String(a.nummer).trim() === nummer && Number(a.geloescht ?? 0) !== 1);
  if (matches.length === 0) throw new Error("Artikelnummer nicht gefunden");
  if (matches.length > 1) throw new Error("Artikelnummer nicht eindeutig");
  return matches[0];
}

/** Writes the assignment and returns the effect reported by OpenXE. */
async function setAssignment(client: OpenXEClient, artikel: number, shop: number, aktiv: 0 | 1): Promise<string | undefined> {
  const path = "/v1/artikel_onlineshops";
  const body = { artikel, shop, aktiv };
  const rows = await fetchRows(client, path, { artikel, shop, items: 100 });
  if (rows.length === 0) {
    return syncOf(await client.post(path, body));
  }
  const active = rows.filter((r) => Number(r.aktiv) === 1);
  // Removing must reach every active row, adding must not activate a second one.
  const targets = active.length === 0 ? rows.slice(0, 1) : aktiv === 0 ? active : active.slice(0, 1);
  let effect: string | undefined;
  for (const row of targets) {
    const sync = syncOf(await client.put(`${path}/${Number(row.id)}`, body));
    if (effect === undefined || sync !== "unchanged") effect = sync;
  }
  return effect;
}

function syncOf(response: { data: unknown }): string | undefined {
  const sync = (response.data as { data?: { shop_sync?: unknown } } | undefined)?.data?.shop_sync;
  return typeof sync === "string" ? sync : undefined;
}

function statusText(sync: string | undefined, aktiv: 0 | 1): string {
  switch (sync) {
    case "hide_queued":
      return "wird beim naechsten Sync ausgeblendet";
    case "hide_waiting":
      return "vorgemerkt, bleibt aber sichtbar: automatischer Abgleich des Shops ist aus";
    case "hide_manual":
      return "Ausblenden frueher gescheitert, bleibt sichtbar: im Shop manuell pruefen";
    case "still_visible":
      return "Zuordnung entfernt, Produkt bleibt im Shop sichtbar";
    case "transfer_queued":
      return "wird beim naechsten Sync uebertragen";
    case "transfer_waiting":
      return "zugeordnet, wird aber nicht uebertragen: Artikelexport des Shops ist aus";
    case "unchanged":
      // A removal is unchanged only while another assignment keeps the article in the shop.
      return aktiv === 1 ? "war schon zugeordnet" : "noch ueber eine andere Zuordnung im Shop, nichts ausgeblendet";
    default:
      return aktiv === 1 ? "gespeichert, Uebertragung nicht bestaetigt" : "gespeichert, Ausblenden nicht bestaetigt";
  }
}

// --- Handler ---

export async function handleShopAssignmentTool(
  toolName: string,
  args: Record<string, unknown>,
  client: OpenXEClient
): Promise<ToolResult> {
  const rawShops = async (): Promise<Row[]> => {
    try {
      return await fetchRows(client, "/v1/onlineshops", { items: 100 });
    } catch (err) {
      // Same explanation as for an empty list; other errors (login, connection) speak for themselves.
      if (err instanceof OpenXEApiError && err.code === PERMISSION_MISSING) return [];
      throw err;
    }
  };

  if (toolName === "openxe-list-shops") {
    const shops = await rawShops();
    return shops.length === 0 ? textResult({ success: false, error: NO_SHOPS }, true) : textResult({ count: shops.length, data: shops });
  }
  if (toolName !== "openxe-shop-remove-article" && toolName !== "openxe-shop-add-article") {
    return textResult({ success: false, error: `Unknown shop assignment tool: ${toolName}` }, true);
  }

  const aktiv = toolName === "openxe-shop-add-article" ? 1 : 0;
  const input = AssignmentInput.parse(args);
  const shops = (await rawShops()).map(
    (s): Shop => ({ id: Number(s.id), bezeichnung: String(s.bezeichnung ?? "").trim(), aktiv: Number(s.aktiv) === 1 })
  );
  const shop = selectShop(shops, input.shop);
  if (typeof shop === "string") {
    return textResult({ success: false, error: shop, hinweis: "Nichts geaendert.", shops }, true);
  }

  const ergebnisse: ArticleResult[] = [];
  let hidden = 0;
  for (const nummer of input.nummern) {
    try {
      const article = await findArticle(client, nummer);
      const sync = await setAssignment(client, Number(article.id), shop.id, aktiv);
      if (sync === "hide_queued") hidden++;
      ergebnisse.push({
        nummer,
        name: article.name_de,
        ok: true,
        status: statusText(sync, aktiv),
        ...(aktiv === 1 && [article.inaktiv, article.gesperrt, article.intern_gesperrt].some((flag) => Number(flag) === 1)
          ? { hinweis: "Artikel ist in OpenXE inaktiv oder gesperrt und bleibt im Shop verborgen" }
          : {}),
      });
    } catch (err) {
      ergebnisse.push({ nummer, ok: false, fehler: err instanceof Error ? err.message : String(err) });
    }
  }

  const ok = ergebnisse.filter((r) => r.ok).length;
  return textResult(
    {
      shop: { id: shop.id, bezeichnung: shop.bezeichnung },
      ok,
      fehler: ergebnisse.length - ok,
      ...(hidden > HIDE_LIMIT_PER_RUN
        ? { hinweis: `Je Sync-Lauf werden hoechstens ${HIDE_LIMIT_PER_RUN} Produkte ausgeblendet, es sind mehrere Laeufe noetig.` }
        : {}),
      ergebnisse,
    },
    ok === 0
  );
}
