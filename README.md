<img src="build/icon.svg" width="64" height="64" alt="">

# Anonymisierer 2000

Mac-App für Intel-Macs (ab macOS 12), die alle Personennamen in Dokumenten durch zufällige Namen des gleichen Geschlechts ersetzt und das später wieder rückgängig macht. Alles geschieht auf dem eigenen Computer, die App hat keinen Zugriff auf das Internet.

## So funktioniert es

1. **Dokumente hineinziehen** (einzelne Dateien oder ganze Ordner) und auf «Namen scannen» klicken. Die App fragt nach einem Namen für das **Projekt**, zu dem die Dokumente gehören. Weitere Dokumente lassen sich später zum gleichen Projekt hinzufügen, die Ersatznamen bleiben gleich.
2. **Namen prüfen:** Die App schlägt für jede Person Geschlecht und Ersatznamen vor. Alles lässt sich ändern. Falsch geschriebene Namen erscheinen unter der jeweiligen Person. Unsichere Treffer stehen unter «Bitte prüfen» und sind nicht angekreuzt. Fehlende Namen kann man von Hand hinzufügen, andere dauerhaft auf die Liste «Nie anonymisieren» setzen.
3. **Dokumente anonymisieren:** Die Kopien kommen in den Ordner des Projekts, die Originale bleiben unverändert. Welcher Ersatzname für wen steht, wird lokal im Projekt gespeichert.
4. **Zurückführen:** Ein oder mehrere neue Dokumente mit den Ersatznamen hineinziehen. Die App erkennt für jedes das passende Projekt und setzt die richtigen Namen wieder ein. Passen mehrere Projekte gleich gut, fragt sie nach.

## Projekte und Ordner

Jedes Projekt hat zwei eigene Ordner, die gleich heissen wie das Projekt:

```
Dokumente/Anonymisierer 2000/
  Anonymisiert/
    Fall 2026-14/      anonymisierte Kopien
  Zurückgeführt/
    Fall 2026-14/      Dokumente mit den echten Namen
```

- Die beiden **Standardordner** («Anonymisiert» und «Zurückgeführt») lassen sich unter «Einstellungen» ändern. Im Dialog «Neues Projekt» kann man für das einzelne Projekt andere wählen. Ist es zweimal derselbe Ordner, entstehen darin `Fall 2026-14/Anonymisiert` und `Fall 2026-14/Zurückgeführt`.
- Unter «Projekte» kann man ein Projekt umbenennen (die Ordner werden mit umbenannt), ihm andere Ordner geben, Dokumente hinzufügen oder es löschen. Dateien löscht die App dabei nie.
- Wird ein Dokument im gleichen Projekt nochmals anonymisiert, ersetzt die neue Kopie die frühere. Diese kommt in den Papierkorb. Wurde sie von Hand bearbeitet, bleibt sie liegen und die App weist darauf hin.
- Die Ordner zweier Projekte liegen nie ineinander, auch nicht die Dokumente mit den echten Namen im Ordner der anonymisierten Kopien. So kann man den Ordner der Kopien als Ganzes weitergeben.
- Der Projektname steht im Ordnernamen. Am besten nimmt man deshalb keinen echten Namen. Kommt einer vor, warnt die App vor dem Anonymisieren.
- Projekte aus einer Version vor 1.2 erscheinen erst, wenn man bei beendeter App deren Datenordner unter `~/Library/Application Support` in `Anonymisierer 2000` umbenennt. Zuordnungen aus Version 1.0 erscheinen dann als Projekte. Ihre Ordner entstehen, sobald sie wieder verwendet werden.

**Bitte beachten**

