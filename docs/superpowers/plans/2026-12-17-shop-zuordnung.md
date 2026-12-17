# Shop-Zuordnung per MCP/API Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eine lokale KI nimmt Artikel per Artikelnummer aus einem wählbaren Onlineshop oder stellt sie hinein; der nächste Sync setzt das in WooCommerce um.

**Architecture:** Ein gemeinsamer Service führt jede Zuordnungsänderung in einer Transaktion aus, vergleicht vorher/nachher und füllt die vorhandene `VisibilityQueue`. `AssignmentPage` und die REST-Ressource nutzen ihn. Der MCP-Server bekommt drei Aktionen auf dieser REST-API.

**Tech Stack:** PHP 8.5, MariaDB 11.8.6, TypeScript, zod, vitest.

**Spec:** `docs/superpowers/specs/2026-12-17-shop-zuordnung-design.md`

## Global Constraints

- OpenXE-Arbeit im neuen Worktree `C:/worktrees/openxe-api-shop-zuordnung`, Branch `feature/api-shop-zuordnung`, Basis `origin/feature/woocommerce-assignment-hide-inactive`, danach Merge von `origin/feature/api-artikelbaum-onlineshops` (per `git merge-tree` konfliktfrei geprüft).
- MCP-Arbeit im neuen Worktree `C:/worktrees/openxe-mcp-shop-zuordnung`, Branch `feature/shop-zuordnung`, Basis `feature/mcp-robust-create`. Der Haupt-Checkout enthält fremde, nicht committete Änderungen und bleibt unberührt.
- Commits nur lokal auf diesen zwei Branches und nur, wenn der Nutzer sie freigibt. Kein Push, kein Manifest-Eintrag, kein Build, kein Deploy ohne eigenen Auftrag.
- Keine echten Umlaute in Code (`ae/oe/ue`). Kein `sed` auf Code-Dateien. Line-Endings beibehalten.
- `artikel.php` bleibt unverändert. `artikel.inaktiv` wird nie geschrieben. In WooCommerce wird nichts gelöscht.
- Ein Aufruf betrifft genau einen Shop, 1 bis 100 Artikelnummern. Nie stillschweigend einen von mehreren Shops wählen.
- Tests laufen nie gegen `openxe-live` oder `openxe-copy`, nur gegen eine Wegwerf-MariaDB.

## Review Focus

1. Artikel mit zwei Zuordnungszeilen für denselben Shop: Entfernen deaktiviert alle aktiven Zeilen (Task 3).
2. Artikelnummer mit `%` oder `_`: `nummer_exakt` ist ein `LIKE`, es darf nur die exakte Nummer treffen (Task 3).
3. Wieder hineingestellter Artikel ist in OpenXE `inaktiv`: Er bleibt im Shop `private`, die Antwort muss das sagen (Task 3).
4. Volle Ausblende-Queue oder leere SKU: Die Zuordnung bleibt unverändert und der Client bekommt einen Fehler (Task 1 und 2).
5. `filter`-Parameter auf `/v1/onlineshops` mit Spalten wie `einstellungen_json`: darf keine Zugangsdaten erratbar machen (Task 2).

## Testumgebung OpenXE

- WooCommerce-Suite (ohne Datenbank): `php tests/woocommerce/run.php`, Erfolg: `Suites failed: 0`.
- API-Tests: Wegwerf-Container `mariadb:11.8.6` in eigenem Docker-Netz, PHP aus `openxe-local:php8.5.13-r2` mit gemountetem Worktree, Variablen `API_TEST_DB_HOST/PORT/USER/PASSWORD/NAME`. Container und Netz danach entfernen.
- Vor Task 1 beide Suiten einmal laufen lassen und das Ergebnis als Ausgangswert notieren.

---

### Task 1: Gemeinsamer Service für Zuordnungsänderungen

