import { describe, it, expect, vi } from "vitest";
import { OpenXEClient, OpenXEApiError } from "../../src/client/openxe-client.js";
import { ARTICLE_TOOL_DEFINITIONS, handleArticleTool } from "../../src/tools/article-tools.js";
import { handleRouter } from "../../src/tools/router.js";
import { buildAccessPolicy } from "../../src/scopes.js";

const action = "edit-sales-price-validity";
const tool = `openxe-${action}`;
function clientStub() {
  return { put: vi.fn().mockResolvedValue({ data: { data: { id: 42, gueltig_bis: null } } }), legacyPost: vi.fn(), postForm: vi.fn() };
}

describe("sales price validity", () => {
  it("publishes an optional end date with default null and a required price ID", () => {
    const definition = ARTICLE_TOOL_DEFINITIONS.find((entry) => entry.name === tool);
    expect(definition).toBeDefined();
    expect(definition!.inputSchema.required).toEqual(["id"]);
    expect(definition!.inputSchema.properties).toHaveProperty("gueltig_bis.default", null);
  });

  it.each([null, "1000-01-01", "9999-12-31", "2000-02-29", "2020-01-01"])("sends only the end date %s to the dedicated REST path", async (date) => {
    const client = clientStub();
    const result = await handleArticleTool(tool, { id: 42, gueltig_bis: date, preis: 99 }, client as unknown as OpenXEClient);
    expect(result.isError).not.toBe(true);
    expect(client.put).toHaveBeenCalledExactlyOnceWith("/v1/verkaufspreise/42/gueltigkeit", { gueltig_bis: date });
    expect(JSON.parse(result.content[0].text)).toEqual({ data: { id: 42, gueltig_bis: null } });
    expect(client.legacyPost).not.toHaveBeenCalled();
    expect(client.postForm).not.toHaveBeenCalled();
  });

  it("sends null when the end date is omitted through the router", async () => {
    const client = clientStub();
    const result = await handleRouter({ action, params: { id: 42 } }, client as unknown as OpenXEClient);
    expect(result.isError).not.toBe(true);
    expect(client.put).toHaveBeenCalledExactlyOnceWith("/v1/verkaufspreise/42/gueltigkeit", { gueltig_bis: null });
  });

  it.each(["", "0000-00-00", "0999-12-31", "10000-01-01", "2026-02-29", "1900-02-29", "2026-04-31", "2026-1-01", "2026-01-01\n", "2026-01-01T00:00:00Z", 20260101])("rejects invalid end date %s without writing", async (date) => {
    const client = clientStub();
    const result = await handleRouter({ action, params: { id: 42, gueltig_bis: date } }, client as unknown as OpenXEClient);
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("gueltig_bis");
    expect(client.put).not.toHaveBeenCalled();
  });

  it.each([undefined, 0, -1, 1.5, "../42", true, "42", [[1]], 2147483648])("rejects invalid price ID %s", async (id) => {
    const client = clientStub();
    const result = await handleRouter({ action, params: { id, gueltig_bis: null } }, client as unknown as OpenXEClient);
    expect(result.isError).toBe(true);
    expect(client.put).not.toHaveBeenCalled();
  });

  it.each([404, 422, 500])("propagates API failure %s without legacy fallback", async (status) => {
    const client = clientStub();
    const error = new OpenXEApiError(1, status, "Rejected");
    client.put.mockRejectedValueOnce(error);
    await expect(handleArticleTool(tool, { id: 42, gueltig_bis: null }, client as unknown as OpenXEClient)).rejects.toBe(error);
    expect(client.legacyPost).not.toHaveBeenCalled();
    expect(client.postForm).not.toHaveBeenCalled();
  });

  it("propagates transport failures without retrying via legacy imports", async () => {
    const client = clientStub();
    const error = new Error("Connection failed");
    client.put.mockRejectedValueOnce(error);
    await expect(handleArticleTool(tool, { id: 42, gueltig_bis: null }, client as unknown as OpenXEClient)).rejects.toBe(error);
    expect(client.put).toHaveBeenCalledOnce();
    expect(client.legacyPost).not.toHaveBeenCalled();
    expect(client.postForm).not.toHaveBeenCalled();
  });

  it("routes writes through articles scope and blocks readonly and other scopes", async () => {
    const client = clientStub();
    for (const options of [{ mode: "readonly" as const, scopes: ["articles" as const] }, { mode: "router" as const, scopes: ["reports" as const] }]) {
      const policy = buildAccessPolicy(options);
      expect(policy.isToolAllowed(tool)).toBe(false);
      expect((await handleRouter({ action, params: { id: 42, gueltig_bis: null } }, client as unknown as OpenXEClient, policy)).isError).toBe(true);
    }
    expect(client.put).not.toHaveBeenCalled();
    const policy = buildAccessPolicy({ mode: "router", scopes: ["articles"] });
    expect(policy.isToolAllowed(tool)).toBe(true);
    expect((await handleRouter({ action, params: { id: 42, gueltig_bis: null } }, client as unknown as OpenXEClient, policy)).isError).not.toBe(true);
    expect(client.put).toHaveBeenCalledOnce();
  });
});
