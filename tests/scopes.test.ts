import { describe, it, expect, vi, beforeEach } from "vitest";
import { buildAccessPolicy, normalizeActionName } from "../src/scopes.js";
import { parseConfig } from "../src/config.js";
import { handleDiscover, handleRouter, resetDiscoverCallLog } from "../src/tools/router.js";
import { OpenXEClient } from "../src/client/openxe-client.js";

describe("Scopes & AccessPolicy", () => {
  beforeEach(() => {
    resetDiscoverCallLog();
  });

  it("parses OPENXE_SCOPES, OPENXE_ALLOWED_ACTIONS, and OPENXE_DUMMY_ARTICLES in config", () => {
    const res = parseConfig(
      {
        OPENXE_URL: "http://127.0.0.1",
        OPENXE_USERNAME: "mcp-artikel",
        OPENXE_PASSWORD: "secret",
        OPENXE_SCOPES: "articles, reports",
        OPENXE_ALLOWED_ACTIONS: "openxe-create-article, edit-article",
        OPENXE_DUMMY_ARTICLES: "100000, DUMMY",
      },
      { warn: false }
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.config.scopes).toEqual(["articles", "reports"]);
      expect(res.config.allowedActions).toEqual(["create-article", "edit-article"]);
      expect(res.config.dummyArticles).toEqual(["100000", "DUMMY"]);
    }
  });

  it("rejects unknown scope names in config", () => {
    const res = parseConfig(
      {
        OPENXE_URL: "http://127.0.0.1",
        OPENXE_USERNAME: "u",
        OPENXE_PASSWORD: "p",
        OPENXE_SCOPES: "nonexistent-scope",
      },
      { warn: false }
    );
    expect(res.ok).toBe(false);
  });

  it("is unrestricted and allows openxe-setup when no scope/allowlist is set", () => {
    const policy = buildAccessPolicy({ mode: "router" });
    expect(policy.isRestricted).toBe(false);
    expect(policy.allowSetupTool).toBe(true);
    expect(policy.isActionAllowed("create-invoice")).toBe(true);
    expect(policy.isToolAllowed("openxe-setup")).toBe(true);
    expect(policy.isResourceAllowed("openxe://adressen")).toBe(true);
  });

  it("restricts 'articles' scope strictly to article maintenance and disables openxe-setup", () => {
    const policy = buildAccessPolicy({ mode: "full", scopes: ["articles"] });
    expect(policy.isRestricted).toBe(true);
    expect(policy.allowSetupTool).toBe(false);

    // Allowed article/category/property/file actions
    for (const allowed of [
      "list-articles",
      "get-article",
      "create-article",
      "edit-article",
      "edit-article-price",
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
      "list-files",
      "upload-file",
    ]) {
      expect(policy.isActionAllowed(allowed)).toBe(true);
    }

    // Blocked actions (sales, crm, procurement, setup, shop push)
    for (const blocked of [
      "create-order",
      "create-invoice",
      "create-address",
      "list-addresses",
      "create-purchase-order",
      "clock-action",
      "delete-draft-invoice",
    ]) {
      expect(policy.isActionAllowed(blocked)).toBe(false);
    }
    expect(policy.isToolAllowed("openxe-setup")).toBe(false);
    expect(policy.isToolAllowed("openxe-create-order")).toBe(false);
    expect(policy.isToolAllowed("openxe-create-article")).toBe(true);

    // Upload restricted to artikel only
    expect(policy.allowedUploadObjektTypes?.has("artikel")).toBe(true);
    expect(policy.allowedUploadObjektTypes?.has("auftrag")).toBe(false);
    expect(policy.allowedUploadObjektTypes?.has("adresse")).toBe(false);

    // Resources restricted to artikel*, artikelkategorien*, eigenschaften*, dateien*
    expect(policy.isResourceAllowed("openxe://artikel/42")).toBe(true);
    expect(policy.isResourceAllowed("openxe://artikelkategorien")).toBe(true);
    expect(policy.isResourceAllowed("openxe://dateien")).toBe(true);
    expect(policy.isResourceAllowed("openxe://adressen")).toBe(false);
    expect(policy.isResourceAllowed("openxe://belege/rechnungen")).toBe(false);
  });

  it("intersects scopes and explicit allowedActions when both are provided", () => {
    const policy = buildAccessPolicy({
      mode: "router",
      scopes: ["articles"],
      allowedActions: ["list-articles", "create-article", "create-order"],
    });
    expect(policy.isActionAllowed("list-articles")).toBe(true);
    expect(policy.isActionAllowed("create-article")).toBe(true);
    expect(policy.isActionAllowed("edit-article")).toBe(false);
    expect(policy.isActionAllowed("create-order")).toBe(false);
  });

  it("filters handleDiscover and hard-blocks disallowed actions & upload objekt_typ in handleRouter", async () => {
    const policy = buildAccessPolicy({ mode: "router", scopes: ["articles"] });
    const discover = handleDiscover({}, "test-sess", policy);
    const text = discover.content[0].text;

    expect(text).toContain("Aktiver Zugriffs-Scope");
    expect(text).toContain("create-article");
    expect(text).toContain("edit-article");
    expect(text).not.toContain("create-order");
    expect(text).not.toContain("=== Belege ===");

    const mockClient = {
      get: vi.fn(),
      post: vi.fn(),
      put: vi.fn(),
      delete: vi.fn(),
      legacyPost: vi.fn(),
      postForm: vi.fn(),
    } as unknown as OpenXEClient;

    // Out-of-scope action blocked before calling OpenXE
    const blocked = await handleRouter(
      { action: "create-order", params: { adresse: 1, positionen: [] } },
      mockClient,
      policy
    );
    expect(blocked.isError).toBe(true);
    expect(blocked.content[0].text).toContain("Blockiert");

    // upload-file to non-artikel blocked in articles scope
    const blockedUpload = await handleRouter(
      {
        action: "upload-file",
        params: {
          dateiname: "test.pdf",
          titel: "Test",
          file_content: "AAAA",
          objekt_typ: "auftrag",
          objekt_id: "1",
        },
      },
      mockClient,
      policy
    );
    expect(blockedUpload.isError).toBe(true);
    expect(blockedUpload.content[0].text).toContain("objekt_typ");
    expect(mockClient.postForm).not.toHaveBeenCalled();

    // upload-file to artikel succeeds
    (mockClient.postForm as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ data: { id: 5 } });
    const okUpload = await handleRouter(
      {
        action: "upload-file",
        params: {
          dateiname: "produkt.png",
          titel: "Produktbild",
          file_content: "AAAA",
          objekt_typ: "artikel",
          objekt_id: "647",
        },
      },
      mockClient,
      policy
    );
    expect(okUpload.isError).toBeUndefined();
    expect(mockClient.postForm).toHaveBeenCalled();
  });

  it("normalizes openxe- prefixed action names", () => {
    expect(normalizeActionName("openxe-create-article")).toBe("create-article");
    expect(normalizeActionName("openxe-list-shipping-methods")).toBe("list-shipping");
  });
});
