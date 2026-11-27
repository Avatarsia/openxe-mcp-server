import { z } from "zod";
import { VALID_SCOPES, type ScopeName, normalizeActionName } from "./scopes.js";

function parseCsvList(v: unknown): string[] | undefined {
  if (v === undefined || v === null) return undefined;
  if (Array.isArray(v)) {
    const items = v.map((s) => String(s).trim()).filter(Boolean);
    return items.length > 0 ? items : undefined;
  }
  if (typeof v === "string") {
    const items = v.split(",").map((s) => s.trim()).filter(Boolean);
    return items.length > 0 ? items : undefined;
  }
  return undefined;
}

const ScopeEnum = z.enum(VALID_SCOPES);

const EnvSchema = z.object({
  OPENXE_URL: z.string().url("OPENXE_URL must be a valid URL").transform((url) => url.replace(/\/+$/, "")),
  OPENXE_API_PATH: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z.string().transform((p) => "/" + p.replace(/^\/+|\/+$/g, "")).optional()
  ),
  OPENXE_USERNAME: z.string().min(1, "OPENXE_USERNAME is required"),
  OPENXE_PASSWORD: z.string().min(1, "OPENXE_PASSWORD is required"),
  OPENXE_TIMEOUT: z.coerce.number().positive().default(30000),
  OPENXE_MODE: z.enum(["router", "full", "readonly"]).default("router"),
  OPENXE_SCOPES: z.preprocess(
    (v) => parseCsvList(v)?.map((s) => s.toLowerCase()),
    z.array(ScopeEnum).optional()
  ),
  OPENXE_ALLOWED_ACTIONS: z.preprocess(
    (v) => parseCsvList(v)?.map(normalizeActionName),
    z.array(z.string().min(1)).optional()
  ),
  OPENXE_DUMMY_ARTICLES: z.preprocess(
    (v) => parseCsvList(v),
    z.array(z.string().min(1)).optional()
  ),
});

export type OpenXEMode = "router" | "full" | "readonly";

export interface OpenXEConfig {
  /** Server-URL ohne API-Pfad, z.B. "http://10.20.0.40" */
  baseUrl: string;
  /**
   * Expliziter API-Pfad (z.B. "/api/index.php"). Leerstring erlaubt
   * (Pfad bereits in baseUrl enthalten — Test-Setups).
   * null = Auto-Detection durch den Client.
   */
  apiPath: string | null;
  username: string;
  password: string;
  timeout: number;
  mode: OpenXEMode;
  /** Optional scope restrictions (e.g. ["articles"]). Empty = unrestricted. */
  scopes: ScopeName[];
  /** Optional explicit action allowlist. Empty = unrestricted (or governed by scopes). */
  allowedActions: string[];
  /** Dummy article numbers to expand in reports (default: ["100000"]). */
  dummyArticles: string[];
}

export type ConfigParseResult =
  | { ok: true; config: OpenXEConfig }
  | { ok: false; errors: string[] };

function mapEnv(env: z.infer<typeof EnvSchema>): OpenXEConfig {
  return {
    baseUrl: env.OPENXE_URL,
    apiPath: env.OPENXE_API_PATH ?? null,
    username: env.OPENXE_USERNAME,
    password: env.OPENXE_PASSWORD,
    timeout: env.OPENXE_TIMEOUT,
    mode: env.OPENXE_MODE,
    scopes: env.OPENXE_SCOPES ?? [],
    allowedActions: env.OPENXE_ALLOWED_ACTIONS ?? [],
    dummyArticles: env.OPENXE_DUMMY_ARTICLES ?? ["100000"],
  };
}

/** Warn when a URL uses plain HTTP with a non-localhost host. */
function warnPlainHttp(url: string, allowHttp: unknown): void {
  if (allowHttp) return;
  const parsed = new URL(url);
  if (
    parsed.protocol === "http:" &&
    !["localhost", "127.0.0.1", "::1"].includes(parsed.hostname)
  ) {
    console.error(
      "[WARN] OPENXE_URL uses HTTP — credentials and ERP data are transmitted unencrypted. " +
        "Use HTTPS for production or set OPENXE_ALLOW_HTTP=1 to suppress this warning."
    );
  }
}

/**
 * Validate and normalise a raw env-like source into an {@link OpenXEConfig}.
 * Never throws — returns a discriminated result. Used both for startup
 * (process.env) and for the `openxe-setup configure` test-then-write flow
 * (a candidate config assembled from tool params).
 */
export function parseConfig(
  source: Record<string, unknown>,
  opts?: { warn?: boolean }
): ConfigParseResult {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    const errors = parsed.error.issues.map(
      (i) => `${i.path.join(".") || "(root)"}: ${i.message}`
    );
    return { ok: false, errors };
  }
  if (opts?.warn !== false) warnPlainHttp(parsed.data.OPENXE_URL, source.OPENXE_ALLOW_HTTP);
  return { ok: true, config: mapEnv(parsed.data) };
}

/** Load + validate config from process.env. Throws on invalid config. */
export function loadConfig(): OpenXEConfig {
  const result = parseConfig(process.env);
  if (!result.ok) {
    throw new Error(
      "Invalid OpenXE configuration:\n" + result.errors.map((e) => "  - " + e).join("\n")
    );
  }
  return result.config;
}

/**
 * Load config from process.env without throwing. When required values are
 * missing/invalid the server boots into setup mode (only `openxe-setup`
 * exposed) so a local LLM can guide the user and write `.env`.
 */
export function loadConfigSafe(): ConfigParseResult {
  return parseConfig(process.env);
}
