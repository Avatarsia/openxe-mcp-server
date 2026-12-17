import { describe, it, expect, vi, beforeEach } from "vitest";
import { OpenXEClient, OpenXEApiError } from "../../src/client/openxe-client.js";
import {
  handleShopAssignmentTool,
  SHOP_ASSIGNMENT_TOOL_DEFINITIONS,
} from "../../src/tools/shop-assignment-tools.js";
import { ACTION_MAP, handleRouter } from "../../src/tools/router.js";
import { buildAccessPolicy } from "../../src/scopes.js";

const REMOVE = "openxe-shop-remove-article";
const ADD = "openxe-shop-add-article";

const WOO = { id: 2, bezeichnung: "Woocommerce", aktiv: 1, modulename: "shopimporter_woocommerce", ausblenden_aktiv: 1 };
const B2B = { id: 3, bezeichnung: "B2B", aktiv: 1, modulename: "shopimporter_woocommerce", ausblenden_aktiv: 0 };

type Row = { id: number; artikel: number; shop: number; aktiv: number };

describe("shop assignment tools", () => {
  let shops: Array<Record<string, unknown>>;
  let articles: Array<Record<string, unknown>>;
  let rows: Row[];
  const get = vi.fn();
  const put = vi.fn();
  const post = vi.fn();
  const client = { get, put, post } as unknown as OpenXEClient;

  const run = (tool: string, args: Record<string, unknown>) => handleShopAssignmentTool(tool, args, client);
  const parse = (result: { content: Array<{ text: string }> }) => JSON.parse(result.content[0].text);
  const noWrites = () => {
    expect(put).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  };

  beforeEach(() => {
    vi.resetAllMocks();
    shops = [WOO, B2B];
    articles = [{ id: 313, nummer: "100123", name_de: "Duese", inaktiv: 0, geloescht: 0 }];
    rows = [{ id: 55, artikel: 313, shop: 2, aktiv: 1 }];
    get.mockImplementation(async (path: string, params: Record<string, unknown> = {}) => {
      if (path === "/v1/onlineshops") return { data: { data: shops } };
      if (path === "/v1/artikel") {
        // LIKE semantics of the server filter: "_" and "%" are wildcards.
        const like = new RegExp(`^${String(params.nummer_exakt).replace(/_/g, ".").replace(/%/g, ".*")}$`, "i");
        return { data: { data: articles.filter((a) => like.test(String(a.nummer))) } };
      }
      return { data: { data: rows.filter((r) => r.artikel === params.artikel && r.shop === params.shop) } };
    });
    put.mockResolvedValue({ data: { success: true, data: { shop_sync: "hide_queued" } } });
    post.mockResolvedValue({ data: { success: true, data: { shop_sync: "transfer_queued" } } });
  });

  it("lists shops", async () => {
    expect(parse(await run("openxe-list-shops", {}))).toEqual({ count: 2, data: [WOO, B2B] });
  });

  it("explains an empty shop list", async () => {
    shops = [];
    const result = await run("openxe-list-shops", {});
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("list_onlineshops");
  });

  it.each(["openxe-list-shops", REMOVE, ADD])("%s names the missing API permission", async (tool) => {
    get.mockRejectedValue(new OpenXEApiError(7421, 401, "Api account has not needed permissions"));
    const result = await run(tool, { nummern: ["100123"], shop: 2 });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("list_onlineshops");
    noWrites();
  });

  describe("shop selection", () => {
    it("removes by shop name and reports the queued hide", async () => {
      const res = parse(await run(REMOVE, { nummern: ["100123"], shop: "woocommerce" }));
      expect(put).toHaveBeenCalledTimes(1);
      expect(put).toHaveBeenCalledWith("/v1/artikel_onlineshops/55", { artikel: 313, shop: 2, aktiv: 0 });
      expect(res.shop).toEqual({ id: 2, bezeichnung: "Woocommerce" });
      expect(res.ergebnisse[0]).toMatchObject({
        nummer: "100123",
        name: "Duese",
        ok: true,
        status: "wird beim naechsten Sync ausgeblendet",
      });
    });

    it.each([3, "3"])("accepts the shop ID %j", async (shop) => {
      rows = [{ id: 56, artikel: 313, shop: 3, aktiv: 1 }];
      await run(REMOVE, { nummern: ["100123"], shop });
      expect(put).toHaveBeenCalledWith("/v1/artikel_onlineshops/56", { artikel: 313, shop: 3, aktiv: 0 });
    });

    it("never picks one of several shops silently", async () => {
      const result = await run(REMOVE, { nummern: ["100123"] });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("B2B");
      noWrites();
    });

    it("uses the only active shop when none is given", async () => {
      shops = [WOO, { ...B2B, aktiv: 0 }];
      expect(parse(await run(REMOVE, { nummern: ["100123"] })).shop.id).toBe(2);
    });

    it.each([
      ["unknown name", "Ebay", [WOO, B2B], "Ebay"],
      ["unknown ID", 9, [WOO, B2B], "9"],
      ["ambiguous name", "woocommerce", [WOO, { ...B2B, bezeichnung: "WooCommerce" }], "mehrdeutig"],
      ["inactive shop", "B2B", [WOO, { ...B2B, aktiv: 0 }], "inaktiv"],
      ["missing endpoint or permission", "B2B", [], "list_onlineshops"],
    ])("writes nothing for %s", async (_case, shop, available, text) => {
      shops = available;
      const result = await run(REMOVE, { nummern: ["100123"], shop });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain(text);
      noWrites();
    });
  });

  describe("removing", () => {
    it("deactivates every active row of the shop", async () => {
      rows = [1, 1, 0].map((aktiv, i) => ({ id: 55 + i, artikel: 313, shop: 2, aktiv }));
      put
        .mockResolvedValueOnce({ data: { data: { shop_sync: "unchanged" } } })
        .mockResolvedValueOnce({ data: { data: { shop_sync: "hide_queued" } } });
      const res = parse(await run(REMOVE, { nummern: ["100123"], shop: 2 }));
      expect(put.mock.calls.map(([path]) => path)).toEqual([
        "/v1/artikel_onlineshops/55",
        "/v1/artikel_onlineshops/56",
      ]);
      expect(res.ergebnisse[0].status).toBe("wird beim naechsten Sync ausgeblendet");
    });

    it("creates an inactive row when only a legacy reference can exist", async () => {
      rows = [];
      post.mockResolvedValue({ data: { data: { shop_sync: "hide_queued" } } });
      await run(REMOVE, { nummern: ["100123"], shop: 2 });
      expect(post).toHaveBeenCalledWith("/v1/artikel_onlineshops", { artikel: 313, shop: 2, aktiv: 0 });
    });

    it.each([
      ["still_visible", "Zuordnung entfernt, Produkt bleibt im Shop sichtbar"],
      ["hide_waiting", "vorgemerkt, bleibt aber sichtbar: automatischer Abgleich des Shops ist aus"],
      ["hide_manual", "Ausblenden frueher gescheitert, bleibt sichtbar: im Shop manuell pruefen"],
      ["unchanged", "noch ueber eine andere Zuordnung im Shop, nichts ausgeblendet"],
      [undefined, "gespeichert, Ausblenden nicht bestaetigt"],
    ])("reports %s honestly", async (sync, status) => {
      rows[0].aktiv = 0;
      put.mockResolvedValue({ data: { data: sync ? { shop_sync: sync } : {} } });
      expect(parse(await run(REMOVE, { nummern: ["100123"], shop: 2 })).ergebnisse[0].status).toBe(status);
    });

    it("mentions the batch limit of the sync above 20 hidden articles", async () => {
      articles = Array.from({ length: 21 }, (_, i) => ({ id: 400 + i, nummer: `N${i}`, name_de: "x" }));
      rows = articles.map((a, i) => ({ id: i + 1, artikel: a.id as number, shop: 2, aktiv: 1 }));
      const nummern = articles.map((a) => a.nummer);
      expect(parse(await run(REMOVE, { nummern, shop: 2 })).hinweis).toContain("20");
      expect(parse(await run(REMOVE, { nummern: nummern.slice(1), shop: 2 })).hinweis).toBeUndefined();
    });
  });

  describe("adding", () => {
    it("creates a missing assignment", async () => {
      rows = [];
      const res = parse(await run(ADD, { nummern: "100123", shop: 2 }));
      expect(post).toHaveBeenCalledWith("/v1/artikel_onlineshops", { artikel: 313, shop: 2, aktiv: 1 });
      expect(res.ergebnisse[0].status).toBe("wird beim naechsten Sync uebertragen");
    });

    it("does not promise a transfer when the shop exports no articles", async () => {
      rows = [];
      post.mockResolvedValue({ data: { data: { shop_sync: "transfer_waiting" } } });
      expect(parse(await run(ADD, { nummern: ["100123"], shop: 2 })).ergebnisse[0].status).toBe(
        "zugeordnet, wird aber nicht uebertragen: Artikelexport des Shops ist aus"
      );
    });

    it("never activates a second row", async () => {
      rows = [0, 1].map((aktiv, i) => ({ id: 55 + i, artikel: 313, shop: 2, aktiv }));
      put.mockResolvedValue({ data: { data: { shop_sync: "unchanged" } } });
      const res = parse(await run(ADD, { nummern: ["100123"], shop: 2 }));
      expect(put.mock.calls).toEqual([["/v1/artikel_onlineshops/56", { artikel: 313, shop: 2, aktiv: 1 }]]);
      expect(res.ergebnisse[0].status).toBe("war schon zugeordnet");
    });

    it.each(["inaktiv", "gesperrt", "intern_gesperrt"])("warns about articles with the flag %s", async (flag) => {
      articles[0][flag] = "1";
      rows = [];
      expect(parse(await run(ADD, { nummern: ["100123"], shop: 2 })).ergebnisse[0].hinweis).toBe(
        "Artikel ist in OpenXE inaktiv oder gesperrt und bleibt im Shop verborgen"
      );
    });
  });

  describe("articles", () => {
    it("matches the exact number only, not LIKE wildcards", async () => {
      for (const nummer of ["100_23", "100%"]) {
        const result = await run(REMOVE, { nummern: [nummer], shop: 2 });
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toContain("nicht gefunden");
      }
      noWrites();
    });

    it("finds the exact article among wildcard matches", async () => {
      articles.push({ id: 314, nummer: "100_23", name_de: "Andere" });
      rows = [{ id: 60, artikel: 314, shop: 2, aktiv: 1 }];
      expect(parse(await run(REMOVE, { nummern: ["100_23"], shop: 2 })).ergebnisse[0].name).toBe("Andere");
    });

    it("ignores deleted articles and rejects ambiguous numbers", async () => {
      articles = [
        { id: 1, nummer: "DEL", geloescht: 1 },
        { id: 2, nummer: "TWICE" },
        { id: 3, nummer: "TWICE" },
      ];
      const res = parse(await run(REMOVE, { nummern: ["DEL", "TWICE"], shop: 2 }));
      expect(res.ergebnisse.map((r: { fehler: string }) => r.fehler)).toEqual([
        "Artikelnummer nicht gefunden",
        "Artikelnummer nicht eindeutig",
      ]);
      noWrites();
    });

    it("continues after an error and passes on the server message", async () => {
      articles.push({ id: 314, nummer: "V-1", name_de: "Variante" });
      rows.push({ id: 60, artikel: 314, shop: 2, aktiv: 1 });
      put.mockImplementation(async (path: string) => {
        if (path.endsWith("/60")) {
          throw new OpenXEApiError(7400, 400, "Die Shop-Zuordnung der Variante folgt dem Hauptartikel A-10.");
        }
        return { data: { data: { shop_sync: "hide_queued" } } };
      });
      const result = await run(REMOVE, { nummern: ["V-1", 100123, " 100123 "], shop: 2 });
      expect(result.isError).toBeFalsy();
      const res = parse(result);
      expect(res).toMatchObject({ ok: 1, fehler: 1 });
      expect(res.ergebnisse[0].fehler).toContain("Hauptartikel A-10");
      expect(res.ergebnisse).toHaveLength(2);
    });

    it.each([[[]], [Array.from({ length: 101 }, (_, i) => `N${i}`)], [["  "]], [undefined]])(
      "rejects invalid number lists",
      async (nummern) => {
        await expect(run(REMOVE, { nummern, shop: 2 })).rejects.toThrow();
        noWrites();
      }
    );
  });

  describe("exposure", () => {
    it("marks only list-shops as read-only and removing as destructive", () => {
      expect(
        SHOP_ASSIGNMENT_TOOL_DEFINITIONS.map((t) => [t.name, t.annotations?.readOnlyHint, t.annotations?.destructiveHint])
      ).toEqual([
        ["openxe-list-shops", true, false],
        [REMOVE, false, true],
        [ADD, false, false],
      ]);
    });

    it("is reachable through the router", async () => {
      for (const t of SHOP_ASSIGNMENT_TOOL_DEFINITIONS) {
        expect(ACTION_MAP.get(t.name.replace("openxe-", ""))?.toolName).toBe(t.name);
      }
      const result = await handleRouter({ action: "shop-remove-article", params: { nummern: ["100123"], shop: "B2B" } }, client);
      expect(parse(result as never).shop.id).toBe(3);
    });

    it("is allowed in the scopes articles and shop, readonly only lists", () => {
      for (const scope of ["articles", "shop"] as const) {
        const policy = buildAccessPolicy({ mode: "router", scopes: [scope] });
        for (const action of ["list-shops", "shop-remove-article", "shop-add-article"]) {
          expect(policy.isActionAllowed(action)).toBe(true);
        }
      }
      const readonly = buildAccessPolicy({ mode: "router", scopes: ["readonly"] });
      expect(readonly.isActionAllowed("list-shops")).toBe(true);
      expect(readonly.isActionAllowed("shop-remove-article")).toBe(false);
    });
  });
});
