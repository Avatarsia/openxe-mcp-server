import { describe, it, expect, vi, beforeEach } from "vitest";
import { OpenXEClient, OpenXEApiError } from "../../src/client/openxe-client.js";
import {
  handleAddressTool,
  normalizeAddressFields,
  ADDRESS_TOOL_DEFINITIONS,
} from "../../src/tools/address-tools.js";

describe("Address Tools", () => {
  let mockClient: {
    legacyPost: ReturnType<typeof vi.fn>;
    post: ReturnType<typeof vi.fn>;
    put: ReturnType<typeof vi.fn>;
    delete: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    mockClient = {
      legacyPost: vi.fn(),
      post: vi.fn(),
      put: vi.fn(),
      delete: vi.fn(),
    };
  });

  it("defines all address tools", () => {
    const names = ADDRESS_TOOL_DEFINITIONS.map((t) => t.name);
    expect(names).toContain("openxe-create-address");
    expect(names).toContain("openxe-edit-address");
    expect(names).toContain("openxe-create-delivery-address");
    expect(names).toContain("openxe-edit-delivery-address");
    expect(names).toContain("openxe-delete-delivery-address");
  });

  it("creates address via Legacy API", async () => {
    mockClient.legacyPost.mockResolvedValue({
      success: true,
      data: { id: 42 },
    });

    const result = await handleAddressTool(
      "openxe-create-address",
      { typ: "firma", name: "Acme GmbH", email: "info@acme.de" },
      mockClient as unknown as OpenXEClient
    );

    expect(mockClient.legacyPost).toHaveBeenCalledWith("AdresseCreate", {
      typ: "firma",
      name: "Acme GmbH",
      email: "info@acme.de",
      kundennummer: "NEU",
    });
    expect(result.content[0].text).toContain("42");
  });

  it("forces kundennummer/lieferantennummer to 'NEU' even if the caller supplies one", async () => {
    // The ERP owns number assignment — any manual value from the LLM must
    // be dropped to avoid duplicate-key conflicts and broken reporting.
    mockClient.legacyPost.mockResolvedValue({ success: true, data: { id: 99 } });

    await handleAddressTool(
      "openxe-create-address",
      {
        typ: "firma",
        name: "Supplier AG",
        rolle: "Lieferant",
        kundennummer: "K-HIJACKED-12345",
        lieferantennummer: "L-HIJACKED-999",
      },
      mockClient as unknown as OpenXEClient
    );

    const [, payload] = mockClient.legacyPost.mock.calls[0];
    expect(payload.kundennummer).toBe("NEU");
    expect(payload.lieferantennummer).toBe("NEU");
    // 'rolle' is stripped because it is a virtual field
    expect(payload.rolle).toBeUndefined();
  });

  it("edits address via REST v1 PUT first", async () => {
    mockClient.put.mockResolvedValue({
      data: { id: 42, email: "new@acme.de" },
    });

    const result = await handleAddressTool(
      "openxe-edit-address",
      { id: 42, email: "new@acme.de" },
      mockClient as unknown as OpenXEClient
    );

    expect(mockClient.put).toHaveBeenCalledWith("/v1/adressen/42", {
      email: "new@acme.de",
    });
    expect(mockClient.legacyPost).not.toHaveBeenCalled();
    expect(result.content[0].text).toContain("REST v1 PUT");
  });

  it("falls back to Legacy API when REST v1 PUT fails", async () => {
    mockClient.put.mockRejectedValue(
      new OpenXEApiError(7499, 500, "Internal Server Error")
    );
    mockClient.legacyPost.mockResolvedValue({
      success: true,
      data: { id: 42 },
    });

    const result = await handleAddressTool(
      "openxe-edit-address",
      { id: 42, email: "new@acme.de" },
      mockClient as unknown as OpenXEClient
    );

    expect(mockClient.put).toHaveBeenCalledWith("/v1/adressen/42", {
      email: "new@acme.de",
    });
    expect(mockClient.legacyPost).toHaveBeenCalledWith("AdresseEdit", {
      adresse: { id: 42, email: "new@acme.de" },
    });
    expect(result.content[0].text).toContain("Legacy API");
    expect(result.content[0].text).toContain("fallback");
  });

  it("creates delivery address via REST v1", async () => {
    mockClient.post.mockResolvedValue({
      data: { id: 7, name: "Warehouse Berlin", adresse: 42 },
    });

    const result = await handleAddressTool(
      "openxe-create-delivery-address",
      { name: "Warehouse Berlin", adresse: 42, land: "DE" },
      mockClient as unknown as OpenXEClient
    );

    expect(mockClient.post).toHaveBeenCalledWith("/v1/lieferadressen", {
      name: "Warehouse Berlin",
      adresse: 42,
      land: "DE",
    });
  });

  it("edits delivery address via REST v1", async () => {
    mockClient.put.mockResolvedValue({
      data: { id: 7, name: "Warehouse Munich" },
    });

    const result = await handleAddressTool(
      "openxe-edit-delivery-address",
      { id: 7, name: "Warehouse Munich" },
      mockClient as unknown as OpenXEClient
    );

    expect(mockClient.put).toHaveBeenCalledWith("/v1/lieferadressen/7", {
      name: "Warehouse Munich",
    });
  });

  it("deletes delivery address via REST v1", async () => {
    mockClient.delete.mockResolvedValue(undefined);

    const result = await handleAddressTool(
      "openxe-delete-delivery-address",
      { id: 7 },
      mockClient as unknown as OpenXEClient
    );

    expect(mockClient.delete).toHaveBeenCalledWith("/v1/lieferadressen/7");
  });

  describe("LLM value normalization (create-address)", () => {
    it("unwraps {de, en} object values to plain strings, preferring de", async () => {
      mockClient.legacyPost.mockResolvedValue({ success: true, data: { id: 43 } });

      await handleAddressTool(
        "openxe-create-address",
        {
          typ: { de: "Privatkunde", en: "Private customer" },
          name: { de: "Jim Presting", en: "" },
          email: { de: "jim.presting@gmail.com", en: "jim.presting@gmail.com" },
          strasse: { de: "Erhard-Grözinger Straße 64", en: "" },
          plz: { de: "89134", en: "89134" },
          ort: { de: "Blaustein", en: "Blaustein" },
          land: { de: "DE", en: "DE" },
        },
        mockClient as unknown as OpenXEClient
      );

      const [, payload] = mockClient.legacyPost.mock.calls[0];
      expect(payload.typ).toBe("Privatkunde");
      expect(payload.name).toBe("Jim Presting");
      expect(payload.email).toBe("jim.presting@gmail.com");
      expect(payload.strasse).toBe("Erhard-Grözinger Straße 64");
      expect(payload.plz).toBe("89134");
      expect(payload.ort).toBe("Blaustein");
      expect(payload.land).toBe("DE");
    });

    it("falls back to the first non-empty value when de is empty", async () => {
      mockClient.legacyPost.mockResolvedValue({ success: true, data: { id: 44 } });

      await handleAddressTool(
        "openxe-create-address",
        { typ: "firma", name: { de: "", en: "Fallback Ltd" } },
        mockClient as unknown as OpenXEClient
      );

      const [, payload] = mockClient.legacyPost.mock.calls[0];
      expect(payload.name).toBe("Fallback Ltd");
    });

    it("drops null values instead of failing validation", async () => {
      mockClient.legacyPost.mockResolvedValue({ success: true, data: { id: 45 } });

      await handleAddressTool(
        "openxe-create-address",
        { typ: "herr", name: "Presting", telefon: null },
        mockClient as unknown as OpenXEClient
      );

      const [, payload] = mockClient.legacyPost.mock.calls[0];
      expect("telefon" in payload).toBe(false);
    });

    it("drops '-' placeholder values (also inside {de, en} wrappers)", async () => {
      mockClient.legacyPost.mockResolvedValue({ success: true, data: { id: 46 } });

      await handleAddressTool(
        "openxe-create-address",
        { typ: "herr", name: "Presting", telefon: { de: "-", en: "-" }, mobil: "-" },
        mockClient as unknown as OpenXEClient
      );

      const [, payload] = mockClient.legacyPost.mock.calls[0];
      expect("telefon" in payload).toBe(false);
      expect("mobil" in payload).toBe(false);
    });

    it("drops all-empty object wrappers on optional fields", async () => {
      mockClient.legacyPost.mockResolvedValue({ success: true, data: { id: 47 } });

      await handleAddressTool(
        "openxe-create-address",
        { typ: "herr", name: "Presting", telefon: { de: "", en: "" } },
        mockClient as unknown as OpenXEClient
      );

      const [, payload] = mockClient.legacyPost.mock.calls[0];
      expect("telefon" in payload).toBe(false);
    });
  });

  describe("normalizeAddressFields value normalization", () => {
    it("leaves plain strings and numbers untouched", () => {
      const out = normalizeAddressFields({ name: "X", projekt: 5 });
      expect(out).toEqual({ name: "X", projekt: 5 });
    });

    it("leaves objects with non-string values for Zod to reject", () => {
      const out = normalizeAddressFields({ name: { foo: 5 } });
      expect(out.name).toEqual({ foo: 5 });
    });

    it("still unwraps nested bankverbindung objects into flat fields", () => {
      const out = normalizeAddressFields({
        name: "X",
        bankverbindung: { iban: "DE02120300000000202051", bic: "BYLADEM1001" },
      });
      expect(out.iban).toBe("DE02120300000000202051");
      expect(out.swift).toBe("BYLADEM1001");
      expect("bankverbindung" in out).toBe(false);
    });
  });
});
