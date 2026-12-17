import { describe, it, expect, vi, beforeEach } from "vitest";
import { OpenXEClient, OpenXEApiError } from "../../src/client/openxe-client.js";
import {
  ARTICLE_TOOL_DEFINITIONS,
  handleArticleTool,
  bruttoToNetto,
  normalizeArticleFields,
  buildPreiseEditXml,
} from "../../src/tools/article-tools.js";

describe("Article Tools", () => {
  let mockClient: {
    get: ReturnType<typeof vi.fn>;
    post: ReturnType<typeof vi.fn>;
    put: ReturnType<typeof vi.fn>;
    delete: ReturnType<typeof vi.fn>;
    legacyPost: ReturnType<typeof vi.fn>;
    postForm: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    mockClient = {
      get: vi.fn().mockResolvedValue({ data: [] }),
      post: vi.fn().mockResolvedValue({ data: { data: { id: 10 } } }),
      put: vi.fn().mockResolvedValue({ data: { data: { id: 10 } } }),
      delete: vi.fn().mockResolvedValue({}),
      legacyPost: vi.fn().mockResolvedValue({
        success: true,
        data: { id: "650", nummer: "1000220" },
      }),
      postForm: vi.fn().mockResolvedValue({ data: { success: true } }),
    };
  });

  it("exposes all 15 article/category/property/shop-category tool definitions", () => {
    const names = ARTICLE_TOOL_DEFINITIONS.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "openxe-create-article",
        "openxe-edit-article",
        "openxe-edit-article-price",
        "openxe-create-category",
        "openxe-edit-category",
        "openxe-list-properties",
        "openxe-create-property",
        "openxe-edit-property",
        "openxe-list-property-values",
        "openxe-set-property-value",
        "openxe-list-article-shop-categories",
        "openxe-set-article-shop-categories",
        "openxe-remove-article-shop-category",
        "openxe-list-article-onlineshops",
        "openxe-set-article-onlineshop",
      ])
    );
  });

  describe("bruttoToNetto", () => {
    it("converts 19% normal tax accurately to 4 decimals", () => {
      expect(bruttoToNetto(119, "normal")).toBe(100);
      expect(bruttoToNetto(23, "normal")).toBe(19.3277);
    });

    it("converts 7% ermaessigt and 0% befreit", () => {
      expect(bruttoToNetto(107, "ermaessigt")).toBe(100);
      expect(bruttoToNetto(50, "befreit")).toBe(50);
    });
  });

  describe("normalizeArticleFields", () => {
    it("maps common LLM aliases and unwraps {de,en} objects", () => {
      const n = normalizeArticleFields({
        titel: { de: "Adapterplatte", en: "Adapter plate" },
        sku: "100500",
        seo_title: "Adapterplatte kaufen",
        seo_description: "Passgenaue Adapterplatte",
        vk_brutto: 29.75,
        placeholder: "-",
        empty: null,
      });
      expect(n.name_de).toBe("Adapterplatte");
      expect(n.nummer).toBe("100500");
      expect(n.metatitle_de).toBe("Adapterplatte kaufen");
      expect(n.metadescription_de).toBe("Passgenaue Adapterplatte");
      expect(n.preis_brutto).toBe(29.75);
      expect("placeholder" in n).toBe(false);
      expect("empty" in n).toBe(false);
    });
  });

  describe("openxe-create-article", () => {
    it("creates a one-off article (einmalartikel=true) with Einmalartikel category, lagerartikel=0, shopartikel=0, and no nummer", async () => {
      mockClient.get.mockResolvedValueOnce({
        data: { data: [{ id: 10, bezeichnung: "Einmalartikel" }] },
      });

      const res = await handleArticleTool(
        "openxe-create-article",
        {
          name_de: "Sonderhalterung Kunde Schmidt",
          einmalartikel: true,
          kurztext_de: "Einzelanfertigung PETG",
        },
        mockClient as unknown as OpenXEClient
      );

      expect(res.isError).toBeUndefined();
      expect(mockClient.legacyPost).toHaveBeenCalledWith(
        "ArtikelCreate",
        expect.objectContaining({
          name_de: "Sonderhalterung Kunde Schmidt",
          typ: "10_kat",
          lagerartikel: 0,
          shopartikel: 0,
          shop: 0,
          umsatzsteuer: "normal",
          kurztext_de: "Einzelanfertigung PETG",
        })
      );
      // Must NOT send non-DB keys like `einmalartikel` or `kategorie` to ArtikelCreate
      const sentPayload = mockClient.legacyPost.mock.calls[0][1] as Record<string, unknown>;
      expect(sentPayload).not.toHaveProperty("einmalartikel");
      expect(sentPayload).not.toHaveProperty("kategorie");
      expect(sentPayload).not.toHaveProperty("nummer");
    });

    it("auto-creates Einmalartikel category when missing in einmalartikel mode", async () => {
      mockClient.get.mockResolvedValueOnce({ data: { data: [{ id: 8, bezeichnung: "Handelsware" }] } });
      mockClient.post.mockResolvedValueOnce({ data: { data: { id: 11, bezeichnung: "Einmalartikel" } } });

      await handleArticleTool(
        "openxe-create-article",
        { name_de: "Einmalteil", einmalartikel: true },
        mockClient as unknown as OpenXEClient
      );

      expect(mockClient.post).toHaveBeenCalledWith("/v1/artikelkategorien", {
        bezeichnung: "Einmalartikel",
      });
      expect(mockClient.legacyPost).toHaveBeenCalledWith(
        "ArtikelCreate",
        expect.objectContaining({ typ: "11_kat" })
      );
    });

    it("passes full WordPress/Connector fields and converts preis_brutto via PreiseEdit", async () => {
      mockClient.get.mockResolvedValueOnce({
        data: { data: [{ id: 7, bezeichnung: "3D Drucker" }] },
      });

      const res = await handleArticleTool(
        "openxe-create-article",
        {
          name_de: "Volcano Duese 0.4mm",
          kategorie: "3D Drucker",
          shop_name_de: "E3D Volcano Messingduese 0.4mm",
          kurztext_de: "Hochleistungsduese",
          uebersicht_de: "<p>Fuer hohen Durchfluss</p>",
          beschreibung_de: "<p>Detailtext</p>",
          metatitle_de: "Volcano Duese kaufen",
          metadescription_de: "Original Volcano Duese 0.4mm",
          metakeywords_de: "volcano,duese,3d",
          shopartikel: 1,
          gewicht: 0.05,
          laenge: 2,
          breite: 1,
          hoehe: 1,
          ean: "4260000000001",
          hersteller: "E3D",
          preis_brutto: 11.9,
          umsatzsteuer: "normal",
        },
        mockClient as unknown as OpenXEClient
      );

      expect(res.isError).toBeUndefined();
      expect(mockClient.legacyPost).toHaveBeenCalledWith(
        "ArtikelCreate",
        expect.objectContaining({
          name_de: "Volcano Duese 0.4mm",
          typ: "7_kat",
          shop_name_de: "E3D Volcano Messingduese 0.4mm",
          metatitle_de: "Volcano Duese kaufen",
          shopartikel: 1,
          gewicht: 0.05,
          ean: "4260000000001",
        })
      );
      // Price step runs via PreiseEdit XML with converted Netto 10
      expect(mockClient.postForm).toHaveBeenCalledWith(
        "/PreiseEdit?json=1",
        expect.objectContaining({
          xml: expect.stringContaining("<preis>10</preis>"),
        })
      );
    });

    it("still succeeds with warning if PreiseEdit hits OpenXE v1.12 PHP 8 bug (7499)", async () => {
      mockClient.postForm.mockRejectedValueOnce(new OpenXEApiError(7499, 500, "Unexpected error"));

      const res = await handleArticleTool(
        "openxe-create-article",
        { name_de: "Artikel mit Preis", preis: 25 },
        mockClient as unknown as OpenXEClient
      );

      expect(res.isError).toBeUndefined();
      const body = JSON.parse(res.content[0].text);
      expect(body.success).toBe(true);
      expect(body.nummer).toBe("1000220");
      expect(body.preise.ok).toBe(false);
      expect(body.preise.warning).toContain("7499");
    });

    it("blocks geloescht=1 hard delete guardrail", async () => {
      const res = await handleArticleTool(
        "openxe-create-article",
        { name_de: "Bad", geloescht: 1 },
        mockClient as unknown as OpenXEClient
      );
      expect(res.isError).toBe(true);
      expect(res.content[0].text).toContain("inaktiv=1");
      expect(mockClient.legacyPost).not.toHaveBeenCalled();
    });
  });

  describe("openxe-edit-article", () => {
    it("resolves id -> nummer automatically before calling ArtikelEdit", async () => {
      mockClient.get.mockResolvedValueOnce({
        data: { data: { id: 647, nummer: "1000219", umsatzsteuer: "normal" } },
      });

      const res = await handleArticleTool(
        "openxe-edit-article",
        { id: 647, metatitle_de: "Neuer SEO Titel", inaktiv: 1 },
        mockClient as unknown as OpenXEClient
      );

      expect(res.isError).toBeUndefined();
      expect(mockClient.get).toHaveBeenCalledWith("/v1/artikel/647");
      expect(mockClient.legacyPost).toHaveBeenCalledWith("ArtikelEdit", {
        nummer: "1000219",
        metatitle_de: "Neuer SEO Titel",
        inaktiv: 1,
      });
    });

    it("blocks geloescht=1 on edit", async () => {
      const res = await handleArticleTool(
        "openxe-edit-article",
        { nummer: "1000219", geloescht: 1 },
        mockClient as unknown as OpenXEClient
      );
      expect(res.isError).toBe(true);
      expect(mockClient.legacyPost).not.toHaveBeenCalled();
    });
  });

  describe("openxe-edit-article-price & buildPreiseEditXml", () => {
    it("builds valid XML for VK + EK tiers", () => {
      const xml = buildPreiseEditXml({
        id: 647,
        vkTiers: [{ ab_menge: 1, preis: 19.99, waehrung: "EUR" }],
        ekTiers: [
          {
            ab_menge: 10,
            preis: 8.5,
            waehrung: "EUR",
            lieferantennummer: "70022",
            bestellnummer: "SUP-1",
          },
        ],
      });
      expect(xml).toContain("<data><xml><artikel><id>647</id>");
      expect(xml).toContain("<verkaufspreise><staffelpreis>");
      expect(xml).toContain("<einkaufspreise><staffelpreis>");
      expect(xml).toContain("<lieferantennummer>70022</lieferantennummer>");
    });
  });

  describe("categories & properties", () => {
    it("creates and edits categories via REST v1", async () => {
      await handleArticleTool(
        "openxe-create-category",
        { bezeichnung: "Sonderteile", parent: 0 },
        mockClient as unknown as OpenXEClient
      );
      expect(mockClient.post).toHaveBeenCalledWith("/v1/artikelkategorien", {
        bezeichnung: "Sonderteile",
        parent: 0,
      });

      await handleArticleTool(
        "openxe-edit-category",
        { id: 10, bezeichnung: "Einmalartikel Archiv" },
        mockClient as unknown as OpenXEClient
      );
      expect(mockClient.put).toHaveBeenCalledWith("/v1/artikelkategorien/10", {
        bezeichnung: "Einmalartikel Archiv",
      });
    });

    it("set-property-value auto-creates missing property by eigenschaft_name", async () => {
      mockClient.get.mockResolvedValueOnce({ data: { data: [] } });
      mockClient.post
        .mockResolvedValueOnce({ data: { data: { id: 5, name: "Farbe" } } })
        .mockResolvedValueOnce({ data: { data: { id: 99, artikel: 647, artikeleigenschaften: 5, wert: "Schwarz" } } });

      const res = await handleArticleTool(
        "openxe-set-property-value",
        { artikel: 647, eigenschaft_name: "Farbe", wert: "Schwarz" },
        mockClient as unknown as OpenXEClient
      );

      expect(res.isError).toBeUndefined();
      expect(mockClient.post).toHaveBeenNthCalledWith(1, "/v1/eigenschaften", {
        name: "Farbe",
        typ: "text",
        geloescht: 0,
      });
      expect(mockClient.post).toHaveBeenNthCalledWith(2, "/v1/eigenschaftenwerte", {
        artikel: 647,
        artikeleigenschaften: 5,
        wert: "Schwarz",
      });
    });
  });

  describe("shop categories (Artikelbaum) & onlineshops", () => {
    it("lists article shop categories and resolves parent>child category paths", async () => {
      mockClient.get
        .mockResolvedValueOnce({
          data: { data: [{ id: 1, artikel: 313, kategorie: 12, haupt: 1 }] },
        })
        .mockResolvedValueOnce({
          data: {
            data: [
              { id: 7, bezeichnung: "3D Drucker", parent: 0 },
              { id: 12, bezeichnung: "Ersatzteile", parent: 7 },
            ],
          },
        });

      const res = await handleArticleTool(
        "openxe-list-article-shop-categories",
        { artikel: 313 },
        mockClient as unknown as OpenXEClient
      );
      expect(res.isError).toBeUndefined();
      const body = JSON.parse(res.content[0].text);
      expect(body.count).toBe(1);
      expect(body.data[0].kategorie_name).toBe("Ersatzteile");
      expect(body.data[0].kategorie_pfad).toBe("3D Drucker > Ersatzteile");
    });

    it("assigns multiple shop categories by name/ID with replace=true and hauptkategorie", async () => {
      mockClient.get
        // loadCategoryTree
        .mockResolvedValueOnce({
          data: {
            data: [
              { id: 7, bezeichnung: "3D Drucker", parent: 0 },
              { id: 8, bezeichnung: "Handelsware", parent: 0 },
              { id: 12, bezeichnung: "Ersatzteile", parent: 7 },
            ],
          },
        })
        // existing assignments on article 313
        .mockResolvedValueOnce({
          data: {
            data: [
              { id: 101, artikel: 313, kategorie: 8, haupt: 1 },
              { id: 102, artikel: 313, kategorie: 7, haupt: 0 },
            ],
          },
        });
      mockClient.post.mockResolvedValueOnce({ data: { data: { id: 103 } } });

      const res = await handleArticleTool(
        "openxe-set-article-shop-categories",
        {
          artikel: 313,
          kategorien: ["3D Drucker", 12],
          hauptkategorie: "3D Drucker",
          replace: true,
        },
        mockClient as unknown as OpenXEClient
      );

      expect(res.isError).toBeUndefined();
      // Removes old category 8 (id 101)
      expect(mockClient.delete).toHaveBeenCalledWith("/v1/artikelbaum_artikel/101");
      // Updates category 7 (id 102) to haupt=1
      expect(mockClient.put).toHaveBeenCalledWith("/v1/artikelbaum_artikel/102", {
        artikel: 313,
        kategorie: 7,
        haupt: 1,
      });
      // Adds category 12 with haupt=0
      expect(mockClient.post).toHaveBeenCalledWith("/v1/artikelbaum_artikel", {
        artikel: 313,
        kategorie: 12,
        haupt: 0,
      });
    });

    it("returns a helpful patch hint when /v1/artikelbaum_artikel returns 404", async () => {
      mockClient.get.mockRejectedValueOnce(new OpenXEApiError(7404, 404, "Not Found"));

      const res = await handleArticleTool(
        "openxe-list-article-shop-categories",
        { artikel: 313 },
        mockClient as unknown as OpenXEClient
      );
      expect(res.isError).toBe(true);
      expect(res.content[0].text).toContain("docs/openxe-patches/artikelbaum-onlineshops/");
    });

    it("creates/updates/removes article onlineshop assignments", async () => {
      // Create new assignment (no existing)
      mockClient.get.mockResolvedValueOnce({ data: { data: [] } });
      mockClient.post.mockResolvedValueOnce({ data: { data: { id: 55 } } });

      const created = await handleArticleTool(
        "openxe-set-article-onlineshop",
        { artikel: 313, shop: 1, aktiv: 1, ausartikel: 1 },
        mockClient as unknown as OpenXEClient
      );
      expect(created.isError).toBeUndefined();
      expect(mockClient.post).toHaveBeenCalledWith("/v1/artikel_onlineshops", {
        artikel: 313,
        shop: 1,
        aktiv: 1,
        ausartikel: 1,
      });

      // Remove assignment
      mockClient.get.mockResolvedValueOnce({
        data: { data: [{ id: 55, artikel: 313, shop: 1 }] },
      });
      mockClient.delete.mockResolvedValueOnce({ data: { success: true, data: { id: 55, shop_sync: "hide_queued" } } });
      const removed = await handleArticleTool(
        "openxe-set-article-onlineshop",
        { artikel: 313, shop: 1, remove: true },
        mockClient as unknown as OpenXEClient
      );
      expect(removed.isError).toBeUndefined();
      expect(mockClient.delete).toHaveBeenCalledWith("/v1/artikel_onlineshops/55");
      expect(JSON.parse(removed.content[0].text)).toEqual({ success: true, removed_id: 55, shop_sync: "hide_queued" });
    });
  });
});
