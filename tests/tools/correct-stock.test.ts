import { describe, it, expect, vi } from "vitest";
import { OpenXEClient, OpenXEApiError } from "../../src/client/openxe-client.js";
import {
  ARTICLE_TOOL_DEFINITIONS,
  buildStockCorrectionPayload,
  handleArticleTool,
} from "../../src/tools/article-tools.js";
import { handleRouter, ACTION_MAP } from "../../src/tools/router.js";
import { buildAccessPolicy } from "../../src/scopes.js";
import { StockCorrectionInput } from "../../src/schemas/article.js";

const tool = "openxe-correct-stock";
const action = "correct-stock";

function okResponse(payload: Record<string, unknown>) {
  return {
    success: true,
    data: {
      artikel: { id: 31, nummer: String(payload.nummer ?? "X"), name: "Test" },
      lager_platz: { id: 7, kurzbezeichnung: "A1" },
      menge_vorher: 5,
      menge_nachher: payload.menge,
      differenz: Number(payload.menge) - 5,
      dry_run: payload.dry_run === 1,
      gebucht: payload.dry_run !== 1,
    },
  };
}

function clientStub() {
  return {
    legacyPost: vi.fn(async (_action: string, payload: Record<string, unknown>) => okResponse(payload)),
    get: vi.fn(),
    put: vi.fn(),
    post: vi.fn(),
  };
}

function parseText(result: { content: Array<{ text: string }> }) {
  return JSON.parse(result.content[0].text);
}

describe("correct-stock: Schema", () => {
  it("defaults dry_run to true and coerces numeric strings", () => {
    const parsed = StockCorrectionInput.parse({ nummer: "LK-1", menge: "12" });
    expect(parsed.dry_run).toBe(true);
    expect(parsed.menge).toBe(12);
  });

  it.each([
    ["2.5", 2.5],
    ["2,5", 2.5],
    [" 0 ", 0],
    [0, 0],
    [1.2345, 1.2345],
  ])("accepts menge %s", (input, expected) => {
    expect(StockCorrectionInput.parse({ nummer: "X", menge: input }).menge).toBe(expected);
  });

  it.each(["", "  ", null, true, "-1", -1, "abc", "1.23456", 1.23456, Number.NaN, Number.POSITIVE_INFINITY, "1e3"])(
    "rejects menge %s instead of silently using 0",
    (input) => {
      expect(StockCorrectionInput.safeParse({ nummer: "X", menge: input }).success).toBe(false);
    }
  );

  it.each([
    ["true", true],
    ["false", false],
    ["0", false],
    [1, true],
    [false, false],
  ])("coerces dry_run %s", (input, expected) => {
    expect(StockCorrectionInput.parse({ nummer: "X", menge: 1, dry_run: input }).dry_run).toBe(expected);
  });

  it("accepts numeric nummer, lager_platz and string id", () => {
    const parsed = StockCorrectionInput.parse({ id: "31", nummer: 100003, menge: 1, lager_platz: 7 });
    expect(parsed).toMatchObject({ id: 31, nummer: "100003", lager_platz: "7" });
  });

  it("requires id or nummer and menge for a single position", () => {
    expect(StockCorrectionInput.safeParse({ menge: 1 }).success).toBe(false);
    expect(StockCorrectionInput.safeParse({ nummer: "X" }).success).toBe(false);
  });

  it("rejects mixing positionen with single-position fields", () => {
    const res = StockCorrectionInput.safeParse({ nummer: "X", menge: 1, positionen: [{ nummer: "Y", menge: 2 }] });
    expect(res.success).toBe(false);
  });

  it("rejects batch positions without article reference", () => {
    expect(StockCorrectionInput.safeParse({ positionen: [{ menge: 2 }] }).success).toBe(false);
    expect(StockCorrectionInput.safeParse({ positionen: [] }).success).toBe(false);
  });
});

