/**
 * Scope and action-level access control for the OpenXE MCP Server.
 *
 * Complements OpenXE's server-side API account permissions with a clean,
 * minimal MCP surface: LLMs only see allowed tools, actions, and resources,
 * and out-of-scope calls are hard-rejected before reaching OpenXE.
 */

export const VALID_SCOPES = [
  "articles",
  "crm",
  "sales",
  "procurement",
  "reports",
  "time",
  "shop",
  "system",
  "readonly",
] as const;

export type ScopeName = (typeof VALID_SCOPES)[number];

export interface ScopeDefinition {
  description: string;
  /** Router action names allowed in this scope (without `openxe-` prefix). */
  actions: readonly string[];
  /** Resource URI host prefixes allowed (e.g. "artikel" matches openxe://artikel and openxe://artikel/42). */
  resourcePrefixes: readonly string[];
  /**
   * If upload-file is included, restrict objekt_typ to these values unless
   * another active scope grants broader upload rights. `null` = unrestricted.
   */
  uploadObjektTypes?: readonly string[] | null;
}

export const READONLY_ACTIONS: readonly string[] = [
  "list-addresses",
  "get-address",
  "list-articles",
  "get-article",
  "list-categories",
  "list-properties",
  "list-property-values",
  "list-article-shop-categories",
  "list-article-onlineshops",
  "list-shipping",
  "list-files",
  "list-orders",
  "get-order",
  "list-invoices",
  "get-invoice",
  "list-quotes",
  "get-quote",
  "list-delivery-notes",
  "get-delivery-note",
  "list-credit-memos",
  "get-credit-memo",
  "list-purchase-orders",
  "get-purchase-order",
  "list-subscriptions",
  "get-subscription",
  "list-shops",
  "shop-status",
  "shop-statistics",
  "list-time-entries",
  "clock-status",
  "clock-summary",
  "report-revenue",
  "report-open-items",
  "report-stock",
  "report-procurement",
  "report-period-comparison",
  "report-dummy-articles",
  "dashboard",
  "server-time",
  "get-document-pdf",
  "batch-pdf",
  "bq-offene-rechnungen",
  "bq-ueberfaellige-rechnungen",
  "bq-unbezahlte-rechnungen",
  "bq-offene-auftraege",
  "bq-nicht-versendet",
  "bq-offene-angebote",
  "bq-neue-kunden",
  "bq-kunden-ohne-email",
  "bq-lager-unter-mindestbestand",
  "bq-top-kunden",
  "bq-offene-bestellungen",
  "bq-ueberfaellige-lieferungen",
];

