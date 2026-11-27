import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { existsSync } from "node:fs";
import {
  OpenXEClient,
  OpenXEApiError,
  UnparseableBodyError,
} from "../client/openxe-client.js";
import { detectApiPath, ApiPathDetectionError } from "../client/api-path-detector.js";
import { parseConfig, type OpenXEConfig } from "../config.js";
import { upsertEnvFile } from "../utils/env-file.js";

interface ToolResult {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown>;
}

/** Runtime context the server passes into the setup tool. */
export interface SetupContext {
  /** Current effective config, or null when the server booted in setup mode. */
  config: OpenXEConfig | null;
  setupMode: boolean;
  setupErrors?: string[];
  /** Absolute path of the `.env` file that startup loads. */
  envPath: string;
  /** Process env (for OPENXE_ALLOW_SETUP_WRITE / OPENXE_ALLOW_HTTP). */
  env: NodeJS.ProcessEnv;
  /** Injectable fetch — tests pass a mock; production uses global fetch. */
  fetchFn?: typeof globalThis.fetch;
}

const SetupInput = z.object({
  action: z.enum(["status", "test", "configure", "guide"]).describe(
    "status = aktuelle Config anzeigen | test = Verbindung pruefen | configure = .env schreiben | guide = Anleitung"
  ),
  params: z.record(z.unknown()).optional().default({}),
});

export const SETUP_TOOL_DEFINITION: ToolDefinition = {
  name: "openxe-setup",
  description:
    "Richtet die OpenXE-Verbindung ein und prueft sie. Actions:\n" +
    "  status     Aktuelle Config (Passwort maskiert), Setup-Modus, ob Schreiben erlaubt ist.\n" +
    "  test       Verbindung pruefen. params optional {url,username,password,apiPath,timeout} — ohne params wird die laufende Config getestet.\n" +
    "  configure  Schreibt Werte nach .env. params {url?,username?,password?,mode?,apiPath?,timeout?,allowHttp?,force?}. Testet erst, schreibt nur bei Erfolg (force:true ueberspringt den Test). Braucht OPENXE_ALLOW_SETUP_WRITE=1.\n" +
    "  guide      Schritt-fuer-Schritt-Anleitung zum Einrichten.\n" +
    "Nach erfolgreichem configure muss der MCP-Server in LM Studio neu gestartet werden (Force restart / Refresh tools).",
  inputSchema: zodToJsonSchema(SetupInput) as Record<string, unknown>,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
};

function text(s: string, isError = false): ToolResult {
  return { content: [{ type: "text", text: s }], isError };
}

/** Build an env-like source by merging tool params over the running config. */
function effectiveSource(
  ctx: SetupContext,
  params: Record<string, unknown>
): Record<string, unknown> {
  const c = ctx.config;
  const src: Record<string, unknown> = {
    OPENXE_URL: params.url ?? c?.baseUrl,
    OPENXE_USERNAME: params.username ?? c?.username,
    OPENXE_PASSWORD: params.password ?? c?.password,
    OPENXE_MODE: params.mode ?? c?.mode ?? "router",
    OPENXE_TIMEOUT: params.timeout ?? c?.timeout ?? 30000,
  };
  // apiPath: explicit param wins; otherwise reuse running value (null = auto).
  if (params.apiPath !== undefined) src.OPENXE_API_PATH = params.apiPath;
  else if (c?.apiPath != null) src.OPENXE_API_PATH = c.apiPath;
  // allowHttp passes through so parseConfig can suppress the HTTP warning.
  src.OPENXE_ALLOW_HTTP = params.allowHttp ?? ctx.env.OPENXE_ALLOW_HTTP;
  return src;
}

interface TestOutcome {
  ok: boolean;
  text: string;
}

/**
 * Validate a candidate config and probe the live OpenXE server: API-path
 * detection (unless an explicit path is given) followed by an authenticated
 * read. Never throws; classifies failures into actionable messages. The
 * password is never echoed back.
 */
