import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { OpenXEClient, OpenXEApiError } from "../client/openxe-client.js";

/*
 * Shop tools on top of OpenXE's legacy `/shopimport/*` API
 * (classes/Modules/Api/Controller/Legacy/ShopimportController.php).
 *
 * Server-side facts that shape this module:
 * - Every route needs the API-account permission `communicate_with_shop`.
 * - There is NO shop-id parameter: the controller resolves the shop via
 *   `shopexport.api_account_id = <calling API account>` (LIMIT 1). The MCP's
 *   API account must therefore be linked to exactly the target shop.
 * - `sendResponse()` passes HTTP_BAD_REQUEST into the content-type argument,
 *   so failures arrive as HTTP 200 with `{success: false}` — the body must be
 *   checked, not the status code.
 * - Unknown shop / inactive shop / unknown article come back as 404 (7452).
 *   GETs therefore use `getRaw()`: `client.get()` would turn a 404 on a
 *   non-numeric path into an empty list and hide the error.
 *
 * Deliberately NOT exposed: auth (redundant, status performs the same
 * check), import-article (WooCommerce importer has no ImportGetArticle),
 * disconnect/reconnect (switch the whole shop off/on, stops order import and
 * stock sync), refund (creates credit notes, payload is importer-specific).
 */

// --- Input Schemas ---

const EmptyInput = z.object({}).describe("No parameters required");

const nonEmptyNumber = (label: string) =>
  z
    .union([z.string(), z.number()])
    .transform((v) => String(v).trim())
    .refine((v) => v.length > 0, { message: `${label} darf nicht leer sein` });

const ArticleNumberInput = z.object({
  articlenumber: nonEmptyNumber("articlenumber"),
});

const OrderNumberInput = z.object({
  ordernumber: nonEmptyNumber("ordernumber"),
});

// JSON schemas shown to the LLM (plain shapes; runtime parsing above coerces).
const ArticleNumberJsonSchema = z.object({
  articlenumber: z
    .union([z.string(), z.number()])
    .describe(
      "OpenXE-Artikelnummer (Feld `nummer`, z.B. \"1000004\") oder Shop-Fremdnummer. Klartext — wird automatisch base64-kodiert."
    ),
});