export const SCOPE_DEFINITIONS: Record<ScopeName, ScopeDefinition> = {
  articles: {
    description:
      "Reine Artikel- & WordPress-Stammdatenpflege (Artikel, Preise, Kategorien, Eigenschaften, Artikel-Dateien/Bilder — kein Loeschen, kein Shop-Push)",
    actions: [
      "list-articles",
      "get-article",
      "create-article",
      "edit-article",
      "edit-article-price",
      "edit-sales-price-validity",
      "list-categories",
      "create-category",
      "edit-category",
      "list-properties",
      "create-property",
      "edit-property",
      "list-property-values",
      "set-property-value",
      "list-article-shop-categories",
      "set-article-shop-categories",
      "remove-article-shop-category",
      "list-article-onlineshops",
      "set-article-onlineshop",
      "list-shops",
      "shop-remove-article",
      "shop-add-article",
      "list-files",
      "upload-file",
    ],
    resourcePrefixes: [
      "artikel",
      "artikelkategorien",
      "artikelbaum_artikel",
      "artikel_onlineshops",
      "eigenschaften",
      "eigenschaftenwerte",
      "dateien",
    ],
    uploadObjektTypes: ["artikel"],
  },
  crm: {
    description: "Kunden-, Lieferanten- & CRM-Pflege",
    actions: [
      "list-addresses",
      "get-address",
      "create-address",
      "edit-address",
      "create-delivery-address",
      "edit-delivery-address",
      "delete-delivery-address",
      "create-crm-document",
      "create-resubmission",
      "list-files",
      "upload-file",
    ],
    resourcePrefixes: ["adressen", "lieferadressen", "crmdokumente", "wiedervorlagen", "dateien"],
    uploadObjektTypes: ["adresse", "projekt"],
  },
  sales: {
    description: "Vertrieb & Belege (Angebote, Auftraege, Rechnungen, Lieferscheine, Gutschriften)",
    actions: [
      "list-addresses",
      "get-address",
      "list-articles",
      "get-article",
      "list-shipping",
      "list-orders",
      "get-order",
      "create-order",
      "edit-order",
      "release-order",
      "convert-to-invoice",
      "list-quotes",
      "get-quote",
      "create-quote",
      "edit-quote",
      "convert-quote-to-order",
      "list-invoices",
      "get-invoice",
      "create-invoice",
      "edit-invoice",
      "release-invoice",
      "mark-invoice-paid",
      "delete-draft-invoice",
      "list-delivery-notes",
      "get-delivery-note",
      "edit-delivery-note",
      "list-credit-memos",
      "get-credit-memo",
      "create-credit-note",
      "edit-credit-memo",
      "get-document-pdf",
      "batch-pdf",
      "create-tracking",
      "list-files",
      "upload-file",
    ],
    resourcePrefixes: ["adressen", "lieferadressen", "artikel", "belege", "trackingnummern", "versandarten", "dateien"],
    uploadObjektTypes: ["auftrag", "rechnung", "lieferschein", "angebot", "gutschrift", "adresse", "projekt"],
  },
  procurement: {
    description: "Einkauf & Beschaffung (Bestellungen, Lieferanten, Einkaufspreise)",
    actions: [
      "list-addresses",
      "get-address",
      "list-articles",
      "get-article",
      "list-purchase-orders",
      "get-purchase-order",
      "create-purchase-order",
      "edit-purchase-order",
      "release-purchase-order",
      "report-procurement",
      "report-stock",
      "list-files",
      "upload-file",
    ],
    resourcePrefixes: ["adressen", "artikel", "lagercharge", "lagermhd", "dateien"],
    uploadObjektTypes: ["bestellung", "artikel", "adresse"],
  },
  reports: {
    description: "Berichte, KPIs & Business Queries (lesend)",
    actions: [
      "report-revenue",
      "report-open-items",
      "report-stock",
      "report-procurement",
      "report-period-comparison",
      "report-dummy-articles",
      "dashboard",
      "list-invoices",
      "list-orders",
      "list-quotes",
      "list-articles",
      "list-addresses",
      "bq-offene-rechnungen",
      "bq-ueberfaellige-rechnungen",
      "bq-unbezahlte-rechnungen",
      "bq-offene-auftraege",
      "bq-nicht-versendet",
      "bq-offene-angebote",
      "bq-neue-kunden",
      "bq-kunden-ohne-email",
      "bq-lager-unter-mindestbestand",
      "bq-top-kunden",
      "bq-offene-bestellungen",
      "bq-ueberfaellige-lieferungen",
    ],
    resourcePrefixes: ["artikel", "adressen", "belege", "lagercharge", "lagermhd"],
  },
  time: {
    description: "Zeiterfassung & Stechuhr",
    actions: [
      "clock-status",
      "clock-action",
      "clock-summary",
      "list-time-entries",
      "create-time-entry",
      "edit-time-entry",
      "delete-time-entry",
    ],
    resourcePrefixes: [],
  },
  shop: {
    description: "Shop-Zuordnung, Abonnements, Tracking & Sonstiges",
    actions: [
      "list-shops",
      "shop-remove-article",
      "shop-add-article",
      "list-subscriptions",
      "get-subscription",
      "create-subscription",
      "edit-subscription",
      "delete-subscription",
      "create-tracking",
      "create-crm-document",
      "create-resubmission",
      "list-files",
      "upload-file",
    ],
    resourcePrefixes: ["aboartikel", "trackingnummern", "crmdokumente", "wiedervorlagen", "dateien"],
    uploadObjektTypes: null,
  },
  system: {
    description: "System-Hilfsfunktionen",
    actions: ["server-time"],
    resourcePrefixes: [],
  },
  readonly: {
    description: "Nur-Lese-Zugriff auf alle Bereiche",
    actions: READONLY_ACTIONS,
    resourcePrefixes: [
      "adressen",
      "lieferadressen",
      "artikel",
      "artikelkategorien",
      "eigenschaften",
      "eigenschaftenwerte",
      "belege",
      "gruppen",
      "steuersaetze",
      "zahlungsweisen",
      "versandarten",
      "laender",
      "lagercharge",
      "lagermhd",
      "trackingnummern",
      "aboartikel",
      "crmdokumente",
      "wiedervorlagen",
      "dateien",
    ],
  },
};

