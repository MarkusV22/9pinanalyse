# 9pinanalyse

Wurf-für-Wurf-Analyse aus Kegel-Livestreams (Sportkegeln, 9 Kegel).
Die Web-App läuft komplett im Browser – das Video wird **nicht** hochgeladen.

**Online:** https://markusv22.github.io/9pinanalyse/

## Was erkannt wird
- Gefallene Kegel pro Wurf (Kegelbild der Hallenanzeige), Anzahl, Neuner
- Stehen gebliebene Kegel (Vorderkegel, König, Ecken …)
- Spieler und Bahn (aus dem Score-Overlay des Streams, per Texterkennung)
- Kugelgeschwindigkeit (7-Segment-Anzeige der Halle)
- Auswertung pro Spieler: Würfe, Kegel, Schnitt, Neuner, Ø Geschwindigkeit, „welcher Kegel bleibt stehen“
- Export als CSV/JSON, Klick auf einen Wurf springt im Video dorthin

## Benutzung
1. Livestream-Aufnahme als MP4/MOV (H.264) speichern.
2. Seite öffnen, Video wählen, Bahnprofil wählen, „Analyse starten“.
3. Tab während der Analyse sichtbar lassen (4× Tempo: ein 2,5-Stunden-Spiel dauert ca. 40 Minuten).

## Bahnprofile
Jede Halle hat ein eigenes Profil in `profiles/` (Positionen von Kegelbild, Anzeigen und Overlay im Bild).
Bisher: **Neunkirchen** (Heimbahn). Weitere Hallen werden als eigene Datei ergänzt und in `index.html` eingebunden.

## Aufbau
- `index.html` – Oberfläche
- `app.js` – Videoverarbeitung im Browser, Texterkennung (tesseract.js), Darstellung
- `core.js` – Erkennung (Kegelbild, Wurferkennung, Geschwindigkeit)
- `profiles/neunkirchen.js` – Bahnprofil Neunkirchen
- `tools/python/` – ursprünglicher Python-Prototyp (Kommandozeile)

## Bekannte Grenzen
- Bahn 4 in Neunkirchen misst keine Geschwindigkeit (Anzeige 0.0).
- Abräumen-Phase noch nicht mit echtem Video getestet.
- Treffpunkt/Lauflinie der Kugel noch nicht enthalten.
