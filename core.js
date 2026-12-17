// 9pinanalyse – Auswertungskern (läuft im Browser und in Node)
// Profilkoordinaten beziehen sich auf das Referenzbild des Bahnprofils (z. B. 2032x1148).
// Das Video wird in seiner eigenen Auflösung gelesen; eine Transformation (Einmessung) bildet
// Referenz- auf Videokoordinaten ab.
(function (root) {
  'use strict';

  const SEG = {
    '1111110': '0', '0110000': '1', '1101101': '2', '1111001': '3', '0110011': '4',
    '1011011': '5', '1011111': '6', '1110000': '7', '1111111': '8', '1111011': '9', '0000000': ''
  };
  const PTS = [[.5, .07], [.86, .29], [.86, .71], [.5, .93], [.14, .71], [.14, .29], [.5, .5]];
  const ALLOWED = [new Set(['', '1', '2', '3', '4', '5']), new Set('0123456789'), new Set('0123456789')];
  const KEGEL = { 1: 'Vorderkegel', 2: 'halb links vorne', 3: 'halb rechts vorne', 4: 'linke Ecke', 5: 'König',
    6: 'rechte Ecke', 7: 'halb links hinten', 8: 'halb rechts hinten', 9: 'Hinterkegel' };

  // ---------- Transformation Referenz -> Video ----------
  function makeT(prof, vw, vh, f = 1, dx = 0, dy = 0) {
    return { sx: vw / prof.ref.w, sy: vh / prof.ref.h, f, dx, dy, cx: prof.ref.w / 2, cy: prof.ref.h / 4 };
  }
  function tx(T, x) { return ((x - T.cx) * T.f + T.cx + T.dx) * T.sx; }
  function ty(T, y) { return ((y - T.cy) * T.f + T.cy + T.dy) * T.sy; }
  function rect(T, r) {
    return [Math.floor(tx(T, r[0])), Math.ceil(tx(T, r[1])), Math.floor(ty(T, r[2])), Math.ceil(ty(T, r[3]))];
  }

  // img: {data (RGBA), width, height, x0, y0} – Ausschnitt mit Offset in Videokoordinaten
  function px(img, x, y, c) {
    x = Math.min(Math.max(x, img.x0), img.x0 + img.width - 1); y = Math.min(Math.max(y, img.y0), img.y0 + img.height - 1);
    return img.data[((y - img.y0) * img.width + (x - img.x0)) * 4 + c];
  }
  function gray(img, x, y) { return 0.299 * px(img, x, y, 0) + 0.587 * px(img, x, y, 1) + 0.114 * px(img, x, y, 2); }
  function graySample(img, x, y, r) { // bilinear, gemittelt über Fenster mit Radius r (Videopixel)
    let s = 0, n = 0;
    for (let dy = -r; dy <= r + 1e-9; dy += 0.5) for (let dx = -r; dx <= r + 1e-9; dx += 0.5) {
      const X = x + dx, Y = y + dy, ix = Math.floor(X), iy = Math.floor(Y), fx = X - ix, fy = Y - iy;
      s += gray(img, ix, iy) * (1 - fx) * (1 - fy) + gray(img, ix + 1, iy) * fx * (1 - fy) +
           gray(img, ix, iy + 1) * (1 - fx) * fy + gray(img, ix + 1, iy + 1) * fx * fy; n++;
    }
    return s / n;
  }
  function readDots(img, prof, T, lane) {
    const r = Math.max(0.5, Math.round(4 * T.sx * T.f) / 2);
    const v = prof.dots[lane].map(([x, y]) => graySample(img, tx(T, x), ty(T, y), r));
    return { lit: v.slice(0, 9).map(x => x > prof.litThreshold), ready: v[9] > prof.litThreshold, v };
  }

  // ---------- Einmessen: Kegelbild-Lichter im Video finden ----------
  // range: Float32Array (w*h) = Helligkeitsumfang (max-min) über viele Bilder für Ausschnitt reg {x0,y0,w,h}
  // Sucht die 4 Kegelbilder im ganzen Bild (Lage und Größe frei), dann Feinabgleich.
  // range: Helligkeitsumfang (max-min) über viele Bilder für den Ausschnitt reg {x0,y0,w,h} (am besten das ganze Bild).
  // Bewertet wird der Kontrast: Lichtpunkte flackern, die Tafel dazwischen bleibt ruhig.
  function calibrate(range0, reg, prof, vw, vh) {
    const pos = [], neg = [];
    for (const l of prof.lanes) prof.dots[l].forEach(([x, y], i) => {
      pos.push([x, y]); if (i < 9) { neg.push([x - 17, y]); neg.push([x + 17, y]); } });
    // 1) Grobsuche auf verkleinerter Karte
    const D = Math.max(1, Math.round(reg.w / 400)), w = Math.floor(reg.w / D), h = Math.floor(reg.h / D);
    let small = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let m = 0;
      for (let j = 0; j < D; j++) for (let i = 0; i < D; i++) m += range0[(y * D + j) * reg.w + x * D + i];
      small[y * w + x] = m / (D * D); }
    small = boxBlur(small, w, h, 3);
    let best = { score: -1e9 };
    for (let f = 0.5; f <= 1.75; f *= 1.02) {
      const T0 = makeT(prof, vw, vh, f, 0, 0);
      const P = pos.map(([x, y]) => [(tx(T0, x) - reg.x0) / D, (ty(T0, y) - reg.y0) / D]);
      const N = neg.map(([x, y]) => [(tx(T0, x) - reg.x0) / D, (ty(T0, y) - reg.y0) / D]);
      const all = P.concat(N), mnx = Math.min(...all.map(p => p[0])), mxx = Math.max(...all.map(p => p[0]));
      const mny = Math.min(...all.map(p => p[1])), mxy = Math.max(...all.map(p => p[1]));
      const Pi = P.map(([x, y]) => [Math.round(x), Math.round(y)]), Ni = N.map(([x, y]) => [Math.round(x), Math.round(y)]);
      for (let oy = Math.ceil(1 - mny); oy <= Math.floor(h - 2 - mxy); oy++)
        for (let ox = Math.ceil(1 - mnx); ox <= Math.floor(w - 2 - mxx); ox++) {
          let sp = 0, sn = 0;
          for (const [x, y] of Pi) sp += small[(y + oy) * w + x + ox];
          for (const [x, y] of Ni) sn += small[(y + oy) * w + x + ox];
          const sc = sp / Pi.length - sn / Ni.length;
          if (sc > best.score) best = { score: sc, f, dx: ox * D / T0.sx, dy: oy * D / T0.sy };
        }
    }
    // 2) Feinabgleich in voller Auflösung
    const k = Math.max(3, 2 * Math.round(4 * best.f * vw / prof.ref.w) + 1);
    const range = boxBlur(range0, reg.w, reg.h, k);
    const val = (x, y) => {
      const ix = Math.round(x) - reg.x0, iy = Math.round(y) - reg.y0;
      if (ix < 0 || iy < 0 || ix >= reg.w || iy >= reg.h) return 0;
      return range[iy * reg.w + ix];
    };
    const score = T0 => { let sp = 0, sn = 0;
      for (const [x, y] of pos) sp += val(tx(T0, x), ty(T0, y));
      for (const [x, y] of neg) sn += val(tx(T0, x), ty(T0, y));
      return sp / pos.length - sn / neg.length; };
    const b0 = best, st = Math.max(0.5, prof.ref.w / vw / b0.f) / 2; // ca. ½ Videopixel in Referenzeinheiten
    best = { score: -1e9 };
    for (let f = b0.f * 0.97; f <= b0.f * 1.0301; f += b0.f * 0.0025)
      for (let dy = b0.dy - 2.5 * D / (vh / prof.ref.h); dy <= b0.dy + 2.5 * D / (vh / prof.ref.h); dy += st)
        for (let dx = b0.dx - 2.5 * D / (vw / prof.ref.w); dx <= b0.dx + 2.5 * D / (vw / prof.ref.w); dx += st) {
          const sc = score(makeT(prof, vw, vh, f, dx, dy)); if (sc > best.score) best = { score: sc, f, dx, dy };
        }
    const T = makeT(prof, vw, vh, best.f, best.dx, best.dy);
    T.quality = best.score; // Kontrast Lichtpunkte vs. Tafel
    return T;
  }

  // ---------- Geschwindigkeits-Anzeige (7-Segment) ----------
  function cubicW(t) { const a = -0.75; t = Math.abs(t);
    if (t <= 1) return ((a + 2) * t - (a + 3)) * t * t + 1;
    if (t < 2) return ((a * t - 5 * a) * t + 8 * a) * t - 4 * a; return 0; }
  function resizeCubic(src, w, h, f) {
    const W = w * f, H = h * f, out = new Float32Array(W * H);
    const cl = (v, m) => v < 0 ? 0 : v > m ? m : v;
    for (let y = 0; y < H; y++) {
      const sy = (y + 0.5) / f - 0.5, iy = Math.floor(sy), fy = sy - iy;
      const wy = [cubicW(fy + 1), cubicW(fy), cubicW(1 - fy), cubicW(2 - fy)];
      for (let x = 0; x < W; x++) {
        const sx = (x + 0.5) / f - 0.5, ix = Math.floor(sx), fx = sx - ix;
        const wx = [cubicW(fx + 1), cubicW(fx), cubicW(1 - fx), cubicW(2 - fx)];
        let s = 0;
        for (let j = 0; j < 4; j++) { const yy = cl(iy - 1 + j, h - 1);
          for (let i = 0; i < 4; i++) s += wy[j] * wx[i] * src[yy * w + cl(ix - 1 + i, w - 1)]; }
        out[y * W + x] = s;
      }
    }
    return out;
  }
  function minFilter(a, w, h, k) {
    const r = k >> 1, t = new Float32Array(w * h), o = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let m = Infinity;
      for (let i = Math.max(0, x - r); i <= Math.min(w - 1, x + r); i++) m = Math.min(m, a[y * w + i]); t[y * w + x] = m; }
    for (let x = 0; x < w; x++) for (let y = 0; y < h; y++) { let m = Infinity;
      for (let j = Math.max(0, y - r); j <= Math.min(h - 1, y + r); j++) m = Math.min(m, t[j * w + x]); o[y * w + x] = m; }
    return o;
  }
  function refl(i, n) { while (i < 0 || i >= n) { if (i < 0) i = -i; if (i >= n) i = 2 * n - 2 - i; } return i; }
  function boxBlur(a, w, h, k) {
    const r = k >> 1, t = new Float32Array(w * h), o = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let s = 0;
      for (let i = -r; i <= r; i++) s += a[y * w + refl(x + i, w)]; t[y * w + x] = s / k; }
    for (let x = 0; x < w; x++) for (let y = 0; y < h; y++) { let s = 0;
      for (let j = -r; j <= r; j++) s += t[refl(y + j, h) * w + x]; o[y * w + x] = s / k; }
    return o;
  }
  function percentile(a, p) {
    const s = Float32Array.from(a).sort(); const i = (s.length - 1) * p / 100, lo = Math.floor(i);
    return s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (i - lo);
  }
  function binarize(rgb, w, h, shear = 0.2, up = 4, frac = 0.5) {
    const s = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) {
      const r = rgb[i * 3], g = rgb[i * 3 + 1], b = rgb[i * 3 + 2];
      let v = g;
      if (r - g > 25) v = 0; else if (b > g - 5 && r > g - 5) v *= 0.4;
      s[i] = v;
    }
    const W = w * up, H = h * up;
    const u = resizeCubic(s, w, h, up);
    const bg = boxBlur(minFilter(u, W, H, 21), W, H, 21);
    for (let i = 0; i < u.length; i++) u[i] -= bg[i];
    const d = new Float32Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let sx = x - shear * y + shear * H / 2; sx = Math.min(Math.max(sx, 0), W - 1);
      const ix = Math.floor(sx), fx = sx - ix, ix2 = Math.min(ix + 1, W - 1);
      d[y * W + x] = u[y * W + ix] * (1 - fx) + u[y * W + ix2] * fx;
    }
    const hi = percentile(d, 99);
    if (hi < 15) return null;
    const bin = new Uint8Array(W * H);
    for (let i = 0; i < d.length; i++) bin[i] = d[i] > frac * hi ? 1 : 0;
    return { bin, W, H };
  }
  function readSpeed(rgb, w, h, prof, lane) {
    const B = binarize(rgb, w, h);
    if (!B) return null;
    let out = '';
    prof.speedCells[lane].forEach(([xa, xb, ya, yb], ci) => {
      const cw = xb - xa, ch = yb - ya; let pat = '';
      for (const [fx, fy] of PTS) {
        const cx = Math.floor(xa + fx * cw), cy = Math.floor(ya + fy * ch);
        let s = 0, n = 0;
        for (let y = Math.max(0, cy - 4); y <= cy + 4 && y < B.H; y++)
          for (let x = Math.max(0, cx - 4); x <= cx + 4 && x < B.W; x++) { s += B.bin[y * B.W + x]; n++; }
        pat += (s / n > 0.45) ? '1' : '0';
      }
      let best = null, be = 99;
      for (const p in SEG) { if (!ALLOWED[ci].has(SEG[p])) continue;
        let e = 0; for (let k = 0; k < 7; k++) if (p[k] !== pat[k]) e++;
        if (e < be) { be = e; best = p; } }
      out += SEG[best];
    });
    if (out.length < 2) return null;
    return parseFloat(out.slice(0, -1) + '.' + out.slice(-1));
  }
  function speedPatch(img, prof, T, lane) { // Feld in Referenzgröße ausschneiden (bilinear)
    const [X0, X1, Y0, Y1] = prof.speedField[lane], w = X1 - X0, h = Y1 - Y0, out = new Float32Array(w * h * 3);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const vx = tx(T, X0 + x + 0.5) - 0.5, vy = ty(T, Y0 + y + 0.5) - 0.5, ix = Math.floor(vx), iy = Math.floor(vy), fx = vx - ix, fy = vy - iy;
      for (let c = 0; c < 3; c++)
        out[(y * w + x) * 3 + c] = px(img, ix, iy, c) * (1 - fx) * (1 - fy) + px(img, ix + 1, iy, c) * fx * (1 - fy) +
          px(img, ix, iy + 1, c) * (1 - fx) * fy + px(img, ix + 1, iy + 1, c) * fx * fy;
    }
    return { rgb: out, w, h };
  }

  // ---------- Wurferkennung ----------
  // Ein Wurf: Licht "Bahn bereit" geht aus, bis es wieder angeht (mind. minDur s).
  // Gefallene Kegel = neu aufleuchtende Lichter. Beim Abräumen bleiben die schon gefallenen an.
  class Tracker {
    constructor(prof, T, opts = {}) {
      this.prof = prof; this.T = T; this.cur = {}; this.raw = []; this.counter = [];
      this.prevReady = {}; this.lastLit = {}; this.minDur = opts.minDur || 2.0;
      this.speed = !!opts.speed; this.lastT = 0; this.live = {}; this.onThrow = opts.onThrow || null;
    }
    get count() { return this.raw.length; }
    step(t, img, lanePlayer) {
      const P = this.prof; this.lastT = t;
      for (const lane of P.lanes) {
        const { lit, ready } = readDots(img, P, this.T, lane);
        this.live[lane] = { lit, ready, t, wurf: !!this.cur[lane] };
        const on = new Set(); lit.forEach((x, i) => { if (x) on.add(i); });
        if (this.prevReady[lane] === undefined) { this.prevReady[lane] = ready; this.lastLit[lane] = on; continue; }
        let c = this.cur[lane];
        const prevReady = this.prevReady[lane];
        if (!c) {
          if (!ready && prevReady) {
            c = this.cur[lane] = { bahn: lane, t, vor: new Set(this.lastLit[lane] || []), reset: false, blink: false,
              max: new Set(), buckets: {}, spieler: lanePlayer ? lanePlayer(lane) : null };
          } else this.lastLit[lane] = on;
        }
        if (c) {
          if (on.size === 9) c.blink = true;
          if (!c.blink && c.vor.size && [...c.vor].some(k => !on.has(k))) c.reset = true;
          if (on.size < 9 && on.size >= c.max.size) c.max = on;
          const dt = t - c.t;
          if (this.speed && dt >= 0.8 && dt < 10) {
            const k = Math.floor((dt - 0.8) / 0.4), p = speedPatch(img, P, this.T, lane);
            const b = c.buckets[k] || (c.buckets[k] = { sum: new Float32Array(p.rgb.length), n: 0, w: p.w, h: p.h });
            for (let i = 0; i < p.rgb.length; i++) b.sum[i] += p.rgb[i]; b.n++;
          }
          if (ready) {
            if (t - c.t >= this.minDur) { c.ende = t; this.raw.push(c); if (this.onThrow) this.onThrow(this.evalThrow(c)); }
            delete this.cur[lane]; this.lastLit[lane] = on;
          }
        }
        this.prevReady[lane] = ready;
      }
    }
    counterSample(t, changed) { this.counter.push([t, changed]); }

    // Ergebnis eines abgeschlossenen Wurfs berechnen
    evalThrow(c) {
      const P = this.prof;
      if (c.reset && !c.blink && [...c.max].every(k => c.vor.has(k))) c.reset = false; // Anzeige nur neu aufgebaut
      const art = c.vor.size === 0 ? '?' : (c.reset ? 'V' : 'A'); // V: Bild zurückgesetzt, A: gefallene bleiben (Abräumen)
      const vor = c.reset ? new Set() : c.vor;
      const after = c.blink ? new Set([0, 1, 2, 3, 4, 5, 6, 7, 8]) : (c.reset ? c.max : new Set([...c.max, ...vor]));
      const neu = [...after].filter(k => !vor.has(k)).sort((a, b) => a - b);
      let sp = null;
      if (this.speed && !(P.speedBroken || []).includes(c.bahn)) {
        const votes = {};
        for (const k in c.buckets) { const b = c.buckets[k];
          const v = readSpeed(b.sum.map(x => x / b.n), b.w, b.h, P, c.bahn);
          if (v !== null && v > 15 && v < 60) votes[v] = (votes[v] || 0) + 1; }
        let best = 0; for (const v in votes) if (votes[v] > best) { best = votes[v]; sp = parseFloat(v); }
      }
      c.buckets = null; // Speicher freigeben
      return c.result = { bahn: c.bahn, t: c.t, ende: c.ende, vorher: [...vor].map(k => k + 1).sort((a, b) => a - b), kegel: neu.map(k => k + 1),
        anzahl: neu.length, neuner: neu.length === 9, geschw: sp,
        spieler: c.spieler ? c.spieler.name : null, team: c.spieler ? c.spieler.team : null, vollstaendig: !c.offen, art };
    }

    end() {
      for (const l in this.cur) { const c = this.cur[l]; if (this.lastT - c.t >= this.minDur) { c.ende = this.lastT; c.offen = true; this.raw.push(c); } }
      this.cur = {};
      const out = [];
      for (const c of this.raw) out.push(c.result || this.evalThrow(c));
      out.sort((a, b) => a.t - b.t);
      this.classify(out);
      return out.filter(w => !w.ignorieren);
    }

    // Probewürfe: Wurfzähler im Overlay ändert sich nicht. Danach Durchgang / Satz / Wurf nummerieren.
    classify(out) {
      const C = this.counter, hasC = C.length > 5;
      for (const w of out) w.probe = hasC ? !C.some(([t, ch]) => ch && t >= w.t - 2 && t <= w.ende + 30) : false;
      for (const lane of this.prof.lanes) {
        const L = out.filter(w => w.bahn === lane), p = L.map(w => w.probe);
        L.forEach((w, i) => { let n = 0, m = 0; // Probewürfe kommen in Blöcken -> glätten
          for (let j = Math.max(0, i - 2); j <= Math.min(L.length - 1, i + 2); j++) { m++; if (p[j]) n++; }
          w.probe = n * 2 > m; });
        // Bahn-Reset zwischen Probe und Spiel: 0 Kegel, lange "Wurf"-Dauer -> kein Wurf
        L.forEach((w, i) => { if (!w.probe && i > 0 && L[i - 1].probe && w.anzahl === 0 && w.ende - w.t > 10) w.ignorieren = true; });
        // Spielwürfe in zusammenhängende Blöcke (Durchgänge) teilen
        const blocks = []; let cur = null, prevProbe = null;
        for (const w of L) {
          if (w.ignorieren) continue;
          if (w.probe) { cur = null; prevProbe = true; continue; }
          if (!cur) { cur = { nachProbe: prevProbe === true, w: [] }; blocks.push(cur); }
          cur.w.push(w); prevProbe = false;
        }
        let dg = 0;
        for (const b of blocks) {
          dg = Math.max(dg + 1, 1);
          // Versatz o: Wurf i hat Satzposition (i+o) mod 30; Volle = 0..14, Abräumen = 15..29
          // Satzposition je Wurf per Viterbi: normal +1; fehlender Wurf (+2) oder Fehlerkennung (+0) kosten extra.
          // Hinweise: vorher gefallene Kegel noch an (A) => Abräumen, lange Pause => Satzwechsel.
          const W = b.w, n = W.length, INF = 1e9;
          const em = (w, i, pos) => {
            let c = 0;
            // Volle (Wurf 1–16): Bild ist vor dem Wurf leer. Abräumen (17–30): gefallene Kegel bleiben meist an.
            if (w.art === 'A' && pos <= 15) c += 3;
            if (w.art !== 'A' && pos >= 16) c += 0.6;
            const gap = i > 0 ? w.t - W[i - 1].ende : 0;
            if (gap > 90) c += pos === 0 ? -1 : 1.5;
            return c;
          };
          let cost = new Array(30).fill(INF); const back = [];
          for (let p = 0; p < 30; p++) cost[p] = (b.nachProbe ? (p === 0 ? 0 : INF) : (p === 0 ? 0 : 0.5)) + em(W[0], 0, p);
          for (let i = 1; i < n; i++) {
            const nc = new Array(30).fill(INF), bk = new Array(30).fill(0);
            for (let p = 0; p < 30; p++) {
              for (const [d, pen] of [[1, 0], [2, 3], [0, 3]]) {
                const q = (p - d + 30) % 30, v = cost[q] + pen;
                if (v < nc[p]) { nc[p] = v; bk[p] = q; }
              }
              nc[p] += em(W[i], i, p);
            }
            back.push(bk); cost = nc;
          }
          let p = cost.indexOf(Math.min(...cost)); const pos = new Array(n);
          for (let i = n - 1; i >= 0; i--) { pos[i] = p; if (i > 0) p = back[i - 1][p]; }
          let satz = 1, dgi = dg;
          W.forEach((w, i) => {
            if (i > 0 && pos[i] <= pos[i - 1] && !(pos[i] === pos[i - 1])) { satz++; if (satz > 4 && b.nachProbe) { satz = 1; dgi++; } }
            w.durchgang = dgi; w.satz = satz; w.wurf = pos[i] + 1; w.phase = w.wurf <= 15 ? 'Volle' : 'Abräumen';
            w.satzRelativ = !b.nachProbe; w.unsicher = i > 0 && pos[i] === pos[i - 1];
          });
          dg = b.w[b.w.length - 1].durchgang;
        }
        for (const w of L) if (w.probe) { w.durchgang = null; w.satz = null; w.wurf = null; w.phase = 'Probe'; }
      }
    }
  }

  const api = { Tracker, readDots, readSpeed, binarize, calibrate, makeT, tx, ty, rect, KEGEL };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.KegelCore = api;
})(typeof self !== 'undefined' ? self : this);