- Ersetzt werden nur Namen. Geburtsdaten, Adressen, Telefon- und AHV-Nummern bleiben stehen.
- Steht ein voller Name auf der Liste «Nie anonymisieren», bleibt nur diese Person stehen. Andere mit dem gleichen Nachnamen erscheinen in der Namensliste.
- Wird ein Dokument nach dem Scan geändert, verlangt die App einen neuen Scan. Sonst könnten neue Namen unbemerkt stehen bleiben.
- Zurückgeführte Dokumente enthalten wieder die echten Namen. Gleicht der Mac den Ordner «Dokumente» mit iCloud ab, landen sie auch dort. Dann für sie unter «Einstellungen» besser einen anderen Standardordner wählen.
- Keine Erkennung ist perfekt. Bitte die Liste und die Kopien prüfen, bevor sie weitergegeben werden.
- Die gespeicherten Projekte enthalten die echten Namen und sind nicht verschlüsselt. Sie liegen unter `~/Library/Application Support/Anonymisierer 2000`. Empfohlen ist, FileVault einzuschalten. Wird ein Projekt gelöscht, lassen sich seine Dokumente nicht mehr zurückführen.

## Unterstützte Dokumente

| Format | Kopie |
|---|---|
| Word `.docx`, Excel `.xlsx`, PowerPoint `.pptx` | gleiches Format, Layout bleibt erhalten |
| OpenDocument `.odt`, `.ods`, `.odp` | gleiches Format, Layout bleibt erhalten |
| `.rtf`, `.html`, `.txt`, `.md`, `.csv`, `.json` | gleiches Format |
| Altes Word `.doc` | wird zu `.docx` mit vereinfachter Formatierung |
| PDF | neues PDF mit dem Text an gleicher Stelle, ohne Bilder und Logos |

Gescannte PDF und Bilder enthalten keinen lesbaren Text und müssen zuerst mit einer Texterkennung (OCR) umgewandelt werden. Bilder in Word-Dokumenten werden unverändert übernommen, die App weist darauf hin.

## Installation auf dem Mac

Die ZIP-Datei als Ganzes auf den Mac kopieren und erst dort entpacken. Dann «Anonymisierer 2000» in den Ordner «Programme» ziehen.

Die App ist nicht bei Apple registriert, deshalb fragt macOS beim ersten Start nach:

- **macOS 15 und neuer:** App doppelklicken und die Meldung mit «Fertig» schliessen. Dann in «Systemeinstellungen → Datenschutz & Sicherheit» ganz unten auf «Dennoch öffnen» klicken und das Passwort eingeben.
- **macOS 12 bis 14:** Im Ordner «Programme» mit der rechten Maustaste auf die App klicken und zweimal «Öffnen» wählen.

Danach startet sie normal per Doppelklick. Beim ersten Projekt fragt macOS, ob die App auf den Ordner «Dokumente» zugreifen darf. Bitte mit «OK» oder «Erlauben» bestätigen, dort liegen die Standardordner.

## Entwicklung

Benötigt Node.js 24. Die App läuft zum Entwickeln auch unter Windows und Linux.

```sh
npm install
npm run fetch-model   # Sprachmodell (127 MB) nach resources/model laden
npm run dev           # App starten
npm test              # Tests
npm run test:e2e      # ganze App mit echten Dateien bedienen
npm run package:mac   # release/Anonymisierer-2000-<Version>-mac-intel.zip
```

`package:mac` braucht keinen Mac. Unter Windows wird WSL mit Ubuntu benötigt.

| Ordner | Inhalt |
|---|---|
| `src/core/names` | Namen erkennen, vergleichen, ersetzen |
| `src/core/formats` | Dokumente lesen und schreiben |
| `src/core/engine.ts` | Scannen, prüfen, anonymisieren, zurückführen |
| `src/engine` | eigener Prozess mit dem Sprachmodell |
| `src/main`, `src/preload` | App-Rahmen, Speicherung, Sicherheit |
| `src/renderer` | Oberfläche |
| `resources/data` | Namensstatistiken und Wortlisten |

## Quellen

Namensstatistiken: Bundesamt für Statistik (BFS), STATPOP 2025. Wortliste: enz/german-wordlist und Wikidata (CC0). Einzelheiten in [`resources/data/LICENSES.md`](resources/data/LICENSES.md). Sprachmodell: [syntriq/tarn-german-pii-base](https://huggingface.co/syntriq/tarn-german-pii-base) (Apache 2.0).
