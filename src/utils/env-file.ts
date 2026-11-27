import { existsSync, readFileSync, writeFileSync, renameSync } from "node:fs";

export interface EnvFileResult {
  created: boolean;
  updatedKeys: string[];
  addedKeys: string[];
}

// KEY=value lines. Leading-# comment lines never match, so comments are
// preserved untouched. Whitespace around the key/`=` is tolerated.
const KEY_LINE = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/;

/**
 * Quote a value when it contains characters that a `.env` parser would treat
 * specially (whitespace, `#`, quotes, `=`, `$`) or when it is empty. Inner
 * backslashes and double-quotes are escaped.
 */
function formatValue(v: string): string {
  if (v === "" || /[\s#"'=$]/.test(v)) {
    return '"' + v.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
  }
  return v;
}

/**
 * Upsert keys into a `.env` file:
 * - existing keys are replaced in place (comments, order and unrelated keys
 *   stay untouched),
 * - new keys are appended,
 * - the file's existing line-ending style (CRLF vs LF) is preserved,
 * - the write is atomic (temp file + rename) so a crash can't corrupt `.env`.
 */
export function upsertEnvFile(
  filePath: string,
  updates: Record<string, string>
): EnvFileResult {
  const exists = existsSync(filePath);
  const content = exists ? readFileSync(filePath, "utf8") : "";
  const eol = content.includes("\r\n") ? "\r\n" : "\n";

  // Split on the existing EOL, dropping exactly one trailing newline so we
  // don't accumulate blank lines on repeated writes.
  const lines = content.length ? content.replace(/\r?\n$/, "").split(/\r?\n/) : [];

  const remaining: Record<string, string> = { ...updates };
  const updatedKeys: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(KEY_LINE);
    if (!m) continue;
    const key = m[1];
    if (Object.prototype.hasOwnProperty.call(remaining, key)) {
      lines[i] = `${key}=${formatValue(remaining[key])}`;
      updatedKeys.push(key);
      delete remaining[key];
    }
  }

  const addedKeys = Object.keys(remaining);
  for (const key of addedKeys) {
    lines.push(`${key}=${formatValue(remaining[key])}`);
  }

  let text = lines.join(eol);
  if (lines.length) text += eol;

  const tmp = filePath + ".tmp";
  writeFileSync(tmp, text, "utf8");
  renameSync(tmp, filePath);

  return { created: !exists, updatedKeys, addedKeys };
}