**Files:**
- Create: `classes/Components/WooCommerce/ShopAssignmentChange.php`
- Modify: `classes/Components/WooCommerce/AssignmentPage.php` (`toggleShop`)
- Create: `tests/api/shop_assignment_change.php` (Aufbau wie `tests/api/article_tree_and_onlineshops.php`, temporäre Tabellen aus `database/struktur.sql`: `artikel`, `artikel_onlineshops`, `shopexport`, `konfiguration`, `artikelnummer_fremdnummern`)

**Interfaces:**
- Consumes: `ShopAssignment::isAssigned($db, int $articleId, int $shopId): bool`, `VisibilityQueue::enqueue(int, string)`, `VisibilityQueue::cancel(int)`, `ArticleDataRepository::SHOP_SKU_SQL`, `ShopCategoryStore::invalidateArticleExport(int)`
- Produces:
  - `new ShopAssignmentChange($database)`
  - `run(int $articleId, array $shopIds, callable $mutate): array` liefert `['result' => mixed, 'shops' => [int $shopId => 'hide_queued'|'still_visible'|'assigned'|'unchanged']]`
  - `static hidesUnassigned(array $shop): bool` für eine Zeile mit `modulename`, `geloescht`, `einstellungen_json`

**Ablauf von `run`:** Läuft bereits eine Transaktion, wird sie mitbenutzt, sonst eine eigene geöffnet und bei jedem `Throwable` zurückgerollt. Shop-IDs aufsteigend sortieren, `isAssigned` je Shop lesen (sperrt Artikel, dann Zuordnung), `$mutate($database)` ausführen, für Shops ohne aktive Zeile `artikel.shop/shop2/shop3` auf 0 setzen, wenn sie auf den Shop zeigen, `isAssigned` erneut lesen, erst dann die Queue ändern.

- [x] **Step 1: Fehlschlagende Tests schreiben** (Artikel 10, Nummer `A-10`; Shop 2 WooCommerce mit `visibilitySync`, Shop 3 WooCommerce ohne, Shop 4 anderes Modul)

| Test | Erwartung |
|---|---|
| `deactivate_queues_hide` | `shops[2] === 'hide_queued'`, `pending()[10]['sku'] === 'A-10'` |
| `foreign_number_is_used_as_sku` | aktive Fremdnummer `WC-10` für Shop 2: SKU ist `WC-10` |
| `delete_row_queues_hide` | wie oben bei `DELETE` im Callback |
| `reactivate_cancels_hide` | `'assigned'`, Queue leer, `last_article_hash === ''` |
| `second_run_is_unchanged` | `'unchanged'`, kein weiterer Queue-Eintrag |
| `legacy_reference_is_cleared` | `shop2 = 2` wird 0, `shop = 3` bleibt 3, `'hide_queued'` |
| `only_given_shop_changes` | Zuordnung und Queue von Shop 3 unverändert, wenn Shop 2 entfernt wird |
| `without_visibility_sync` | Shop 3 und Shop 4 liefern `'still_visible'`, keine Queue |
| `empty_sku_rolls_back` | Artikel ohne Nummer: Ausnahme, Zeile weiterhin `aktiv = 1` |
| `joins_open_transaction` | nach `run` in offener Transaktion ist `inTransaction()` weiterhin `true` |

- [x] **Step 2: Test ausführen.** `php tests/api/shop_assignment_change.php`, erwartet: Abbruch, Klasse fehlt.
- [x] **Step 3: `ShopAssignmentChange` umsetzen.**
- [x] **Step 4: Test ausführen.** Erwartet: `10 passed, 0 failed`.
- [x] **Step 5: `AssignmentPage::toggleShop` auf `run` umstellen.** Verhalten unverändert, auch die mit `aktiv = 0` angelegte Zeile bei reinem Altverweis. `insertAssignment` bleibt. In `tests/woocommerce/fixtures/assignment.php` nur neue Abfrageformen ergänzen, keine Erwartung in `assignment.php` ändern.
- [x] **Step 6: `php tests/woocommerce/run.php`.** Erwartet: `Suites failed: 0`.
- [x] **Step 7: `php -l` auf geänderte Dateien, Umlaut-Grep, Commit** `refactor(woocommerce): share shop assignment changes`.

### Task 2: REST-API