describe("correct-stock: Payload", () => {
  it("builds a FLAT legacy payload with dry_run as 0/1", () => {
    expect(buildStockCorrectionPayload({ nummer: "LK-1", menge: 2.5, lager_platz: "A1" }, "Inventur 27.11.2026", false)).toEqual({
      nummer: "LK-1",
      menge: 2.5,
      lager_platz: "A1",
      grund: "Inventur 27.11.2026",
      dry_run: 0,
    });
  });

  it("prefers position grund over default and omits unset fields", () => {
    expect(buildStockCorrectionPayload({ id: 31, menge: 0, grund: "Bruch" }, "Inventur", true)).toEqual({
      id: 31,
      menge: 0,
      grund: "Bruch",
      dry_run: 1,
    });
    expect(buildStockCorrectionPayload({ id: 31, menge: 0 }, undefined, true)).toEqual({ id: 31, menge: 0, dry_run: 1 });
  });
});

describe("correct-stock: Handler", () => {
  it("sends one ArtikelLagerKorrektur call with dry_run=1 by default", async () => {
    const client = clientStub();
    const result = await handleArticleTool(tool, { nummer: "LK-1", menge: "7", grund: "Inventur" }, client as unknown as OpenXEClient);
    expect(result.isError).toBe(false);
    expect(client.legacyPost).toHaveBeenCalledExactlyOnceWith("ArtikelLagerKorrektur", {
      nummer: "LK-1",
      menge: 7,
      grund: "Inventur",
      dry_run: 1,
    });
    const body = parseText(result);
    expect(body).toMatchObject({ dry_run: true, positionen: 1, ok: 1, fehler: 0 });
    expect(body.ergebnisse[0]).toMatchObject({ index: 0, ok: true, menge_vorher: 5, menge_nachher: 7, differenz: 2 });
    expect(body.hinweis).toContain("Vorschau");
  });

  it("books with dry_run=false", async () => {
    const client = clientStub();
    const result = await handleArticleTool(tool, { id: 31, menge: 0, dry_run: false }, client as unknown as OpenXEClient);
    expect(result.isError).toBe(false);
    expect(client.legacyPost.mock.calls[0][1]).toEqual({ id: 31, menge: 0, dry_run: 0 });
    expect(parseText(result).hinweis).toBeUndefined();
  });

  it("continues a batch after single-position errors and reports each result", async () => {
    const client = clientStub();
    client.legacyPost.mockImplementation(async (_a: string, payload: Record<string, unknown>) => {
      if (payload.nummer === "MULTI") {
        throw new OpenXEApiError(0, 400, "Artikel MULTI hat Bestand auf mehreren Lagerplaetzen");
      }
      if (payload.nummer === "NET") throw new Error("socket hang up");
      return okResponse(payload);
    });
    const result = await handleArticleTool(
      tool,
      {
        grund: "Inventur 27.11.2026",
        dry_run: "false",
        positionen: [
          { nummer: "A", menge: 3 },
          { nummer: "MULTI", menge: 1 },
          { nummer: "NET", menge: 1 },
          { nummer: "B", menge: "2,5", grund: "Meterware" },
        ],
      },
      client as unknown as OpenXEClient
    );
    expect(client.legacyPost).toHaveBeenCalledTimes(4);
    expect(client.legacyPost.mock.calls[3][1]).toEqual({ nummer: "B", menge: 2.5, grund: "Meterware", dry_run: 0 });
    expect(client.legacyPost.mock.calls[0][1]).toMatchObject({ grund: "Inventur 27.11.2026" });
    expect(result.isError).toBe(false);
    const body = parseText(result);
    expect(body).toMatchObject({ dry_run: false, positionen: 4, ok: 2, fehler: 2 });
    expect(body.ergebnisse[1]).toMatchObject({ index: 1, ok: false, nummer: "MULTI", menge: 1 });
    expect(body.ergebnisse[1].error).toContain("mehreren Lagerplaetzen");
    expect(body.ergebnisse[2]).toMatchObject({ index: 2, ok: false, error: "socket hang up" });
    expect(body.ergebnisse[3]).toMatchObject({ index: 3, ok: true });
  });

  it("does not execute duplicate positions twice", async () => {
    const client = clientStub();
    const result = await handleArticleTool(
      tool,
      { positionen: [{ nummer: "A", menge: 1 }, { nummer: "A", menge: 2 }, { nummer: "A", menge: 2, lager_platz: "B1" }] },
      client as unknown as OpenXEClient
    );
    expect(client.legacyPost).toHaveBeenCalledTimes(2);
    const body = parseText(result);
    expect(body.ergebnisse[1]).toMatchObject({ ok: false });
    expect(body.ergebnisse[1].error).toContain("Doppelte Position");
  });

  it("returns isError when every position fails and hints at missing API permission", async () => {
    const client = clientStub();
    client.legacyPost.mockRejectedValue(new OpenXEApiError(7421, 401, "Api account has not needed permissions"));
    const result = await handleArticleTool(tool, { nummer: "A", menge: 1 }, client as unknown as OpenXEClient);
    expect(result.isError).toBe(true);
    expect(parseText(result).ergebnisse[0].error).toContain("standard_artikellagerkorrektur");
  });

  it("hints at the missing OpenXE patch on server errors", async () => {
    const client = clientStub();
    client.legacyPost.mockRejectedValue(new OpenXEApiError(7499, 500, "Unexpected error"));
    const result = await handleArticleTool(tool, { nummer: "A", menge: 1 }, client as unknown as OpenXEClient);
    expect(parseText(result).ergebnisse[0].error).toContain("ArtikelLagerKorrektur");
  });

  it("throws ZodError for invalid input so callers turn it into an isError result", async () => {
    const client = clientStub();
    await expect(handleArticleTool(tool, { nummer: "A", menge: "" }, client as unknown as OpenXEClient)).rejects.toThrow();
    expect(client.legacyPost).not.toHaveBeenCalled();
  });
});