const OrderNumberJsonSchema = z.object({
  ordernumber: z
    .union([z.string(), z.number()])
    .describe(
      "Bestellnummer im Shop (WooCommerce: numerische Bestell-ID). Klartext — wird automatisch base64-kodiert."
    ),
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

const SHOP_LINK_NOTE =
  "Shop wird serverseitig ueber den API-Account bestimmt (shopexport.api_account_id), kein Shop-ID-Parameter. " +
  "Braucht API-Recht communicate_with_shop.";

// --- Tool Definitions ---

export const SHOP_TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: "openxe-shop-status",
    description:
      "Status des mit dem API-Account verknuepften Onlineshops (GET /shopimport/status): connected=true/false; " +
      "bei aktivem Shop wird zusaetzlich die Verbindung OpenXE -> Shop getestet. Nur lesend. " +
      SHOP_LINK_NOTE,
    inputSchema: zodToJsonSchema(EmptyInput) as Record<string, unknown>,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  {
    name: "openxe-shop-statistics",
    description:
      "Kennzahlen des verknuepften Shops (GET /shopimport/statistics): Auftraege im Versand/offen, Pakete heute/gestern, " +
      "Auftragseingang und Deckungsbeitrag heute/gestern. Nur lesend. " +
      SHOP_LINK_NOTE,
    inputSchema: zodToJsonSchema(EmptyInput) as Record<string, unknown>,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "openxe-shop-push-article",
    description:
      "SCHREIBT IM SHOP: Artikel an den verknuepften Onlineshop uebertragen, wie 'Artikel > Online-Shop > uebertragen' " +
      "(POST /shopimport/articletoshop/{base64}). Legt das Produkt an oder aktualisiert es. Matrix-Elternartikel: " +
      "Varianten werden als Shop-Variationen mitgesendet, wenn im Shop 'Varianten uebertragen' aktiv ist. " +
      "Ist im Shop 'Artikelexport' aus, wird nur der Lagerbestand gesendet. Inaktive Artikel setzt WooCommerce auf 'private'. " +
      "success=true heisst nur 'Export ausgefuehrt' — das Einzelergebnis des Shops liefert die API nicht; " +
      "danach mit list-article-onlineshops bzw. im Shop pruefen. " +
      SHOP_LINK_NOTE,
    inputSchema: zodToJsonSchema(ArticleNumberJsonSchema) as Record<string, unknown>,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  {
    name: "openxe-shop-sync-stock",
    description:
      "SCHREIBT IM SHOP: Lagerbestand genau dieses Artikels an den verknuepften Shop senden " +
      "(POST /shopimport/syncstorage/{base64}). Bei Matrixartikeln jede Variante mit ihrer eigenen Nummer einzeln " +
      "synchronisieren (der Elternartikel sendet nur seinen eigenen Bestand). success=false, wenn der Shop " +
      "nichts aktualisiert hat (z.B. SKU im Shop unbekannt). " +
      SHOP_LINK_NOTE,
    inputSchema: zodToJsonSchema(ArticleNumberJsonSchema) as Record<string, unknown>,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  {
    name: "openxe-shop-import-order",
    description:
      "SCHREIBT IN OPENXE UND IM SHOP: Eine einzelne Shop-Bestellung nach OpenXE holen " +
      "(POST /shopimport/ordertoxentral/{base64}). Legt Shopauftrag und — sofern im Shop nicht 'Auftraege spaeter " +
      "importieren' gesetzt ist — den Auftrag an; ausserhalb des Demomodus wird der Bestellstatus im Shop " +
      "zurueckgemeldet. Bereits importierte Bestellungen werden abgelehnt. Normalerweise erledigt das der Cronjob — " +
      "nur fuer gezielte Nachimporte nutzen. " +
      SHOP_LINK_NOTE,
    inputSchema: zodToJsonSchema(OrderNumberJsonSchema) as Record<string, unknown>,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
];

// --- Helpers ---

function b64Encode(value: string): string {
  return Buffer.from(value, "utf-8").toString("base64");
}

/** Accept `nummer` as alias for `articlenumber` (LLMs use OpenXE field names). */
function withArticleAlias(args: Record<string, unknown>): Record<string, unknown> {
  if (args.articlenumber === undefined && args.nummer !== undefined) {
    return { ...args, articlenumber: args.nummer };
  }
  return args;
}

function textResult(payload: unknown, isError = false): ToolResult {
  const result: ToolResult = {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
  };
  if (isError) result.isError = true;
  return result;
}

/** Map known /shopimport error messages to an actionable hint. */
export function shopErrorHint(message: string, code?: number): string | undefined {
  if (code === 7421) {
    return "Dem API-Account fehlt das Recht communicate_with_shop (OpenXE: Administration > API-Account > Rechte).";
  }
  if (code === 7431) {
    return "Route /shopimport/* existiert auf dieser OpenXE-Instanz nicht.";
  }
  if (/^Shop not found/i.test(message)) {
    return "Kein Onlineshop ist mit dem API-Account des MCP verknuepft. Die /shopimport-API waehlt den Shop ueber " +
      "shopexport.api_account_id (ein Shop pro API-Account); dem Ziel-Shop muss dieser API-Account zugeordnet werden.";
  }
  if (/^Shop not connected/i.test(message)) {
    return "Der verknuepfte Shop ist in OpenXE inaktiv (Onlineshop-Einstellungen: aktiv).";
  }
  if (/^Articlenumber .* not found/i.test(message)) {
    return "Artikelnummer nicht gefunden (geprueft werden Artikelnummer und aktive Shop-Fremdnummern; geloeschte Artikel zaehlen nicht).";
  }
  if (/^Articlenumber is empty|^Ordernumber is empty/i.test(message)) {
    return "Nummer leer oder nicht base64-dekodierbar.";
  }
  if (/^Auth Error/i.test(message)) {
    return "Verbindung OpenXE -> Shop fehlgeschlagen (Shop-API-Zugangsdaten/Erreichbarkeit in den Onlineshop-Einstellungen pruefen).";
  }
  return undefined;
}

function apiErrorResult(tool: string, err: OpenXEApiError): ToolResult {
  const hint = shopErrorHint(err.message, err.code);
  return textResult(
    {
      success: false,
      tool,
      error: err.message,
      code: err.code,
      http_code: err.httpCode,
      ...(hint ? { hinweis: hint } : {}),
    },
    true
  );
}

/**
 * Normalise a /shopimport response body. The controller answers failures
 * with HTTP 200 + `{success: false}`, so the body decides.
 */
function bodyResult(
  tool: string,
  body: unknown,
  failureHint: string,
  successNote?: string
): ToolResult {
  const obj = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  if (obj.success === true) {
    return textResult(successNote ? { ...obj, hinweis: successNote } : obj);
  }
  return textResult(
    {
      success: false,
      tool,
      ...(obj.error !== undefined ? { error: obj.error } : {}),
      ...(obj.message !== undefined ? { message: obj.message } : {}),
      hinweis: failureHint,
      ...(obj.success === undefined ? { raw: body } : {}),
    },
    true
  );
}

async function getJson(client: OpenXEClient, path: string): Promise<unknown> {
  const { data } = await client.getRaw(path);
  const text = data.toString("utf-8");
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text.slice(0, 500) };
  }
}

// --- Handler ---

export async function handleShopTool(
  toolName: string,
  args: Record<string, unknown>,
  client: OpenXEClient
): Promise<ToolResult> {
  try {
    switch (toolName) {
      case "openxe-shop-status": {
        const body = await getJson(client, "/shopimport/status");
        return bodyResult(toolName, body, "Unerwartete Antwort von /shopimport/status.");
      }

      case "openxe-shop-statistics": {
        const body = await getJson(client, "/shopimport/statistics");
        return bodyResult(toolName, body, "Unerwartete Antwort von /shopimport/statistics.");
      }

      case "openxe-shop-push-article": {
        const { articlenumber } = ArticleNumberInput.parse(withArticleAlias(args));
        const result = await client.post(`/shopimport/articletoshop/${b64Encode(articlenumber)}`, {});
        return bodyResult(
          toolName,
          result.data,
          `Export von ${articlenumber} fehlgeschlagen (Shop lieferte kein Ergebnis oder einen Fehler). Shop-Protokoll in OpenXE pruefen.`,
          `Export fuer ${articlenumber} ausgefuehrt. Das Shop-Einzelergebnis gibt die API nicht zurueck — ` +
            "per list-article-onlineshops bzw. im Shop verifizieren."
        );
      }

      case "openxe-shop-sync-stock": {
        const { articlenumber } = ArticleNumberInput.parse(withArticleAlias(args));
        const result = await client.post(`/shopimport/syncstorage/${b64Encode(articlenumber)}`, {});
        return bodyResult(
          toolName,
          result.data,
          `Shop hat keinen Bestand fuer ${articlenumber} aktualisiert (SKU im Shop unbekannt, Artikel 'auf Anfrage' ` +
            "oder Shop-Fehler). Bei Matrixartikeln die Variantennummern einzeln synchronisieren."
        );
      }

      case "openxe-shop-import-order": {
        const { ordernumber } = OrderNumberInput.parse(args);
        const result = await client.post(`/shopimport/ordertoxentral/${b64Encode(ordernumber)}`, {});
        return bodyResult(toolName, result.data, `Import der Bestellung ${ordernumber} abgelehnt oder fehlgeschlagen.`);
      }

      default:
        return {
          content: [{ type: "text", text: `Unknown tool: ${toolName}` }],
          isError: true,
        };
    }
  } catch (err) {
    if (err instanceof OpenXEApiError) {
      return apiErrorResult(toolName, err);
    }
    throw err;
  }
}
