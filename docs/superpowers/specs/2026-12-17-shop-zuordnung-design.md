# Design: Artikel per MCP/API aus einem Onlineshop nehmen oder hineinstellen

Stand: 2026-12-17. Status: umgesetzt (OpenXE `feature/api-shop-zuordnung`, MCP `feature/shop-zuordnung`), Production-Build und Live-Abnahme offen.

## Zweck

Ansage an eine lokale KI ("Artikel X soll aus dem Shop"), die KI markiert den Artikel in OpenXE, und beim nächsten WooCommerce-Sync ist er für Besucher nicht mehr sichtbar. Einzeln oder für mehrere Artikel, mit wählbarem Shop.

## Ist-Zustand (geprüft)

- `/v1/artikel_onlineshops` (GET/POST/PUT/DELETE) ist in `production` enthalten, der Lesezugriff live bestätigt.
- Die Schreibwege ändern nur die Zeile in `artikel_onlineshops`. Sie füllen weder die `VisibilityQueue` noch leeren sie `artikel.shop/shop2/shop3`. Das Produkt bleibt in WooCommerce öffentlich.
- Die Oberfläche macht beides (`AssignmentPage::toggleShop`, `artikel.php::mutateWooDialogAssignment`).
- `ImportGetAuftraegeAnzahl()` arbeitet die Queue ab (`Shopimporter`, alle 15 Minuten, höchstens 20 Produkte je Lauf) und setzt den Status `private`.
- Live: genau ein Shop (ID 2, WooCommerce), `visibilitySync` an, Queue leer. Ein Artikel verweist noch über die alten Shop-Felder auf Shop 2.
- Es gibt keinen API-Endpunkt, der die vorhandenen Shops auflistet.

## Ziele

- "Aus dem Shop nehmen" und "in den Shop stellen" per Artikelnummer, für einen oder mehrere Artikel.
- Shop per ID oder Name angebbar. Kein fest eingebauter Shop.
- Jeder Client der REST-API bekommt dasselbe Verhalten wie die Oberfläche.

## Nicht-Ziele

- Kein Löschen von Produkten in WooCommerce.
- Keine sofortige Übertragung, der reguläre Sync genügt.
- Kein Ausblenden für andere Shopsysteme als WooCommerce.
- Keine Änderung an `artikel.inaktiv`.

## Darf nicht passieren

- Die KI meldet Erfolg, obwohl das Produkt im Shop sichtbar bleibt.
- Bei mehreren Shops wird stillschweigend einer ausgewählt.

## Wege

| Weg | Abwägung |
|---|---|
| **A: bestehende REST-Ressource reparieren (gewählt)** | Alle Clients verhalten sich richtig; braucht ein Production-Update |
| B: eigener neuer API-Befehl | Batch und Vorschau serverseitig; alter Endpunkt bleibt eine Falle |
| Verworfen: Artikel auf `inaktiv` setzen | Wirkt im ganzen ERP statt nur im Shop |

Vorgabe zur Auswahl von A: Der Shop muss mit angegeben werden können.

## OpenXE

1. **Gemeinsame Schreiblogik.** `AssignmentPage::toggleShop` in einen Service unter `classes/Components/WooCommerce/` auslagern. `AssignmentPage` und die API nutzen ihn. `artikel.php` bleibt unverändert.
2. **`ArticleOnlineShopResource`.** `insert`, `edit` und `delete` laufen in einer Transaktion und vergleichen die Zuordnung vorher und nachher:
   - zugeordnet -> nicht zugeordnet: alte Shop-Felder für diesen Shop leeren, Ausblenden vormerken, wenn der Shop WooCommerce nutzt und `visibilitySync` an ist
   - nicht zugeordnet -> zugeordnet: Vormerkung aufheben, Export-Hash leeren, Artikel zur Übertragung an den Shop vormerken
   - wechselt ein PUT den Shop, gilt beides für alten und neuen Shop
   - Sperrreihenfolge wie in der Queue: Artikel, Zuordnung, Queue
   - Fehler führen zum Rollback und zu einer Fehlerantwort
