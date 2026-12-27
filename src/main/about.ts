import { app } from 'electron'

/** The Federal Statistical Office requires its attribution to be shown in the app. */
const CREDITS = `Namen in Dokumenten anonymisieren und wieder zurückführen. Alles bleibt auf diesem Computer.

Namensstatistiken: Bundesamt für Statistik (BFS), STATPOP 2025: «Männliche Vornamen der Bevölkerung nach Jahrgang, Schweiz, 2025» (bfs.admin.ch/asset/de/36752513), «Weibliche Vornamen der Bevölkerung nach Jahrgang, Schweiz, 2025» (bfs.admin.ch/asset/de/36752506), «Nachnamen der ständigen Wohnbevölkerung nach Sprachregion, 2025» (bfs.admin.ch/asset/de/36752522), «Nachnamen der ständigen Wohnbevölkerung nach Gemeinde, 2025» (bfs.admin.ch/asset/de/36752523). Daten aggregiert, gefiltert und umformatiert.

Wortliste: enz/german-wordlist (CC0), Wikidata (CC0).
Sprachmodell: syntriq/tarn-german-pii-base (Apache 2.0).
Weitere Lizenzen liegen im Programmpaket unter Contents/Resources/licenses.`

export function setAboutPanel(): void {
  app.setAboutPanelOptions({ applicationName: 'Anonymisierer 2000', applicationVersion: app.getVersion(), version: '', copyright: '', credits: CREDITS })
}