**Files:**
- Modify: `classes/Modules/Api/Resource/ArticleOnlineShopResource.php`
- Create: `classes/Modules/Api/Resource/OnlineShopResource.php`
- Modify: `classes/Modules/Api/Engine/ApiApplication.php` (Route neben `/v1/artikel_onlineshops`)
- Modify: `www/pages/api.php` (`getGroupedPermissions`, Gruppe `article_categories`)
- Modify: `www/api/docs.raml`
- Modify: `tests/api/article_tree_and_onlineshops.php`

**Interfaces:**
- Consumes: `ShopAssignmentChange::run`, `ShopAssignmentChange::hidesUnassigned` aus Task 1
- Produces:
  - POST/PUT/DELETE auf `/v1/artikel_onlineshops` liefern in `data` zusätzlich `shop_sync`: `'hide_queued' | 'still_visible' | 'transfer_queued' | 'unchanged'` für den Zielshop
  - `GET /v1/onlineshops`, Recht `list_onlineshops`, Zeilen mit genau `id`, `bezeichnung`, `aktiv`, `modulename`, `ausblenden_aktiv` (0/1), ohne gelöschte Shops

**Entscheidungen:**
- `insert`, `edit`, `delete` überschreiben und `parent::` im Callback von `run` aufrufen. Beim `edit` alten und neuen Shop übergeben. `parent::delete` verschluckt Ausnahmen, deshalb `getSuccess()`-Fehlschlag in eine Ausnahme umwandeln, damit zurückgerollt wird.
- `'assigned'` wird in der Ressource zu `'transfer_queued'`: eine Zeile in `shopexport_artikeluebertragen (shop, artikel)` anlegen, falls noch keine existiert, in derselben Transaktion. Nicht im Service, sonst ändert sich die Oberfläche.
- Variante (`variante = 1` oder `variante_von > 0`): `BadRequestException` mit `Die Shop-Zuordnung der Variante folgt dem Hauptartikel <nummer>.`
- PUT mit anderem `artikel` als in der Zeile: `BadRequestException`.
- `OnlineShopResource::getList` ignoriert `filter`, Sortierung und Includes vollständig. `selectOneQuery`, `selectIdsQuery`, `insertQuery`, `updateQuery`, `deleteQuery` geben `false` zurück. Nur die Listenroute registrieren.

- [x] **Step 1: Fehlschlagende Tests ergänzen.** Testschema um die Spalten und Tabellen aus Task 1 plus `shopexport_artikeluebertragen` erweitern; bestehende Tests bleiben inhaltlich gleich.

| Test | Erwartung |
|---|---|
| `put_aktiv_0_hides` | `shop_sync === 'hide_queued'`, Queue-Eintrag vorhanden |
| `delete_hides` | Zeile weg, Queue-Eintrag vorhanden |
| `post_assigns_and_queues_transfer` | `'transfer_queued'`, genau eine Zeile in `shopexport_artikeluebertragen`, auch nach Entfernen und erneutem Zuweisen |
| `put_other_field_is_unchanged` | nur `pseudolager` geändert: `'unchanged'`, Queue leer |
| `put_moves_shop` | von Shop 2 nach 3: Ausblenden für 2, Übertragung für 3 |
| `post_aktiv_0_clears_legacy_only` | Altverweis weg, `'hide_queued'` |
| `variant_is_rejected` | Status 400, Meldung enthält Nummer des Hauptartikels, Zeilen unverändert |
| `put_other_article_is_rejected` | Status 400 |
| `failed_queue_keeps_assignment` | Artikel ohne SKU: PUT und DELETE werfen, Zeile weiter `aktiv = 1` |
| `shop_list_is_minimal` | exakt die fünf Schlüssel, gelöschter Shop fehlt, `ausblenden_aktiv` 1/0/0 für Shops 2/3/4 |
| `shop_list_ignores_filters` | Filter `property = einstellungen_json` ändert das Ergebnis nicht |

