# 9pinanalyse

Wurf-für-Wurf-Analyse aus Kegel-Livestreams (Sportkegeln, 9 Kegel).
Die Web-App läuft komplett im Browser – das Video wird **nicht** hochgeladen.

**Online:** https://markusv22.github.io/9pinanalyse/

## Was erkannt wird
- Gefallene Kegel pro Wurf (Kegelbild der Hallenanzeige), Anzahl, Neuner, Fehlwürfe
- Volle und Abräumen (beim Abräumen zählen nur die neu gefallenen Kegel)
- Probewürfe (Wurfzähler im Overlay ändert sich nicht) – zählen nicht in die Statistik
- Durchgang, Satz (30 Würfe) und Wurfnummer
- Automatisches Einmessen: das Kegelbild wird im Video gesucht, auch wenn der Bildausschnitt etwas anders ist
- Stehen gebliebene Kegel (Vorderkegel, König, Ecken …)
- Spieler und Bahn (aus dem Score-Overlay des Streams per Texterkennung, ab 720p – sonst nach der Analyse eintragen)
- Kugelgeschwindigkeit (7-Segment-Anzeige der Halle, ab 720p)
- Auswertung pro Spieler: Würfe, Kegel, Schnitt, Neuner, Ø Geschwindigkeit, „welcher Kegel bleibt stehen“
- Export als CSV/JSON, Klick auf einen Wurf springt im Video dorthin

## Benutzung
1. Livestream-Aufnahme als MP4/MOV (H.264) speichern.
2. Seite öffnen, Video wählen, Bahnprofil wählen, optional Zeitraum (Von/Bis, z. B. 0:30:00 bis 0:50:00) setzen, „Analyse starten“.
   Mit ⏱ wird die aktuelle Videoposition übernommen. Beginnt der Zeitraum mitten im Satz, wird die Wurfnummer aus dem Kegelbild geschätzt (≈).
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

## Genauigkeit (Test: 1. Durchgang Neunkirchen – Leoben, 360p, 85 min)
- 74 Probewürfe und 4 × 120 Spielwürfe exakt erkannt
- 2.425 Kegel erkannt, laut Overlay 2.427
- Einzelne Satzsummen können um ein paar Kegel abweichen

## Bekannte Grenzen
- Bahn 4 in Neunkirchen misst keine Geschwindigkeit (Anzeige 0.0).
- Unter 720p keine Geschwindigkeit und keine automatische Namenserkennung.
- Treffpunkt/Lauflinie der Kugel noch nicht enthalten.