/** Normalize a tool or action name to its canonical router action name. */
export function normalizeActionName(name: string): string {
  const trimmed = name.trim().toLowerCase();
  if (trimmed === "openxe-list-shipping-methods") return "list-shipping";
  if (trimmed === "openxe-convert-order-to-invoice") return "convert-to-invoice";
  if (trimmed.startsWith("openxe-")) return trimmed.slice("openxe-".length);
  return trimmed;
}

/** Map a canonical action name to its full-mode tool name(s). */
export function actionToToolName(action: string): string {
  if (action === "list-shipping") return "openxe-list-shipping-methods";
  if (action === "convert-to-invoice") return "openxe-convert-order-to-invoice";
  if (action.startsWith("bq-")) return "openxe-business-query";
  return `openxe-${action}`;
}

export interface AccessPolicy {
  /** True when OPENXE_SCOPES or OPENXE_ALLOWED_ACTIONS restricts this instance. */
  isRestricted: boolean;
  /** Whether openxe-setup may be listed/invoked (disabled whenever restricted). */
  allowSetupTool: boolean;
  /** Active scope names (empty when unrestricted). */
  scopes: readonly ScopeName[];
  /** Explicit allowed action names (empty when unrestricted or using scopes only). */
  explicitActions: readonly string[];
  /** Effective allowed action set, or null if unrestricted. */
  allowedActions: ReadonlySet<string> | null;
  /** Effective allowed full-mode tool names, or null if unrestricted. */
  allowedToolNames: ReadonlySet<string> | null;
  /** Allowed resource URI prefixes, or null if unrestricted. */
  allowedResourcePrefixes: ReadonlySet<string> | null;
  /** Restricted upload-file objekt_typ values, or null if unrestricted. */
  allowedUploadObjektTypes: ReadonlySet<string> | null;
  isActionAllowed(action: string): boolean;
  isToolAllowed(toolName: string): boolean;
  isResourceAllowed(uri: string): boolean;
  describe(): string;
}

/**
 * Build an AccessPolicy from config.
 *
 * Rules:
 * - Neither `scopes` nor `allowedActions` set → unrestricted (all actions, setup allowed).
 * - `scopes` set → union of actions & resource prefixes across all specified scopes.
 * - `allowedActions` set → explicit allowlist; if combined with `scopes`, the two sets
 *   are **intersected** so an explicit allowlist can narrow a scope further (or if `scopes`
 *   is empty, `allowedActions` alone defines the exact allowed set).
 * - Whenever restricted, `allowSetupTool` is `false` (a restricted MCP cannot inspect
 *   or modify its own server configuration).
 * - When `mode === "readonly"`, write actions are additionally intersected out even if
 *   a scope includes them.
 */