- [x] **Step 2: Test ausführen.** `php tests/api/article_tree_and_onlineshops.php`, erwartet: neue Tests schlagen fehl, alte bestehen.
- [x] **Step 3: Ressourcen, Route, Recht und RAML umsetzen.**
- [x] **Step 4: Beide API-Testdateien und `php tests/woocommerce/run.php` ausführen.** Erwartet: 0 Fehler.
- [x] **Step 5: Merge-Probe** `git merge-tree --write-tree origin/production HEAD`, erwartet: keine Konfliktmeldung. Konflikte melden, nicht auflösen.
- [x] **Step 6: `php -l`, Umlaut-Grep, Commit** `feat(api): hide unassigned articles and list online shops`.

### Task 3: MCP-Aktionen

**Files:**
- Create: `src/tools/shop-assignment-tools.ts`
- Modify: `src/tools/router.ts` (Registry Kategorie `shop`, Handler-Typ `shop-assignment`, Dispatch)
- Modify: `src/index.ts` (Definitionen, Readonly-Filter, Dispatch, nach Muster von `SHOP_TOOL_DEFINITIONS`)
- Modify: `src/scopes.ts`
- Modify: `README.md`, `README.en.md`, `docs/llm/openxe-tools-manifest.md`
- Test: `tests/tools/shop-assignment-tools.test.ts`, `tests/scopes.test.ts`

**Interfaces:**
- Consumes: `shop_sync` und `/v1/onlineshops` aus Task 2; `client.get/post/put`
- Produces: `SHOP_ASSIGNMENT_TOOL_DEFINITIONS`, `handleShopAssignmentTool(toolName: string, args: Record<string, unknown>, client: OpenXEClient): Promise<ToolResult>`; Werkzeuge `openxe-list-shops`, `openxe-shop-remove-article`, `openxe-shop-add-article`

**Entscheidungen:**
- Eingabe: `nummern` als Liste oder Einzelwert (Text/Zahl), getrimmt, ohne Dubletten, 1 bis 100. `shop` optional, Text oder Zahl.
- Shop-Auflösung: zuerst `/v1/onlineshops` laden. Numerischer Wert = ID, sonst exakter Name ohne Beachtung der Groß-/Kleinschreibung. Ohne Angabe nur bei genau einem aktiven Shop. Unbekannt, mehrdeutig, inaktiv oder leere Liste: Fehler mit Shop-Liste, kein Schreibzugriff. `client.get` macht aus 404 eine leere Liste; die Meldung nennt deshalb beide Ursachen: OpenXE-Update oder Recht `list_onlineshops` fehlt, oder kein Shop angelegt.
- Artikel: `GET /v1/artikel` mit `nummer_exakt`, danach auf exakt gleiche Nummer und `geloescht != 1` filtern. Kein oder mehr als ein Treffer: Fehler für diese Nummer.
- Entfernen: alle aktiven Zeilen per PUT `{artikel, shop, aktiv: 0}`; gibt es gar keine Zeile, POST mit `aktiv: 0`; gibt es nur inaktive, PUT auf die erste (räumt einen Altverweis auf).
- Hineinstellen: vorhandene Zeile per PUT `aktiv: 1` (bei mehreren nur die erste, keine zweite aktive), sonst POST.
- Nacheinander abarbeiten. Fehler je Nummer sammeln. `isError` nur, wenn keine Nummer erfolgreich war.
- Texte je Ergebnis:

| `shop_sync` | `status` |
|---|---|
| `hide_queued` | `wird beim naechsten Sync ausgeblendet` |
| `still_visible` | `Zuordnung entfernt, Produkt bleibt im Shop sichtbar` |
| `transfer_queued` | `wird beim naechsten Sync uebertragen` |
| `unchanged` | `war schon entfernt` bzw. `war schon zugeordnet` |
| fehlt | `gespeichert, Ausblenden nicht bestaetigt` |

- Hineinstellen bei `inaktiv = 1`: Zusatz `Artikel ist in OpenXE inaktiv und bleibt im Shop verborgen`.
- Mehr als 20 ausgeblendete Artikel: Hinweis, dass je Lauf höchstens 20 verarbeitet werden.
- Scopes: alle drei in `articles` und `shop`, `list-shops` zusätzlich in `READONLY_ACTIONS`, Ressourcenpräfixe unverändert. Entfernen mit `destructiveHint: true`.