async function runTest(
  ctx: SetupContext,
  source: Record<string, unknown>
): Promise<TestOutcome> {
  const parsed = parseConfig(source, { warn: false });
  if (!parsed.ok) {
    return { ok: false, text: "Ungueltige Werte:\n  - " + parsed.errors.join("\n  - ") };
  }
  const config = parsed.config;
  const fetchFn = ctx.fetchFn ?? globalThis.fetch.bind(globalThis);

  // 1) Resolve API path.
  let usedPath = config.apiPath;
  if (usedPath === null) {
    try {
      usedPath = await detectApiPath(config.baseUrl, fetchFn, config.timeout);
    } catch (err) {
      if (err instanceof ApiPathDetectionError) {
        return { ok: false, text: `API-Pfad-Erkennung fehlgeschlagen:\n${err.message}` };
      }
      return { ok: false, text: `Fehler bei der Pfad-Erkennung: ${String(err)}` };
    }
  }

  // 2) Authenticated probe with the candidate credentials.
  const client = new OpenXEClient({ ...config, apiPath: usedPath }, fetchFn);
  try {
    await client.get("/v1/adressen", { limit: 1 });
    return {
      ok: true,
      text:
        `Verbindung OK.\n` +
        `  URL:      ${config.baseUrl}\n` +
        `  API-Pfad: ${usedPath} ${config.apiPath === null ? "(auto-erkannt)" : "(explizit)"}\n` +
        `  Auth:     Digest erfolgreich (User ${config.username})\n` +
        `  Mode:     ${config.mode}`,
    };
  } catch (err) {
    if (err instanceof OpenXEApiError && err.httpCode === 401) {
      return {
        ok: false,
        text: `Authentifizierung fehlgeschlagen (HTTP 401) — Username/Passwort pruefen. URL/Pfad (${config.baseUrl}${usedPath}) erreichbar.`,
      };
    }
    if (err instanceof UnparseableBodyError && err.bodyKind === "html") {
      return {
        ok: false,
        text: `Webserver lieferte eine HTML-Fehlerseite statt API-Antwort (Pfad ${usedPath}). Wahrscheinlich falscher OPENXE_API_PATH oder Apache blockt — anderen Pfad versuchen oder apiPath explizit setzen.`,
      };
    }
    if (err instanceof OpenXEApiError) {
      return { ok: false, text: `OpenXE-Fehler (HTTP ${err.httpCode}, code ${err.code}): ${err.message}` };
    }
    return { ok: false, text: `Verbindungsfehler: ${err instanceof Error ? err.message : String(err)}` };
  }
}

function statusReport(ctx: SetupContext): ToolResult {
  const c = ctx.config;
  const report = {
    setupMode: ctx.setupMode,
    configErrors: ctx.setupErrors ?? [],
    url: c?.baseUrl ?? null,
    apiPath: c ? (c.apiPath ?? "auto-detect") : null,
    username: c?.username ?? null,
    password: c?.password ? "set" : "not set",
    mode: c?.mode ?? null,
    timeout: c?.timeout ?? null,
    allowHttp: !!ctx.env.OPENXE_ALLOW_HTTP,
    writeEnabled: !!ctx.env.OPENXE_ALLOW_SETUP_WRITE,
    envFile: { path: ctx.envPath, exists: existsSync(ctx.envPath) },
  };
  return text(JSON.stringify(report, null, 2));
}