export function buildAccessPolicy(opts: {
  mode: "router" | "full" | "readonly";
  scopes?: readonly ScopeName[];
  allowedActions?: readonly string[];
}): AccessPolicy {
  const scopes = opts.scopes ?? [];
  const explicitActions = (opts.allowedActions ?? []).map(normalizeActionName).filter(Boolean);
  const isRestricted = scopes.length > 0 || explicitActions.length > 0;

  if (!isRestricted) {
    return {
      isRestricted: false,
      allowSetupTool: true,
      scopes: [],
      explicitActions: [],
      allowedActions: null,
      allowedToolNames: null,
      allowedResourcePrefixes: null,
      allowedUploadObjektTypes: null,
      isActionAllowed: () => true,
      isToolAllowed: () => true,
      isResourceAllowed: () => true,
      describe: () => "unrestricted",
    };
  }

  let actionSet: Set<string>;
  let resourcePrefixes: Set<string>;
  let uploadObjektTypes: Set<string> | null = null;

  if (scopes.length > 0) {
    actionSet = new Set<string>();
    resourcePrefixes = new Set<string>();
    let anyUnrestrictedUpload = false;
    const collectedUploadTypes = new Set<string>();

    for (const scope of scopes) {
      const def = SCOPE_DEFINITIONS[scope];
      for (const a of def.actions) actionSet.add(a);
      for (const p of def.resourcePrefixes) resourcePrefixes.add(p);
      if (def.uploadObjektTypes === null) {
        anyUnrestrictedUpload = true;
      } else if (def.uploadObjektTypes) {
        for (const t of def.uploadObjektTypes) collectedUploadTypes.add(t);
      }
    }

    if (!anyUnrestrictedUpload && collectedUploadTypes.size > 0) {
      uploadObjektTypes = collectedUploadTypes;
    }

    // Intersect if explicit allowedActions were also provided
    if (explicitActions.length > 0) {
      const explicitSet = new Set(explicitActions);
      actionSet = new Set([...actionSet].filter((a) => explicitSet.has(a)));
    }
  } else {
    actionSet = new Set(explicitActions);
    resourcePrefixes = new Set<string>();
    // Derive minimal resource prefixes from explicit actions
    for (const a of actionSet) {
      if (a.includes("article")) resourcePrefixes.add("artikel");
      if (a.includes("categor")) resourcePrefixes.add("artikelkategorien");
      if (a.includes("propert")) {
        resourcePrefixes.add("eigenschaften");
        resourcePrefixes.add("eigenschaftenwerte");
      }
      if (a.includes("address")) {
        resourcePrefixes.add("adressen");
        resourcePrefixes.add("lieferadressen");
      }
      if (a.includes("file")) resourcePrefixes.add("dateien");
      if (a.includes("order") || a.includes("invoice") || a.includes("quote") || a.includes("delivery-note") || a.includes("credit")) {
        resourcePrefixes.add("belege");
      }
    }
    // If only article-related actions + upload-file are in explicitActions, restrict upload to artikel
    const onlyArticleWrites = [...actionSet].every(
      (a) =>
        a.includes("article") ||
        a.includes("categor") ||
        a.includes("propert") ||
        a === "list-files" ||
        a === "upload-file"
    );
    if (onlyArticleWrites && actionSet.has("upload-file")) {
      uploadObjektTypes = new Set(["artikel"]);
    }
  }

  // Readonly mode always strips non-readonly actions
  if (opts.mode === "readonly") {
    const ro = new Set(READONLY_ACTIONS);
    actionSet = new Set([...actionSet].filter((a) => ro.has(a)));
  }

  const toolNameSet = new Set<string>();
  for (const a of actionSet) {
    toolNameSet.add(actionToToolName(a));
  }
  // Router meta-tools are always allowed in router mode (router itself enforces per-action)
  if (opts.mode === "router") {
    toolNameSet.add("openxe-discover");
    toolNameSet.add("openxe");
  }

  return {
    isRestricted: true,
    allowSetupTool: false,
    scopes,
    explicitActions,
    allowedActions: actionSet,
    allowedToolNames: toolNameSet,
    allowedResourcePrefixes: resourcePrefixes,
    allowedUploadObjektTypes: uploadObjektTypes,
    isActionAllowed(action: string): boolean {
      return actionSet.has(normalizeActionName(action));
    },
    isToolAllowed(toolName: string): boolean {
      if (toolName === "openxe-setup") return false;
      return toolNameSet.has(toolName);
    },
    isResourceAllowed(uri: string): boolean {
      try {
        const parsed = new URL(uri);
        const host = parsed.hostname.toLowerCase();
        return resourcePrefixes.has(host);
      } catch {
        return false;
      }
    },
    describe(): string {
      const parts: string[] = [];
      if (scopes.length > 0) parts.push(`scopes=[${scopes.join(",")}]`);
      if (explicitActions.length > 0) parts.push(`allowed_actions=[${explicitActions.join(",")}]`);
      return parts.join(" ");
    },
  };
}