describe("correct-stock: Router und Modi", () => {
  it("is registered as tool definition with write annotations", () => {
    const def = ARTICLE_TOOL_DEFINITIONS.find((t) => t.name === tool);
    expect(def).toBeDefined();
    expect(def!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(def!.inputSchema.properties).toHaveProperty("positionen");
    expect(def!.inputSchema.properties).toHaveProperty("dry_run.default", true);
  });

  it("is reachable via router action correct-stock", async () => {
    expect(ACTION_MAP.get(action)).toMatchObject({ handler: "article", toolName: tool });
    const client = clientStub();
    const result = await handleRouter({ action, params: { nummer: "A", menge: 4 } }, client as unknown as OpenXEClient);
    expect(result.isError).toBe(false);
    expect(client.legacyPost).toHaveBeenCalledOnce();
  });

  it("returns Zod errors as isError result via router without writing", async () => {
    const client = clientStub();
    const result = await handleRouter({ action, params: { nummer: "A", menge: -1 } }, client as unknown as OpenXEClient);
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("menge");
    expect(client.legacyPost).not.toHaveBeenCalled();
  });

  it("is excluded from the readonly tool list (index.ts keeps only readOnlyHint=true article tools)", () => {
    const readonlyArticleTools = ARTICLE_TOOL_DEFINITIONS.filter((t) => t.annotations?.readOnlyHint === true).map((t) => t.name);
    expect(readonlyArticleTools).not.toContain(tool);
  });

  it("is blocked in scoped readonly mode and not part of the articles scope", async () => {
    const client = clientStub();
    for (const options of [
      { mode: "readonly" as const, scopes: ["readonly" as const] },
      { mode: "readonly" as const, scopes: ["articles" as const] },
      { mode: "router" as const, scopes: ["articles" as const] },
    ]) {
      const policy = buildAccessPolicy(options);
      expect(policy.isRestricted).toBe(true);
      expect(policy.isToolAllowed(tool)).toBe(false);
      const res = await handleRouter({ action, params: { nummer: "A", menge: 1 } }, client as unknown as OpenXEClient, policy);
      expect(res.isError).toBe(true);
    }
    expect(client.legacyPost).not.toHaveBeenCalled();
  });

  it("can be enabled explicitly via allowed actions", () => {
    const policy = buildAccessPolicy({ mode: "router", allowedActions: [action] });
    expect(policy.isActionAllowed(action)).toBe(true);
    expect(policy.isToolAllowed(tool)).toBe(true);
  });
});
