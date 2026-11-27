import { describe, it, expect } from "vitest";
import { z } from "zod";
import { formatZodErrorResult } from "../../src/utils/zod-error.js";

function failParse(schema: z.ZodTypeAny, value: unknown): z.ZodError {
  const parsed = schema.safeParse(value);
  if (parsed.success) throw new Error("expected parse failure");
  return parsed.error;
}

describe("formatZodErrorResult", () => {
  it("returns an isError tool result listing each invalid field with its path", () => {
    const schema = z.object({ typ: z.string(), name: z.string() });
    const error = failParse(schema, { typ: { de: "x" }, name: 5 });

    const result = formatZodErrorResult("create-address", error);

    expect(result.isError).toBe(true);
    const text = result.content[0].text;
    expect(text).toContain('Invalid parameters for "create-address"');
    expect(text).toContain("- typ:");
    expect(text).toContain("- name:");
    expect(text).toContain("Expected string");
  });

  it("includes correction guidance against object-wrapped and null values", () => {
    const schema = z.object({ name: z.string() });
    const error = failParse(schema, { name: { de: "x" } });

    const text = formatZodErrorResult("create-address", error).content[0].text;

    expect(text).toContain("plain value");
    expect(text).toContain("Never wrap values in objects");
    expect(text).toContain("null");
  });

  it("caps the issue list and reports the number of omitted issues", () => {
    const shape: Record<string, z.ZodTypeAny> = {};
    const value: Record<string, unknown> = {};
    for (let i = 0; i < 20; i++) {
      shape[`feld${i}`] = z.string();
      value[`feld${i}`] = i;
    }
    const error = failParse(z.object(shape), value);

    const text = formatZodErrorResult("create-address", error).content[0].text;

    expect(text).toContain("5 more issue");
  });

  it("labels root-level issues as (root)", () => {
    const error = failParse(z.object({ a: z.string() }), "not-an-object");

    const text = formatZodErrorResult("openxe", error).content[0].text;

    expect(text).toContain("- (root):");
  });
});
