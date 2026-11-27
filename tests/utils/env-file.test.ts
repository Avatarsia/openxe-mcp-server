import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { upsertEnvFile } from "../../src/utils/env-file.js";

describe("upsertEnvFile", () => {
  let dir: string;
  let envPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "openxe-env-"));
    envPath = join(dir, ".env");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("creates a new file with a trailing newline", () => {
    const res = upsertEnvFile(envPath, { OPENXE_URL: "http://10.20.0.40" });
    expect(res.created).toBe(true);
    expect(res.addedKeys).toEqual(["OPENXE_URL"]);
    expect(readFileSync(envPath, "utf8")).toBe("OPENXE_URL=http://10.20.0.40\n");
  });

  it("updates an existing key in place, preserving comments, order and unrelated keys", () => {
    writeFileSync(
      envPath,
      "# comment\nOPENXE_URL=http://old\nOPENXE_USERNAME=api\n# trailing comment\n",
      "utf8"
    );
    const res = upsertEnvFile(envPath, { OPENXE_URL: "http://new" });
    expect(res.created).toBe(false);
    expect(res.updatedKeys).toEqual(["OPENXE_URL"]);
    expect(res.addedKeys).toEqual([]);
    expect(readFileSync(envPath, "utf8")).toBe(
      "# comment\nOPENXE_URL=http://new\nOPENXE_USERNAME=api\n# trailing comment\n"
    );
  });

  it("appends new keys at the end", () => {
    writeFileSync(envPath, "OPENXE_URL=http://x\n", "utf8");
    const res = upsertEnvFile(envPath, { OPENXE_MODE: "router" });
    expect(res.addedKeys).toEqual(["OPENXE_MODE"]);
    expect(readFileSync(envPath, "utf8")).toBe("OPENXE_URL=http://x\nOPENXE_MODE=router\n");
  });

  it("mixes update and add in one call", () => {
    writeFileSync(envPath, "OPENXE_URL=http://x\n", "utf8");
    const res = upsertEnvFile(envPath, { OPENXE_URL: "http://y", OPENXE_PASSWORD: "p" });
    expect(res.updatedKeys).toEqual(["OPENXE_URL"]);
    expect(res.addedKeys).toEqual(["OPENXE_PASSWORD"]);
    const out = readFileSync(envPath, "utf8");
    expect(out).toContain("OPENXE_URL=http://y\n");
    expect(out).toContain("OPENXE_PASSWORD=p\n");
  });

  it("preserves CRLF line endings", () => {
    writeFileSync(envPath, "OPENXE_URL=http://x\r\nOPENXE_USERNAME=api\r\n", "utf8");
    upsertEnvFile(envPath, { OPENXE_URL: "http://y", OPENXE_MODE: "full" });
    const out = readFileSync(envPath, "utf8");
    expect(out).toBe("OPENXE_URL=http://y\r\nOPENXE_USERNAME=api\r\nOPENXE_MODE=full\r\n");
  });

  it("quotes values that contain whitespace or special chars", () => {
    upsertEnvFile(envPath, { OPENXE_PASSWORD: "se cret#1" });
    expect(readFileSync(envPath, "utf8")).toBe('OPENXE_PASSWORD="se cret#1"\n');
  });

  it("quotes an empty value", () => {
    upsertEnvFile(envPath, { OPENXE_API_PATH: "" });
    expect(readFileSync(envPath, "utf8")).toBe('OPENXE_API_PATH=""\n');
  });

  it("escapes embedded double-quotes and backslashes", () => {
    upsertEnvFile(envPath, { OPENXE_PASSWORD: 'a"b\\c d' });
    expect(readFileSync(envPath, "utf8")).toBe('OPENXE_PASSWORD="a\\"b\\\\c d"\n');
  });

  it("is idempotent across repeated writes (no blank-line accumulation, no .tmp left)", () => {
    upsertEnvFile(envPath, { OPENXE_URL: "http://x" });
    upsertEnvFile(envPath, { OPENXE_URL: "http://x" });
    upsertEnvFile(envPath, { OPENXE_URL: "http://x" });
    expect(readFileSync(envPath, "utf8")).toBe("OPENXE_URL=http://x\n");
    expect(existsSync(envPath + ".tmp")).toBe(false);
  });

  it("does not touch a commented-out key (leaves the comment, appends a real key)", () => {
    writeFileSync(envPath, "# OPENXE_MODE=full\n", "utf8");
    upsertEnvFile(envPath, { OPENXE_MODE: "router" });
    expect(readFileSync(envPath, "utf8")).toBe("# OPENXE_MODE=full\nOPENXE_MODE=router\n");
  });
});
