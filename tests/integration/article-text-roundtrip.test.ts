import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parse } from "dotenv";
import { expect, it } from "vitest";
import { OpenXEClient } from "../../src/client/openxe-client.js";
import { parseConfig } from "../../src/config.js";

// Run explicitly against the local oxe_e2e fixture, never the configured MCP host.
function sql(statement: string): string {
  return execFileSync("docker", [
    "exec", "-i", "oxe_e2e_openxe_db", "sh", "-c",
    'MYSQL_PWD="$MARIADB_PASSWORD" exec mariadb -N -B -u "$MARIADB_USER" "$MARIADB_DATABASE"',
  ], { input: statement, encoding: "utf8" }).trim();
}

it.skipIf(!process.env.OPENXE_ARTICLE_SANDBOX_ENV)(
  "preserves article text across legacy edit and REST read with either HTML flag", async () => {
    const env = parse(readFileSync(process.env.OPENXE_ARTICLE_SANDBOX_ENV!));
    const config = parseConfig({
      OPENXE_URL: "http://127.0.0.1:18080", OPENXE_ALLOW_HTTP: "1",
      OPENXE_API_PATH: "/www/api/index.php", OPENXE_USERNAME: env.API_USER,
      OPENXE_PASSWORD: env.API_PASSWORD,
    });
    if (!config.ok) throw new Error(config.errors.join(", "));
    const client = new OpenXEClient(config.config);
    const number = "1000002";
    const id = sql("SELECT id FROM artikel WHERE nummer='1000002' AND inaktiv=1");
    expect(id).toMatch(/^\d+$/);
    const userHex = Buffer.from(env.API_USER).toString("hex");
    const account = sql(`SELECT id FROM api_account WHERE remotedomain=UNHEX('${userHex}')`);
    expect(account).toMatch(/^\d+$/);
    const flag = sql(`SELECT ishtmltransformation FROM api_account WHERE id=${account}`);
    expect(flag).toMatch(/^[01]$/);
    const fields = ["uebersicht_de", "anabregs_text"];
    const backup = fields.map(field => sql(
      `SELECT IFNULL(HEX(${field}), 'NULL') FROM artikel WHERE id=${id}`
    ));
    try {
      for (const setting of [0, 1]) {
        sql(`UPDATE api_account SET ishtmltransformation=${setting} WHERE id=${account}`);
        const text = `<p>Gr\u00fc\u00dfe \u2013 A & B &amp; O'Brien \\ ${setting}<br /><img src="a" alt="b"></p>`;
        await client.legacyPost("ArtikelEdit", { nummer: number, anabregs_text: text, uebersicht_de: text });
        const response = await client.get<{ data: Record<string, string> }>(`/v1/artikel/${id}`);
        for (const field of fields) expect(response.data.data[field]).toBe(text);
      }
    } finally {
      sql(`UPDATE api_account SET ishtmltransformation=${flag} WHERE id=${account}`);
      const assignments = fields.map((field, i) =>
        `${field}=${backup[i] === "NULL" ? "NULL" : `UNHEX('${backup[i]}')`}`);
      sql(`UPDATE artikel SET ${assignments.join(", ")} WHERE id=${id}`);
    }
  }, 60000,
);