- [x] **Step 1: Fehlschlagende Tests schreiben**

```ts
it("removes by shop name and reports the queued hide", async () => {
  // shops: [{id:2,bezeichnung:"Woocommerce",aktiv:1,...},{id:3,bezeichnung:"B2B",aktiv:1,...}]
  const res = parse(await run("openxe-shop-remove-article", { nummern: ["100123"], shop: "woocommerce" }));
  expect(put).toHaveBeenCalledWith("/v1/artikel_onlineshops/55", { artikel: 313, shop: 2, aktiv: 0 });
  expect(res.shop).toEqual({ id: 2, bezeichnung: "Woocommerce" });
  expect(res.ergebnisse[0]).toMatchObject({
    nummer: "100123", ok: true, status: "wird beim naechsten Sync ausgeblendet",
  });
});

it("never picks one of several shops silently", async () => {
  const result = await run("openxe-shop-remove-article", { nummern: ["100123"] });
  expect(result.isError).toBe(true);
  expect(result.content[0].text).toContain("B2B");
  expect(put).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});
```

Weitere Tests, je mit einer Erwartung auf Aufrufe und Text: Shop per ID; ohne Angabe bei genau einem aktiven Shop; unbekannter, doppelter und inaktiver Shop; leere Shop-Liste schreibt nichts; zwei aktive Zeilen ergeben zwei PUTs; keine Zeile ergibt POST `aktiv: 0`; `10_123` trifft nicht `100123`; gelöschter Artikel; gemischter Batch mit einem Fehler (`isError` nicht gesetzt); 101 Nummern abgelehnt; `still_visible`, `unchanged` und fehlendes `shop_sync`; Hineinstellen eines inaktiven Artikels; 21 Ausblendungen erzeugen den 20er-Hinweis; Variantenfehler des Servers wird durchgereicht; Scope-Tests für `articles`, `shop`, `readonly`.

- [x] **Step 2: `npx vitest run tests/tools/shop-assignment-tools.test.ts tests/scopes.test.ts`.** Erwartet: Fehlschlag, Modul fehlt.
- [x] **Step 3: Werkzeuge, Router, Index, Scopes umsetzen.**
- [x] **Step 4: `npm test` und `npm run lint`.** Erwartet: 0 Fehler, mindestens die bisherigen 709 Tests bestehen.
- [x] **Step 5: Doku ergänzen:** drei Aktionen, Beispiel mit `shop`, Mindestvoraussetzung OpenXE-Update und Recht `list_onlineshops`.
- [x] **Step 6: Commit** `feat: add shop assignment actions`.

### Task 4: Zusammenspiel prüfen und übergeben

**Files:** keine neuen

- [x] **Step 1: Ende-zu-Ende in einer Wegwerf-Umgebung** (OpenXE-Branch plus leere Test-DB, zwei Shops, MCP gegen deren API, ohne erreichbaren WooCommerce-Shop): `list-shops`; Aufruf ohne `shop` wird abgelehnt; Entfernen erzeugt den Queue-Eintrag nur für den genannten Shop; Hineinstellen leert ihn und merkt die Übertragung vor.
- [x] **Step 2: Ein Review über beide Branches.** Befunde beheben, betroffene Tests erneut ausführen.
- [x] **Step 3: Ergebnis mit Testzahlen berichten und Freigabe für den Rollout einholen.** Reihenfolge nach Freigabe: Push des OpenXE-Branches, Manifest-Eintrag nach `feature/api-artikelbaum-onlineshops`, Production-Build und Live-Update, Recht `list_onlineshops` am API-Account, MCP mergen, bauen, neu laden.
- [ ] **Step 4: Live-Abnahme mit einem vom Nutzer genannten Testartikel.** Entfernen, nach dem nächsten `Shopimporter`-Lauf ist das Produkt in WooCommerce `private`; hineinstellen, nach `Artikel Uebertragen` wieder `publish`.
