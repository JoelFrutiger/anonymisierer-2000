# Data sources and licences of the gazetteer files

All sources were downloaded on 2026-12-24. No GPL, GFDL, CC BY-SA or non-commercial data was used.

## 1. Swiss Federal Statistical Office (BFS/OFS), STATPOP - attribution REQUIRED

Terms: "OPEN-BY: Freie Nutzung. Quellenangabe ist Pflicht." Commercial and non-commercial use are allowed; author, title and
link to the dataset must be given. Terms text: https://statistik.admin.ch/de/nutzungsbedingungen and
https://opendata.swiss/en/terms-of-use (category "Open use. Must provide the source.", `terms_by`).

| Dataset (reference year 2025, published 2026-08-21) | Page | Download | sha256 of the CSV |
|---|---|---|---|
| Männliche Vornamen der Bevölkerung nach Jahrgang, Schweiz, 2025 | https://opendata.swiss/en/dataset/mannliche-vornamen-der-bevolkerung-nach-jahrgang-schweiz-2025 | https://dam-api.bfs.admin.ch/hub/api/dam/assets/36752513/master | 75f8d1d00f7c0a73b7ad3f149bb39596fee295773ff0416e98b63006e375f66f |
| Weibliche Vornamen der Bevölkerung nach Jahrgang, Schweiz, 2025 | https://opendata.swiss/en/dataset/weibliche-vornamen-der-bevolkerung-nach-jahrgang-schweiz-2025 | https://dam-api.bfs.admin.ch/hub/api/dam/assets/36752506/master | c268216f215c8621dfcac89ee46a4d2d2c12de96f7ba54ffc2721a0de4a3ce78 |
| Nachnamen der ständigen Wohnbevölkerung nach Sprachregion, 2025 | https://opendata.swiss/en/dataset/nachnamen-der-standigen-wohnbevolkerung-nach-sprachregion3 | https://dam-api.bfs.admin.ch/hub/api/dam/assets/36752522/master | a8d9a618b8674de918d16e17fd567fcf06e051724b1b8f9b2a1b92b4e4bde5ea |
| Nachnamen der ständigen Wohnbevölkerung nach Gemeinde, 2025 (commune names only) | https://opendata.swiss/en/dataset/nachnamen-der-standigen-wohnbevolkerung-nach-gemeinde3 | https://dam-api.bfs.admin.ch/hub/api/dam/assets/36752523/master | d94d3603aa13d2d99c4cd614f85903a9e69c7b3aa16f0d63f804efe40ba3034a |

Used for: firstnames.tsv, surnames.tsv, ambiguous.tsv, extra/places.txt, selection of the replacement_*.txt pools.

Attribution text to show in the application (About / Licences):

> Namensstatistiken: Bundesamt für Statistik (BFS), STATPOP 2025: "Männliche Vornamen der Bevölkerung nach Jahrgang, Schweiz, 2025"
> (https://www.bfs.admin.ch/asset/de/36752513), "Weibliche Vornamen der Bevölkerung nach Jahrgang, Schweiz, 2025"
> (https://www.bfs.admin.ch/asset/de/36752506), "Nachnamen der ständigen Wohnbevölkerung nach Sprachregion, 2025"
> (https://www.bfs.admin.ch/asset/de/36752522), "Nachnamen der ständigen Wohnbevölkerung nach Gemeinde, 2025"
> (https://www.bfs.admin.ch/asset/de/36752523). Daten aggregiert, gefiltert und umformatiert.

## 2. enz/german-wordlist - CC0 1.0, no attribution required

https://github.com/enz/german-wordlist, commit 1071d87d9535b57b80ec076c699f2578a28ee9dc, file `words`
(sha256 20095928ca70974fb5d86e44f10181cee16e2831b0d4b1a4ddd12c261aebc5e9). The repository's `COPYING` file is the CC0 1.0 Universal legal code.
Used for: words.txt, extra/words.flags, ambiguous.tsv. Changes: lower-cased, ß folded to ss, limited to 24 characters, de facto personal names removed.

## 3. Wikidata - CC0 1.0, no attribution required

https://www.wikidata.org/wiki/Wikidata:Licensing ("All structured data (i.e. the main, Property, Lexeme, and EntitySchema namespaces) is
released into the public domain under Creative Commons Zero"). Retrieved from https://query.wikidata.org/sparql.
Used for: German lexeme forms and German item labels (diseases, active substances, anatomy, MeSH) in words.txt; labels of places in
extra/places.txt. Labels of well-known people and Swiss companies were only used to exclude names from the pools and are not shipped.

## 4. Written for this project, no third-party source

Medical / psychological / Swiss vocabulary supplement (src/supplement_de.txt), prune list (src/prune_names.txt), eponyms.txt
(src/eponyms_src.txt), curation and exclusion lists of the replacement pools.

## Suggested courtesy line for the CC0 sources

> Deutsche Wortliste: enz/german-wordlist (CC0 1.0); ergänzende Wörter und Ortsnamen: Wikidata (CC0 1.0).
