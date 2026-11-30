# Kegel-Livestream-Analyse – Prototyp (Bahnprofil Neunkirchen)

Voraussetzungen: Python 3, ffmpeg, tesseract; `pip install opencv-python numpy pytesseract`

    python3 analyse.py aufnahme.mov --out wuerfe.csv

Erwartet ein Video im Stream-Layout von SK Neunkirchen (2032x1148 Bildschirmaufnahme oder 1080p, wird skaliert).
Dateien: analyse.py (Ablauf), speed.py + geo_fit.json (Geschwindigkeit, kalibriert), prep.py, cells.py (Feldpositionen), overlay.py (Spieler/Gesamt aus dem Overlay).
Kegelnummern: 1 Vorderkegel, 2/3 halb links/rechts vorne, 4 linke Ecke, 5 König, 6 rechte Ecke, 7/8 halb links/rechts hinten, 9 Hinterkegel.
