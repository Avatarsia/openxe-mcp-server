import { describe, it, expect, vi, beforeEach } from "vitest";
import { z } from "zod";
import { OpenXEClient, OpenXEApiError } from "../../src/client/openxe-client.js";
import {
  handleShopTool,
  shopErrorHint,
  SHOP_TOOL_DEFINITIONS,
} from "../../src/tools/shop-tools.js";
import { ACTION_MAP, handleRouter } from "../../src/tools/router.js";
import { buildAccessPolicy, READONLY_ACTIONS } from "../../src/scopes.js";

function rawJson(body: unknown) {
  return { data: Buffer.from(JSON.stringify(body), "utf-8"), contentType: "application/json" };
}

function parse(result: { content: Array<{ text: string }> }) {
  return JSON.parse(result.content[0].text);
}

describe("Shop Tools", () => {
  let mockClient: {
    getRaw: ReturnType<typeof vi.fn>;
    post: ReturnType<typeof vi.fn>;
  };
  const client = () => mockClient as unknown as OpenXEClient;

  beforeEach(() => {
    mockClient = {
      getRaw: vi.fn(),
      post: vi.fn(),
    };
  });

  describe("definitions", () => {
    it("exposes exactly the verified /shopimport tools", () => {
      expect(SHOP_TOOL_DEFINITIONS.map((t) => t.name)).toEqual([
        "openxe-shop-status",
        "openxe-shop-statistics",
        "openxe-shop-push-article",
        "openxe-shop-sync-stock",
        "openxe-shop-import-order",
      ]);
    });

    it("omits risky/unusable routes (auth, import-article, disconnect, reconnect, refund)", () => {
      const names = SHOP_TOOL_DEFINITIONS.map((t) => t.name);
      for (const omitted of [
        "openxe-shop-auth",
        "openxe-shop-import-article",
        "openxe-shop-disconnect",
        "openxe-shop-reconnect",
        "openxe-shop-refund",
      ]) {
        expect(names).not.toContain(omitted);
      }
    });

    it("marks only status/statistics as read-only", () => {
      const ro = SHOP_TOOL_DEFINITIONS.filter((t) => t.annotations?.readOnlyHint === true).map((t) => t.name);
      expect(ro).toEqual(["openxe-shop-status", "openxe-shop-statistics"]);
    });

    it("write tools are flagged in their description", () => {
      for (const t of SHOP_TOOL_DEFINITIONS.filter((d) => d.annotations?.readOnlyHint !== true)) {
        expect(t.description).toMatch(/^SCHREIBT/);
      }
    });

    it("article schema accepts string or number", () => {
      const push = SHOP_TOOL_DEFINITIONS.find((t) => t.name === "openxe-shop-push-article")!;
      const props = (push.inputSchema as { properties: Record<string, { type?: string[] }> }).properties;
      expect(props.articlenumber.type).toEqual(["string", "number"]);
    });
  });

  describe("read tools", () => {
    it("status uses getRaw (so 404 is not swallowed) and returns the body", async () => {
      mockClient.getRaw.mockResolvedValue(rawJson({ success: true, connected: true }));
      const result = await handleShopTool("openxe-shop-status", {}, client());
      expect(mockClient.getRaw).toHaveBeenCalledWith("/shopimport/status");
      expect(result.isError).toBeUndefined();
      expect(parse(result)).toEqual({ success: true, connected: true });
    });

    it("statistics returns stats", async () => {
      mockClient.getRaw.mockResolvedValue(rawJson({ success: true, stats: { orders_open: 3 } }));
      const result = await handleShopTool("openxe-shop-statistics", {}, client());
      expect(mockClient.getRaw).toHaveBeenCalledWith("/shopimport/statistics");
      expect(parse(result).stats.orders_open).toBe(3);
    });

    it("'Shop not found' (no shop linked to API account) becomes isError with hint", async () => {
      mockClient.getRaw.mockRejectedValue(new OpenXEApiError(7452, 404, "Shop not found"));
      const result = await handleShopTool("openxe-shop-status", {}, client());
      expect(result.isError).toBe(true);
      const body = parse(result);
      expect(body.code).toBe(7452);
      expect(body.hinweis).toContain("api_account_id");
    });

    it("missing permission (7421) becomes isError with permission hint", async () => {
      mockClient.getRaw.mockRejectedValue(
        new OpenXEApiError(7421, 403, "Api account has not needed permissions")
      );
      const result = await handleShopTool("openxe-shop-statistics", {}, client());
      expect(result.isError).toBe(true);
      expect(parse(result).hinweis).toContain("communicate_with_shop");
    });

    it("non-JSON body does not throw", async () => {
      mockClient.getRaw.mockResolvedValue({ data: Buffer.from("oops"), contentType: "text/plain" });
      const result = await handleShopTool("openxe-shop-status", {}, client());
      expect(result.isError).toBe(true);
    });
  });

  describe("write tools", () => {
    it("push-article posts base64 article number", async () => {
      mockClient.post.mockResolvedValue({ data: { success: true } });
      const result = await handleShopTool("openxe-shop-push-article", { articlenumber: "1000004" }, client());
      expect(mockClient.post).toHaveBeenCalledWith(
        `/shopimport/articletoshop/${Buffer.from("1000004").toString("base64")}`,
        {}
      );
      expect(result.isError).toBeUndefined();
      expect(parse(result).hinweis).toContain("list-article-onlineshops");
    });

    it("coerces numeric article number and accepts `nummer` alias", async () => {
      mockClient.post.mockResolvedValue({ data: { success: true } });
      await handleShopTool("openxe-shop-push-article", { articlenumber: 1000004 }, client());
      await handleShopTool("openxe-shop-sync-stock", { nummer: " 1000005 " }, client());
      expect(mockClient.post).toHaveBeenNthCalledWith(1, "/shopimport/articletoshop/MTAwMDAwNA==", {});
      expect(mockClient.post).toHaveBeenNthCalledWith(
        2,
        `/shopimport/syncstorage/${Buffer.from("1000005").toString("base64")}`,
        {}
      );
    });

    it("encodes non-ASCII article numbers as UTF-8 base64", async () => {
      mockClient.post.mockResolvedValue({ data: { success: true } });
      await handleShopTool("openxe-shop-push-article", { articlenumber: "A\u00e4/1" }, client());
      expect(mockClient.post).toHaveBeenCalledWith(
        `/shopimport/articletoshop/${Buffer.from("A\u00e4/1", "utf-8").toString("base64")}`,
        {}
      );
    });

    it("rejects empty / missing article number with ZodError (no request)", async () => {
      await expect(handleShopTool("openxe-shop-push-article", { articlenumber: "  " }, client())).rejects.toBeInstanceOf(z.ZodError);
      await expect(handleShopTool("openxe-shop-sync-stock", {}, client())).rejects.toBeInstanceOf(z.ZodError);
      expect(mockClient.post).not.toHaveBeenCalled();
    });

    it("HTTP 200 with success:false is reported as isError", async () => {
      mockClient.post.mockResolvedValue({ data: { success: false } });
      const result = await handleShopTool("openxe-shop-sync-stock", { articlenumber: "1000004" }, client());
      expect(result.isError).toBe(true);
      expect(parse(result).hinweis).toContain("Variantennummern");
    });

    it("unknown article (404) becomes isError with hint", async () => {
      mockClient.post.mockRejectedValue(new OpenXEApiError(7452, 404, "Articlenumber XYZ not found"));
      const result = await handleShopTool("openxe-shop-push-article", { articlenumber: "XYZ" }, client());
      expect(result.isError).toBe(true);
      expect(parse(result).hinweis).toContain("Artikelnummer nicht gefunden");
    });

    it("import-order posts base64 order number and surfaces shop error", async () => {
      mockClient.post.mockResolvedValue({
        data: { success: false, error: "Bestellung bereits in OpenXE oder in der Shopauftrag-Liste vorhanden." },
      });
      const result = await handleShopTool("openxe-shop-import-order", { ordernumber: 4711 }, client());
      expect(mockClient.post).toHaveBeenCalledWith(
        `/shopimport/ordertoxentral/${Buffer.from("4711").toString("base64")}`,
        {}
      );
      expect(result.isError).toBe(true);
      expect(parse(result).error).toContain("bereits");
    });

    it("rethrows non-API errors (network)", async () => {
      mockClient.post.mockRejectedValue(new TypeError("fetch failed"));
      await expect(
        handleShopTool("openxe-shop-push-article", { articlenumber: "1" }, client())
      ).rejects.toThrow("fetch failed");
    });
  });

  it("returns isError for unknown tool names", async () => {
    const result = await handleShopTool("openxe-shop-refund", {}, client());
    expect(result.isError).toBe(true);
  });

  describe("shopErrorHint", () => {
    it("maps inactive shop and auth errors", () => {
      expect(shopErrorHint("Shop not connected")).toContain("inaktiv");
      expect(shopErrorHint("Auth Error failed: x")).toContain("Verbindung");
      expect(shopErrorHint("something else")).toBeUndefined();
    });
  });

  describe("router integration", () => {
    it("registers shop actions in category shop with handler shop", () => {
      for (const action of ["shop-status", "shop-statistics", "shop-push-article", "shop-sync-stock", "shop-import-order"]) {
        const entry = ACTION_MAP.get(action);
        expect(entry, action).toBeDefined();
        expect(entry!.category).toBe("shop");
        expect(entry!.handler).toBe("shop");
        expect(entry!.toolName).toBe(`openxe-${action}`);
      }
    });

    it("dispatches router action to the shop handler", async () => {
      mockClient.post.mockResolvedValue({ data: { success: true } });
      const result = await handleRouter(
        { action: "shop-push-article", params: { articlenumber: "1000004" } },
        client()
      );
      expect(result.isError).toBeUndefined();
      expect(mockClient.post).toHaveBeenCalledWith("/shopimport/articletoshop/MTAwMDAwNA==", {});
    });

    it("router turns a validation error into an isError correction message", async () => {
      const result = await handleRouter({ action: "shop-sync-stock", params: {} }, client());
      expect(result.isError).toBe(true);
      expect(mockClient.post).not.toHaveBeenCalled();
    });

    it("readonly scope keeps read shop actions and drops write actions", () => {
      expect(READONLY_ACTIONS).toContain("shop-status");
      expect(READONLY_ACTIONS).toContain("shop-statistics");
      const policy = buildAccessPolicy({ mode: "router", scopes: ["readonly"] });
      expect(policy.isActionAllowed("shop-status")).toBe(true);
      expect(policy.isActionAllowed("shop-push-article")).toBe(false);
      expect(policy.isToolAllowed("openxe-shop-statistics")).toBe(true);
    });
  });
});
