import { describe, it, expect, afterEach } from "vitest";
import { loadConfig, loadConfigSafe, parseConfig } from "../../src/config.js";

describe("loadConfig", () => {
  const origEnv = { ...process.env };
  afterEach(() => { process.env = { ...origEnv }; });

  it("loads valid config from environment", () => {
    process.env.OPENXE_URL = "https://erp.example.com";
    process.env.OPENXE_USERNAME = "apiuser";
    process.env.OPENXE_PASSWORD = "secret123";
    delete process.env.OPENXE_API_PATH;
    const config = loadConfig();
    expect(config.baseUrl).toBe("https://erp.example.com");
    expect(config.apiPath).toBeNull();
    expect(config.username).toBe("apiuser");
    expect(config.password).toBe("secret123");
    expect(config.timeout).toBe(30000);
  });

  it("strips trailing slash from OPENXE_URL", () => {
    process.env.OPENXE_URL = "https://erp.example.com/";
    process.env.OPENXE_USERNAME = "apiuser";
    process.env.OPENXE_PASSWORD = "secret123";
    delete process.env.OPENXE_API_PATH;
    const config = loadConfig();
    expect(config.baseUrl).toBe("https://erp.example.com");
  });

  it("allows overriding API path via OPENXE_API_PATH", () => {
    process.env.OPENXE_URL = "https://erp.example.com";
    process.env.OPENXE_USERNAME = "apiuser";
    process.env.OPENXE_PASSWORD = "secret123";
    process.env.OPENXE_API_PATH = "/api";
    const config = loadConfig();
    expect(config.baseUrl).toBe("https://erp.example.com");
    expect(config.apiPath).toBe("/api");
  });

  it("returns apiPath null when OPENXE_API_PATH is unset (auto-detection)", () => {
    process.env.OPENXE_URL = "https://erp.example.com";
    process.env.OPENXE_USERNAME = "apiuser";
    process.env.OPENXE_PASSWORD = "secret123";
    delete process.env.OPENXE_API_PATH;
    const config = loadConfig();
    expect(config.apiPath).toBeNull();
  });

  it("throws on missing OPENXE_URL", () => {
    delete process.env.OPENXE_URL;
    process.env.OPENXE_USERNAME = "apiuser";
    process.env.OPENXE_PASSWORD = "secret123";
    expect(() => loadConfig()).toThrow();
  });

  it("throws on missing OPENXE_USERNAME", () => {
    process.env.OPENXE_URL = "https://erp.example.com";
    delete process.env.OPENXE_USERNAME;
    process.env.OPENXE_PASSWORD = "secret123";
    expect(() => loadConfig()).toThrow();
  });

  it("throws on missing OPENXE_PASSWORD", () => {
    process.env.OPENXE_URL = "https://erp.example.com";
    process.env.OPENXE_USERNAME = "apiuser";
    delete process.env.OPENXE_PASSWORD;
    expect(() => loadConfig()).toThrow();
  });

  it("accepts custom timeout", () => {
    process.env.OPENXE_URL = "https://erp.example.com";
    process.env.OPENXE_USERNAME = "apiuser";
    process.env.OPENXE_PASSWORD = "secret123";
    process.env.OPENXE_TIMEOUT = "60000";
    const config = loadConfig();
    expect(config.timeout).toBe(60000);
  });

  it("treats empty OPENXE_API_PATH as unset", () => {
    process.env.OPENXE_URL = "https://erp.example.com";
    process.env.OPENXE_USERNAME = "apiuser";
    process.env.OPENXE_PASSWORD = "secret123";
    process.env.OPENXE_API_PATH = "";
    const config = loadConfig();
    expect(config.apiPath).toBeNull();
  });
});

describe("parseConfig", () => {
  it("returns ok with a normalised config for valid input", () => {
    const result = parseConfig(
      { OPENXE_URL: "https://erp.example.com/", OPENXE_USERNAME: "u", OPENXE_PASSWORD: "p" },
      { warn: false }
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.config.baseUrl).toBe("https://erp.example.com");
      expect(result.config.mode).toBe("router");
      expect(result.config.apiPath).toBeNull();
    }
  });

  it("returns errors (not throw) for missing required fields", () => {
    const result = parseConfig({ OPENXE_URL: "https://x.example.com" }, { warn: false });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join("\n")).toMatch(/OPENXE_USERNAME/);
      expect(result.errors.join("\n")).toMatch(/OPENXE_PASSWORD/);
    }
  });

  it("rejects an invalid URL", () => {
    const result = parseConfig(
      { OPENXE_URL: "not-a-url", OPENXE_USERNAME: "u", OPENXE_PASSWORD: "p" },
      { warn: false }
    );
    expect(result.ok).toBe(false);
  });
});

describe("loadConfigSafe", () => {
  const origEnv = { ...process.env };
  afterEach(() => { process.env = { ...origEnv }; });

  it("returns ok:false with errors instead of throwing when creds are missing", () => {
    delete process.env.OPENXE_URL;
    delete process.env.OPENXE_USERNAME;
    delete process.env.OPENXE_PASSWORD;
    const result = loadConfigSafe();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.length).toBeGreaterThan(0);
  });

  it("returns ok:true with config when env is valid", () => {
    process.env.OPENXE_URL = "https://erp.example.com";
    process.env.OPENXE_USERNAME = "apiuser";
    process.env.OPENXE_PASSWORD = "secret123";
    const result = loadConfigSafe();
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.config.username).toBe("apiuser");
  });
});
