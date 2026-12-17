# OpenXE 1.13 API-Patch: Artikelbaum (Shopkategorien) & Onlineshops

OpenXE 1.13 bringt fuer die Kategorieknoten selbst bereits `/v1/artikelkategorien` (`GET`/`POST`/`PUT` inkl. `parent`-Baum) mit, exponiert aber die beiden Zuordnungstabellen **`artikelbaum_artikel`** (Mehrfach-Shopkategorien im Artikelbaum) und **`artikel_onlineshops`** (Reiter *Onlineshop*) noch nicht ueber die REST v1 API.

Mit diesen 3 Schritten sind beide Endpunkte in OpenXE 1.13 aktiv — die passenden MCP-Tools (`list-article-shop-categories`, `set-article-shop-categories`, `remove-article-shop-category`, `list-article-onlineshops`, `set-article-onlineshop`) sind im `openxe-mcp-server` bereits fertig implementiert und im `articles`-Scope freigeschaltet.

---

## Schritt 1: Zwei Resource-Dateien kopieren

Kopiere die beiden PHP-Dateien aus diesem Ordner in deine OpenXE-Installation:

- `ArticleTreeArticleResource.php` → `<OPENXE_ROOT>/classes/Modules/Api/Resource/ArticleTreeArticleResource.php`
- `ArticleOnlineShopResource.php` → `<OPENXE_ROOT>/classes/Modules/Api/Resource/ArticleOnlineShopResource.php`

*(Autoloader findet beide Klassen automatisch unter `Xentral\Modules\Api\Resource\`.)*

---

## Schritt 2: Routen in `classes/Modules/Api/Engine/ApiApplication.php` registrieren

Direkt unterhalb der `// Eigenschaftenwerte`-Routen einfuegen:

```php
        // Artikelbaum-Zuordnungen (Shopkategorien)
        $collection->addRoute('GET', '/v1/artikelbaum_artikel',
            ['Version1', 'ArticleTreeArticle', 'Generic', 'listAction', 'list_article_tree_assignments']
        );
        $collection->addRoute('GET', '/v1/artikelbaum_artikel/{id:\d+}',
            ['Version1', 'ArticleTreeArticle', 'Generic', 'readAction', 'view_article_tree_assignment']
        );
        $collection->addRoute('POST', '/v1/artikelbaum_artikel',
            ['Version1', 'ArticleTreeArticle', 'Generic', 'createAction', 'create_article_tree_assignment']
        );
        $collection->addRoute('PUT', '/v1/artikelbaum_artikel/{id:\d+}',
            ['Version1', 'ArticleTreeArticle', 'Generic', 'updateAction', 'edit_article_tree_assignment']
        );
        $collection->addRoute('DELETE', '/v1/artikelbaum_artikel/{id:\d+}',
            ['Version1', 'ArticleTreeArticle', 'Generic', 'deleteAction', 'delete_article_tree_assignment']
        );

        // Artikel-Onlineshops (Reiter Onlineshop)
        $collection->addRoute('GET', '/v1/artikel_onlineshops',
            ['Version1', 'ArticleOnlineShop', 'Generic', 'listAction', 'list_article_onlineshops']
        );
        $collection->addRoute('GET', '/v1/artikel_onlineshops/{id:\d+}',
            ['Version1', 'ArticleOnlineShop', 'Generic', 'readAction', 'view_article_onlineshop']
        );
        $collection->addRoute('POST', '/v1/artikel_onlineshops',
            ['Version1', 'ArticleOnlineShop', 'Generic', 'createAction', 'create_article_onlineshop']
        );
        $collection->addRoute('PUT', '/v1/artikel_onlineshops/{id:\d+}',
            ['Version1', 'ArticleOnlineShop', 'Generic', 'updateAction', 'edit_article_onlineshop']
        );
        $collection->addRoute('DELETE', '/v1/artikel_onlineshops/{id:\d+}',
            ['Version1', 'ArticleOnlineShop', 'Generic', 'deleteAction', 'delete_article_onlineshop']
        );
```

---

> Dieser Patch enthaelt weder `/v1/onlineshops` noch das Ausblenden entfernter Produkte. `list-shops`, `shop-remove-article` und `shop-add-article` brauchen den OpenXE-Branch `feature/api-shop-zuordnung`.

## Schritt 3: Permissions in `www/pages/api.php` freischalten

In `www/pages/api.php` im Permissions-Array (ca. Zeile 502, unter `'article_categories'`):

```php
        'article_categories' => [
          'standard_artikelkategorienlist',
          'create_article_category', // /v1/artikelkategorien - POST
          'list_article_categories', // /v1/artikelkategorien - GET
          'view_article_category', // /v1/artikelkategorien/{id:\d+} - GET
          'edit_article_category', // /v1/artikelkategorien/{id:\d+} - PUT
          'list_article_tree_assignments', // /v1/artikelbaum_artikel - GET
          'view_article_tree_assignment', // /v1/artikelbaum_artikel/{id:\d+} - GET
          'create_article_tree_assignment', // /v1/artikelbaum_artikel - POST
          'edit_article_tree_assignment', // /v1/artikelbaum_artikel/{id:\d+} - PUT
          'delete_article_tree_assignment', // /v1/artikelbaum_artikel/{id:\d+} - DELETE
          'list_article_onlineshops', // /v1/artikel_onlineshops - GET
          'view_article_onlineshop', // /v1/artikel_onlineshops/{id:\d+} - GET
          'create_article_onlineshop', // /v1/artikel_onlineshops - POST
          'edit_article_onlineshop', // /v1/artikel_onlineshops/{id:\d+} - PUT
          'delete_article_onlineshop', // /v1/artikel_onlineshops/{id:\d+} - DELETE
        ],
```

Danach im OpenXE-Admin unter **Administration → Einstellungen → API-Account** dem gewuenschten API-Benutzer die neuen Haken setzen.

---

## Bonus: PHP-8-Fix fuer `ApiPreiseEdit` (7499 beheben)

Falls ihr im selben Zuge auch den `PreiseEdit`-Fehler (7499) in `www/pages/api.php` (`function ApiPreiseEdit`) beheben wollt — dort muessen die `SimpleXMLElement`-Werte in der `verkaufspreise`-Schleife explizit gecastet werden (Upstream-Fix aus OpenXE `master`):

```php
          $kundennummer = (string)$staffelpreis->kundennummer;
          $gruppe       = (int)$staffelpreis->gruppe;
          $abmenge      = (float)str_replace(',', '.', (string)$staffelpreis->ab_menge);
          $preis        = (float)str_replace(',', '.', (string)$staffelpreis->preis);
          $adresse      = (int)$staffelpreis->adresse;
```
