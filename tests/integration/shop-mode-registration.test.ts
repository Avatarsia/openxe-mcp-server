import { describe, it, expect } from "vitest";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

/**
 * Boots the real server (src/index.ts via tsx) per mode and checks which
 * shop tools ListTools exposes. cwd is the OS temp dir so the project `.env`
 * (production credentials) is NOT loaded; OPENXE_URL points at a closed
 * port, ListTools and the readonly block need no network.
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const TSX_CLI = path.join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");
const ENTRY = path.join(ROOT, "src", "index.ts");

async function withServer<T>(mode: string, fn: (client: Client) => Promise<T>): Promise<T> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !k.startsWith("OPENXE_")) env[k] = v;
  }
  Object.assign(env, {
    OPENXE_URL: "http://127.0.0.1:9",
    OPENXE_USERNAME: "test",
    OPENXE_PASSWORD: "test",
    OPENXE_ALLOW_HTTP: "1",
    OPENXE_API_PATH: "/api/index.php",
    OPENXE_MODE: mode,
  });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [TSX_CLI, ENTRY],
    cwd: os.tmpdir(),
    env,
    stderr: "ignore",
  });
  const client = new Client({ name: "shop-mode-test", version: "0.0.0" });
  await client.connect(transport);
  try {
    return await fn(client);
  } finally {
    await client.close();
  }
}

const SHOP_WRITE = ["openxe-shop-push-article", "openxe-shop-sync-stock", "openxe-shop-import-order"];
const SHOP_READ = ["openxe-shop-status", "openxe-shop-statistics"];

describe("shop tool registration per mode", () => {
  it("full mode lists all shop tools", async () => {
    const names = await withServer("full", async (c) => (await c.listTools()).tools.map((t) => t.name));
    for (const n of [...SHOP_READ, ...SHOP_WRITE]) expect(names).toContain(n);
  }, 30000);

  it("readonly mode lists only read shop tools and blocks write calls", async () => {
    await withServer("readonly", async (c) => {
      const names = (await c.listTools()).tools.map((t) => t.name);
      for (const n of SHOP_READ) expect(names).toContain(n);
      for (const n of SHOP_WRITE) expect(names).not.toContain(n);

      const res = (await c.callTool({ name: "openxe-shop-push-article", arguments: { articlenumber: "1" } })) as {
        isError?: boolean;
        content: Array<{ text: string }>;
      };
      expect(res.isError).toBe(true);
      expect(res.content[0].text).toContain("read-only");
    });
  }, 30000);

  it("router mode exposes only the router tools (shop actions via openxe)", async () => {
    const names = await withServer("router", async (c) => (await c.listTools()).tools.map((t) => t.name));
    expect(names).toContain("openxe");
    for (const n of [...SHOP_READ, ...SHOP_WRITE]) expect(names).not.toContain(n);
  }, 30000);
});