async function configure(
  ctx: SetupContext,
  params: Record<string, unknown>
): Promise<ToolResult> {
  if (!ctx.env.OPENXE_ALLOW_SETUP_WRITE) {
    return text(
      "Schreiben deaktiviert. Zum Aktivieren OPENXE_ALLOW_SETUP_WRITE=1 in der Umgebung/`.env` setzen und den MCP-Server neu starten. " +
        "test/status/guide funktionieren ohne dieses Flag.",
      true
    );
  }

  const source = effectiveSource(ctx, params);
  const parsed = parseConfig(source, { warn: false });
  if (!parsed.ok) {
    return text("Ungueltige Konfiguration, .env NICHT geschrieben:\n  - " + parsed.errors.join("\n  - "), true);
  }

  const force = params.force === true;
  if (!force) {
    const result = await runTest(ctx, source);
    if (!result.ok) {
      return text(
        "Test fehlgeschlagen, .env NICHT geschrieben:\n" + result.text + "\n\nMit params.force:true erzwingen.",
        true
      );
    }
  }

  // Only persist the keys the caller actually supplied; leave the rest of the
  // .env untouched. URL is taken normalised from the parsed config.
  const updates: Record<string, string> = {};
  if (params.url !== undefined) updates.OPENXE_URL = parsed.config.baseUrl;
  if (params.username !== undefined) updates.OPENXE_USERNAME = String(params.username);
  if (params.password !== undefined) updates.OPENXE_PASSWORD = String(params.password);
  if (params.mode !== undefined) updates.OPENXE_MODE = String(params.mode);
  if (params.apiPath !== undefined) updates.OPENXE_API_PATH = String(params.apiPath);
  if (params.timeout !== undefined) updates.OPENXE_TIMEOUT = String(params.timeout);
  if (params.allowHttp !== undefined) updates.OPENXE_ALLOW_HTTP = params.allowHttp ? "1" : "0";

  if (Object.keys(updates).length === 0) {
    return text("Keine Felder zum Schreiben angegeben. Gib mindestens eines an: url, username, password, mode, apiPath, timeout, allowHttp.", true);
  }

  const result = upsertEnvFile(ctx.envPath, updates);

  const echo: Record<string, string> = { ...updates };
  if (echo.OPENXE_PASSWORD) echo.OPENXE_PASSWORD = "***";

  const tested = force ? " (Test uebersprungen via force)" : " (Verbindungstest bestanden)";
  return text(
    `OK${tested}. .env ${result.created ? "angelegt" : "aktualisiert"}: ${ctx.envPath}\n` +
      `  geaendert: ${result.updatedKeys.join(", ") || "—"}\n` +
      `  neu:       ${result.addedKeys.join(", ") || "—"}\n` +
      `  Werte:     ${JSON.stringify(echo)}\n\n` +
      `WICHTIG: Aenderungen werden erst beim Neustart geladen. In LM Studio den OpenXE-MCP-Server 'Force restart' bzw. 'Refresh tools' klicken.`
  );
}

function guide(ctx: SetupContext): ToolResult {
  const lines = [
    "OpenXE MCP — Einrichtung (Schritt fuer Schritt):",
    "",
    "1. OpenXE-API-Zugang: In OpenXE einen Benutzer mit API-Recht anlegen (HTTP Digest Auth — kein API-Key/Bearer).",
    "2. Werte bereithalten: Server-URL (z.B. http://10.20.0.40), Username, Passwort.",
    "3. Schreiben freischalten: OPENXE_ALLOW_SETUP_WRITE=1 setzen, dann Server neu starten.",
    "4. Verbindung testen:",
    '   openxe-setup action=test params={url:"http://10.20.0.40", username:"api-user", password:"…"}',
    "   Der API-Pfad wird automatisch erkannt (/api/index.php, /www/api/index.php, /api). Bei Sonderlayout apiPath explizit setzen.",
    "5. Schreiben:",
    '   openxe-setup action=configure params={url:"…", username:"…", password:"…", mode:"router"}',
    "   configure testet erst und schreibt nur bei Erfolg nach .env.",
    "6. Anwenden: In LM Studio den MCP-Server 'Force restart' / 'Refresh tools' klicken.",
    "",
    "Modi: router (Standard, 2 Tools — ideal fuer lokale LLMs) | full (alle Tools) | readonly (nur Lesen).",
    `Aktueller Zustand: ${ctx.setupMode ? "SETUP-MODUS (Config unvollstaendig)" : "konfiguriert"}. Mit action=status Details ansehen.`,
  ];
  return text(lines.join("\n"));
}

export async function handleSetupTool(
  args: Record<string, unknown>,
  ctx: SetupContext
): Promise<ToolResult> {
  let parsedArgs: z.infer<typeof SetupInput>;
  try {
    parsedArgs = SetupInput.parse(args);
  } catch (err) {
    return text(`Ungueltige Argumente: ${err instanceof Error ? err.message : String(err)}`, true);
  }

  const { action, params } = parsedArgs;

  switch (action) {
    case "status":
      return statusReport(ctx);
    case "guide":
      return guide(ctx);
    case "test": {
      const result = await runTest(ctx, effectiveSource(ctx, params));
      return text(result.text, !result.ok);
    }
    case "configure":
      return configure(ctx, params);
    default:
      return text(`Unbekannte Action: ${action}`, true);
  }
}
