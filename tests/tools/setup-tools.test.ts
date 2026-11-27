import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleSetupTool, SETUP_TOOL_DEFINITION, type SetupContext } from "../../src/tools/setup-tools.js";
import type { OpenXEConfig } from "../../src/config.js";

const DIGEST_CHALLENGE = 'Digest realm="OpenXE", qop="auth", nonce="abc123", opaque="op"';

/**
 * Mock fetch that emulates the OpenXE Digest handshake:
 * - requests without an Authorization header get a 401 + Digest challenge
 *   (used by both API-path detection and the client's challenge step),
 * - authenticated requests succeed (200 JSON) or fail (401) based on validCreds.
 */
function makeFetch(opts: { validCreds?: boolean; unreachable?: boolean }) {
  const calls: string[] = [];
  const fn = (async (url: unknown, init: { headers?: Record<string, string> } = {}) => {
    calls.push(String(url));
    if (opts.unreachable) throw new TypeError("fetch failed");
    const headers = init.headers ?? {};
    const hasAuth = !!(headers.Authorization || headers.authorization);
    if (!hasAuth) {
      return new Response("", { status: 401, headers: { "www-authenticate": DIGEST_CHALLENGE } });
    }
    if (opts.validCreds) {
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ error: { code: 7411, http_code: 401, message: "auth failed" } }), {
      status: 401,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof globalThis.fetch;
  return { fn, calls };
}

const CONFIG: OpenXEConfig = {
  baseUrl: "http://10.20.0.40",
  apiPath: null,
  username: "api-user",
  password: "secret123",
  timeout: 5000,
  mode: "router",
};

describe("openxe-setup tool definition", () => {
  it("is named openxe-setup with a description and schema", () => {
    expect(SETUP_TOOL_DEFINITION.name).toBe("openxe-setup");
    expect(SETUP_TOOL_DEFINITION.description).toBeTruthy();
    expect(typeof SETUP_TOOL_DEFINITION.inputSchema).toBe("object");
  });
});

describe("handleSetupTool", () => {
  let dir: string;
  let envPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "openxe-setup-"));
    envPath = join(dir, ".env");
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function ctx(overrides: Partial<SetupContext> = {}): SetupContext {
    return {
      config: CONFIG,
      setupMode: false,
      envPath,
      env: {} as NodeJS.ProcessEnv,
      ...overrides,
    };
  }

  describe("status", () => {
    it("masks the password and reports config + write flag", async () => {
      const res = await handleSetupTool(
        { action: "status" },
        ctx({ env: { OPENXE_ALLOW_SETUP_WRITE: "1" } as NodeJS.ProcessEnv })
      );
      const report = JSON.parse(res.content[0].text);
      expect(report.setupMode).toBe(false);
      expect(report.url).toBe("http://10.20.0.40");
      expect(report.username).toBe("api-user");
      expect(report.password).toBe("set");
      expect(report.writeEnabled).toBe(true);
      expect(res.content[0].text).not.toContain("secret123");
    });

    it("reports setup mode when config is null", async () => {
      const res = await handleSetupTool(
        { action: "status" },
        ctx({ config: null, setupMode: true, setupErrors: ["OPENXE_URL: required"] })
      );
      const report = JSON.parse(res.content[0].text);
      expect(report.setupMode).toBe(true);
      expect(report.password).toBe("not set");
      expect(report.configErrors).toContain("OPENXE_URL: required");
      expect(report.writeEnabled).toBe(false);
    });
  });

  describe("guide", () => {
    it("returns non-error instructions", async () => {
      const res = await handleSetupTool({ action: "guide" }, ctx());
      expect(res.isError).toBeFalsy();
      expect(res.content[0].text).toMatch(/Einrichtung/);
    });
  });

  describe("test", () => {
    it("reports success and the auto-detected path for valid credentials", async () => {
      const { fn } = makeFetch({ validCreds: true });
      const res = await handleSetupTool({ action: "test" }, ctx({ fetchFn: fn }));
      expect(res.isError).toBeFalsy();
      expect(res.content[0].text).toContain("Verbindung OK");
      expect(res.content[0].text).toContain("/api/index.php");
      expect(res.content[0].text).toContain("auto-erkannt");
    });

    it("reports an auth failure for wrong credentials", async () => {
      const { fn } = makeFetch({ validCreds: false });
      const res = await handleSetupTool({ action: "test" }, ctx({ fetchFn: fn }));
      expect(res.isError).toBe(true);
      expect(res.content[0].text).toMatch(/Authentifizierung fehlgeschlagen/);
    });

    it("reports a detection failure when the server is unreachable", async () => {
      const { fn } = makeFetch({ unreachable: true });
      const res = await handleSetupTool({ action: "test" }, ctx({ fetchFn: fn }));
      expect(res.isError).toBe(true);
      expect(res.content[0].text).toMatch(/API-Pfad-Erkennung fehlgeschlagen/);
    });

    it("skips auto-detection when an explicit apiPath is given", async () => {
      const { fn, calls } = makeFetch({ validCreds: true });
      const res = await handleSetupTool(
        { action: "test", params: { apiPath: "/custom/api" } },
        ctx({ fetchFn: fn })
      );
      expect(res.isError).toBeFalsy();
      expect(res.content[0].text).toContain("(explizit)");
      // No request ever hit the auto-detection candidates.
      expect(calls.every((u) => u.includes("/custom/api"))).toBe(true);
      expect(calls.some((u) => u.includes("/index.php"))).toBe(false);
    });

    it("never echoes the password", async () => {
      const { fn } = makeFetch({ validCreds: true });
      const res = await handleSetupTool(
        { action: "test", params: { url: "http://10.20.0.40", username: "u", password: "topsecret" } },
        ctx({ config: null, setupMode: true, fetchFn: fn })
      );
      expect(res.content[0].text).not.toContain("topsecret");
    });
  });

  describe("configure", () => {
    it("blocks writing when OPENXE_ALLOW_SETUP_WRITE is not set", async () => {
      const { fn } = makeFetch({ validCreds: true });
      const res = await handleSetupTool(
        { action: "configure", params: { url: "http://10.20.0.40", username: "u", password: "p" } },
        ctx({ config: null, setupMode: true, fetchFn: fn, env: {} as NodeJS.ProcessEnv })
      );
      expect(res.isError).toBe(true);
      expect(res.content[0].text).toMatch(/Schreiben deaktiviert/);
      expect(existsSync(envPath)).toBe(false);
    });

    it("does not write when the connection test fails", async () => {
      const { fn } = makeFetch({ validCreds: false });
      const res = await handleSetupTool(
        { action: "configure", params: { url: "http://10.20.0.40", username: "u", password: "wrong" } },
        ctx({ config: null, setupMode: true, fetchFn: fn, env: { OPENXE_ALLOW_SETUP_WRITE: "1" } as NodeJS.ProcessEnv })
      );
      expect(res.isError).toBe(true);
      expect(res.content[0].text).toMatch(/Test fehlgeschlagen/);
      expect(existsSync(envPath)).toBe(false);
    });

    it("writes .env after a successful test and masks the password in the response", async () => {
      const { fn } = makeFetch({ validCreds: true });
      const res = await handleSetupTool(
        { action: "configure", params: { url: "http://10.20.0.40", username: "api-user", password: "secret123", mode: "router" } },
        ctx({ config: null, setupMode: true, fetchFn: fn, env: { OPENXE_ALLOW_SETUP_WRITE: "1" } as NodeJS.ProcessEnv })
      );
      expect(res.isError).toBeFalsy();
      expect(res.content[0].text).toContain('"OPENXE_PASSWORD":"***"');
      expect(res.content[0].text).not.toContain("secret123");
      expect(res.content[0].text).toMatch(/Force restart/);

      const written = readFileSync(envPath, "utf8");
      expect(written).toContain("OPENXE_URL=http://10.20.0.40");
      expect(written).toContain("OPENXE_USERNAME=api-user");
      expect(written).toContain("OPENXE_PASSWORD=secret123");
      expect(written).toContain("OPENXE_MODE=router");
    });

    it("writes without testing when force:true (even if unreachable)", async () => {
      const { fn } = makeFetch({ unreachable: true });
      const res = await handleSetupTool(
        { action: "configure", params: { url: "http://10.20.0.40", username: "u", password: "p", force: true } },
        ctx({ config: null, setupMode: true, fetchFn: fn, env: { OPENXE_ALLOW_SETUP_WRITE: "1" } as NodeJS.ProcessEnv })
      );
      expect(res.isError).toBeFalsy();
      expect(res.content[0].text).toMatch(/Test uebersprungen via force/);
      expect(existsSync(envPath)).toBe(true);
    });

    it("rejects when no writable fields are supplied", async () => {
      const res = await handleSetupTool(
        { action: "configure", params: { force: true } },
        ctx({ fetchFn: makeFetch({ validCreds: true }).fn, env: { OPENXE_ALLOW_SETUP_WRITE: "1" } as NodeJS.ProcessEnv })
      );
      expect(res.isError).toBe(true);
      expect(res.content[0].text).toMatch(/Keine Felder/);
    });
  });
});
