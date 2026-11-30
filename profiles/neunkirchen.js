// Bahnprofil: SK FWT Composites Neunkirchen (Heimbahn)
// Koordinaten im Referenzbild 2032x1148 (Stream-Layout inkl. Overlay)
(function (root) {
  const P = {
    id: 'neunkirchen', name: 'Neunkirchen (Heimbahn)',
    ref: { w: 2032, h: 1148 },
    lanes: [1, 2, 3, 4],
    litThreshold: 160,
    region: [380, 1640, 190, 380],      // [x0,x1,y0,y1] Ausschnitt mit Kegelbildern + Geschwindigkeit
    calibRegion: [330, 1690, 150, 420], // größerer Suchbereich fürs Einmessen
    // Kegel 1..9 (1 Vorderkegel … 9 Hinterkegel) + Licht "Bahn bereit"
    dots: {
      1: [[527,335],[492,318],[561,319],[456,301],[525,301],[593,301],[489,283],[558,284],[522,266],[597,347]],
      2: [[851,339],[817,321],[885,322],[782,303],[851,305],[919,306],[816,286],[884,288],[850,270],[920,350]],
      3: [[1166,343],[1132,325],[1200,326],[1098,308],[1167,308],[1235,309],[1133,291],[1202,292],[1168,274],[1233,354]],
      4: [[1487,346],[1455,329],[1522,329],[1422,311],[1490,312],[1558,313],[1458,294],[1526,294],[1493,277],[1553,357]]
    },
    // Geschwindigkeitsfeld [x0,x1,y0,y1] und kalibrierte Ziffernzellen (im 4x entzerrten Bild)
    speedField: { 1: [435,481,205,235], 2: [766,811,208,238], 3: [1085,1132,212,242], 4: [1414,1456,215,245] },
    speedCells: {
      1: [[12,64,14,82],[64,114,14,90],[122,164,20,88]],
      2: [[12,56,16,80],[66,108,16,88],[114,158,16,90]],
      3: [[16,66,20,86],[64,114,20,92],[118,158,20,92]],
      4: [[0,40,28,102],[52,108,32,104],[98,142,30,104]]
    },
    speedBroken: [4], // Bahn 4 misst keine Geschwindigkeit (zeigt immer 0.0)
    // Score-Overlay: aktive Spieler stehen in den ersten zwei Zeilen, Bahn in Klammern
    overlay: { rows: [[66,98],[104,136]], left: [0,195], right: [1850,2032] },
    // Wurfzähler (Heim/Gast) im Overlay – ändert sich nur bei echten Würfen, nicht bei Probewürfen
    counter: [[406,483,51,99],[1556,1632,51,99]], counterThreshold: 4
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = P;
  else (root.KegelProfiles = root.KegelProfiles || {})[P.id] = P;
})(typeof self !== 'undefined' ? self : this);
