# OpenXE MCP Server

## Stack
- TypeScript, Node.js, MCP SDK
- Zod fuer Config-Validierung
- Vitest fuer Tests (565 passed, 17 skipped)
- Git: github.com/Avatarsia/openxe-mcp-server, Branch `master`

## Konfiguration
- `.env` Datei im Projektroot (via dotenv, automatisch geladen)
- Env-Variablen ueberschreiben .env
- `.env` ist in .gitignore — NIE committen
- `OPENXE_API_PATH` optional: unset = Auto-Detection (probiert `/api/index.php`, `/www/api/index.php`, `/api`; eager beim Start + lazy beim 1. Request; Self-Healing bei Apache-HTML-403/404 mit genau einem Retry). Explizit gesetzt = Detection + Self-Healing aus. Leerer Wert = unset
- Produktionsserver: `http://10.20.0.40` (Repo-Root-Layout, API unter `/www/api/index.php`)

## Architektur
- Dual API: REST v1 (Reads) + Legacy API (Writes)
- 3 Modi: `router` (2 kompakte Tools), `full` (69 Tools), `readonly`
- `router` ist Standard — ideal fuer lokale LLMs mit begrenztem Context
- `openxe-setup`-Tool (in jedem Modus verfuegbar): actions status/test/configure/guide. Richtet die Verbindung ein und prueft sie — von einer lokalen LLM (LM Studio) aufrufbar
- Setup-Modus: bei fehlender/ungueltiger Config bootet der Server NICHT hart durch (`loadConfigSafe`), sondern exponiert nur `openxe-setup`, damit die LLM von quasi-null an fuehren + `.env` schreiben kann
- `configure` schreibt nur mit `OPENXE_ALLOW_SETUP_WRITE=1`, testet erst (test-then-write), Aenderungen erst nach Neustart wirksam (LM Studio: Force restart / Refresh tools)

## Entwicklung
- `npm run build` nach jeder Aenderung an src/
- `npx vitest run` fuer Tests
- `npm start` zum Starten (liest .env automatisch)

## Beleg-Erstellung (Robustheit — create-order/quote/invoice/credit-note)
- **Input-Coercion**: `adresse`, `menge`, `preis` und Beleg-IDs sind `z.coerce.number()` — String-Eingaben (`"2773"`, `"28.00"`) werden akzeptiert und gecastet. Lokale LLMs schicken Zahlen oft als String.
- **`where`-Kurzform**: `{feld: "wert"}` wird zu `{feld: {equals: "wert"}}` normalisiert (read-tools + document-read-tools).
- **Idempotenz-Guard**: identischer create-Aufruf (Key aus adresse+kundennummer+artikelliste) innerhalb 120s gibt den Cache-Treffer zurueck, KEIN zweiter Beleg. Reset via `resetIdempotencyCache()` (Tests).
- **Post-Error-Verify (OpenXE Issue #18)**: OpenXE 7499 ist ein False Negative — der Beleg wird VOR dem Fehler persistiert (keine Transaktion). Nach jedem `OpenXEApiError` auf create wird verifiziert (`GET /v1/belege/{path}` nach kundennummer + 5-Min-Fenster) und ein definitives Outcome zurueckgegeben (created/none/unknown) — NIE ein plain-retryable Fehler. Verhindert die Duplikat-Kaskade.
- Server-Fix (Transaktion + Trace-Log) ist als OpenXE-Issue #18 dokumentiert, NICHT im MCP behebbar.

## Lagerkorrektur (correct-stock)
- `openxe-correct-stock` / Router `correct-stock` -> Legacy `ArtikelLagerKorrektur` (OpenXE-Fork, Branch `feature/api-lagerkorrektur`); braucht Recht `standard_artikellagerkorrektur` am API-Account (wird serverseitig auch auf der Digest-Route geprueft)
- Absolute Menge, `dry_run` Default true, Batch via `positionen` (sequenziell, Einzelfehler brechen nicht ab, Duplikate werden nicht ausgefuehrt); `menge` leer/null/bool wird abgelehnt statt 0

## Onlineshop (shop-tools, `/shopimport/*`)
- Tools/Router-Actions: `shop-status`, `shop-statistics` (lesend, auch readonly), `shop-push-article`, `shop-sync-stock`, `shop-import-order` (schreibend). Kategorie `shop`
- Legacy `ShopimportController`: Recht `communicate_with_shop`; Shop = `shopexport` mit `api_account_id` = MCP-API-Account (LIMIT 1, kein Shop-ID-Parameter). Ohne Verknuepfung: 404 "Shop not found"
- Fehler kommen teils als HTTP 200 + `{success:false}` (sendResponse-Bug) — Body pruefen. GETs via `getRaw`, weil `client.get` 404 auf Nicht-ID-Pfaden zu `[]` macht
- push-article: `success:true` = Export lief; WooCommerce-Einzelergebnis wird von der API verworfen. Ohne `artikelexport` im Shop nur Lagerexport
- Shop-Zuordnung (`shop-assignment-tools`): `list-shops`, `shop-remove-article`, `shop-add-article` ueber REST `/v1/onlineshops` + `/v1/artikel_onlineshops`, Shop frei waehlbar. Vor jedem Schreiben wird die Shop-Liste geladen (alter Server ohne Endpunkt blendet nicht aus -> Abbruch)
- `shop_sync` (Antwort jedes Schreibzugriffs auf `/v1/artikel_onlineshops`): `hide_queued`, `hide_waiting` (Abgleich aus), `hide_manual` (manuell pruefen), `still_visible`, `transfer_queued`, `transfer_waiting` (Artikelexport aus), `unchanged`. Nur `hide_queued`/`transfer_queued` wirken beim naechsten Sync
- Bewusst nicht exponiert: auth (redundant zu status), articletoxentral (WooCommerce ohne ImportGetArticle), disconnect/reconnect, refund

## Wichtige Regeln
- Keine Credentials in Code oder Skill-Dateien hardcoden
- `.env.example` aktuell halten wenn neue Env-Vars dazukommen
- HTTP Digest Auth — kein Bearer/API-Key Support in OpenXE
- Alle Tool-Aenderungen muessen Tests haben
