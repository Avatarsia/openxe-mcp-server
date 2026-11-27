import { z } from "zod";

interface ToolResult {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

const MAX_ISSUES = 15;

/**
 * Convert a ZodError into a model-facing correction message. Without this,
 * validation errors bubble up to the MCP SDK and reach the calling LLM as a
 * raw JSON-RPC -32603 protocol error (just the Zod issues array) — no
 * guidance, so small local LLMs retry with the same wrong shape.
 */
export function formatZodErrorResult(
  context: string,
  error: z.ZodError
): ToolResult {
  const issues = error.issues.slice(0, MAX_ISSUES).map((issue) => {
    const path = issue.path.length > 0 ? issue.path.join(".") : "(root)";
    return `- ${path}: ${issue.message}`;
  });
  const omitted = error.issues.length - MAX_ISSUES;
  if (omitted > 0) {
    issues.push(`- ... ${omitted} more issue${omitted === 1 ? "" : "s"}`);
  }
  const text = [
    `Invalid parameters for "${context}". Nothing was executed.`,
    ...issues,
    "",
    "How to fix and retry:",
    '- Pass each field as a plain value of the expected type: strings as "text", numbers as 123.',
    '- Never wrap values in objects: {"name": {"de": "X", "en": ""}} is WRONG — send {"name": "X"}.',
    '- Omit optional fields entirely instead of sending null, "" or "-".',
  ].join("\n");
  return { content: [{ type: "text", text }], isError: true };
}