3. **Varianten.** Schreibversuche auf eine Variante werden mit der Nummer des Hauptartikels abgelehnt.
4. **Neu: `GET /v1/onlineshops`.** Liefert nur `id`, `bezeichnung`, `aktiv`, `modulename`, `ausblenden_aktiv`, `abgleich_aktiv` und `export_aktiv`. Keine Zugangsdaten, kein `einstellungen_json`. Eigenes Recht `list_onlineshops`.
5. **Branch.** Eigener Feature-Branch auf Basis von `feature/woocommerce-assignment-hide-inactive` plus `feature/api-artikelbaum-onlineshops`, weil jeder der beiden nur eine Hälfte enthält. Im Manifest nach beiden eintragen.

## MCP

Drei neue Aktionen, in den Scopes `articles` und `shop` (`list-shops` auch in `readonly`):

| Aktion | Parameter |
|---|---|
| `list-shops` | keine |
| `shop-remove-article` | `nummern` (1 bis 100), `shop` (ID oder Name) |
| `shop-add-article` | `nummern` (1 bis 100), `shop` (ID oder Name) |

- **Shop-Auswahl:** `shop` weglassen geht nur, wenn genau ein aktiver Shop existiert. Sonst wird nichts geschrieben, und die Antwort listet die Shops zur Rückfrage auf. Unbekannte oder mehrdeutige Namen ebenso. Ein Aufruf betrifft genau einen Shop.
- **Artikel:** nur exakte Artikelnummern. Produktgruppen stellt die KI vorher über `list-articles` zusammen und übergibt die Nummern.
- **Entfernen** setzt `aktiv = 0` statt die Zeile zu löschen, damit Shop-Einstellungen des Artikels erhalten bleiben. Fehlt die Zeile und besteht nur ein alter Verweis, wird sie mit `aktiv = 0` angelegt.
- **Antwort je Artikel:** Nummer, Name und Status aus `shop_sync` oder `Fehler` mit Grund. Erneutes Entfernen merkt das Ausblenden wieder vor. Einzelne Fehler brechen die übrigen Artikel nicht ab.
- **Ehrliche Meldung:** Ist das Ausblenden für den Shop aus oder nicht unterstützt, der automatische Abgleich aus oder ein früherer Versuch gescheitert, steht in der Antwort, dass das Produkt im Shop sichtbar bleibt.
- **Alter Server:** Fehlt `/v1/onlineshops`, bricht die Aktion vor dem ersten Schreiben ab.
- `set-article-onlineshop` bleibt bestehen und profitiert vom Server-Fix.

## Abnahme

- PHP-Tests: Entfernen per PUT und DELETE, Wiederzuweisen, Shop-Wechsel, alter Verweis, Variante, Rollback, zwei Shops (nur der angegebene ändert sich), `visibilitySync` aus. Die bestehenden WooCommerce-Tests bleiben grün.
- MCP-Tests: Shop per ID und Name, weglassen bei einem und bei zwei Shops, gemischter Batch, alter Server.
- Live nach dem Update, mit einem von dir benannten Testartikel: entfernen, nach dem nächsten `Shopimporter`-Lauf in WooCommerce `private`; wieder hineinstellen, danach `publish`.

## Rollout

Erst OpenXE (Production-Build und Update), dann das Recht `list_onlineshops` am API-Account des MCP prüfen, dann MCP bauen und neu laden. Commit, Push und Deploy jeweils nur auf Auftrag.

## Eigene Festlegungen, nicht vom Nutzer vorgegeben

Aktionsnamen, Obergrenze 100, `aktiv = 0` statt Löschen, Ablehnung von Varianten, Verhalten bei fehlender Shop-Angabe, Branch-Aufteilung.
