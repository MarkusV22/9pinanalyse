// 9pinanalyse – Auswertungskern (läuft im Browser und in Node)
// Alle Koordinaten beziehen sich auf das Referenzbild des Bahnprofils (z. B. 2032x1148).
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

  // img: {data (RGBA), width, height, x0, y0} – Ausschnitt mit Offset im Referenzbild
  function px(img, x, y, c) { return img.data[((y - img.y0) * img.width + (x - img.x0)) * 4 + c]; }

  function grayMean(img, x, y) {
    let s = 0;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const r = px(img, x + dx, y + dy, 0), g = px(img, x + dx, y + dy, 1), b = px(img, x + dx, y + dy, 2);
      s += 0.299 * r + 0.587 * g + 0.114 * b;
    }
    return s / 25;
  }

  // Kegelbild einer Bahn: 9 Kegel + Licht "Bahn bereit"
  function readDots(img, prof, lane) {
    const pts = prof.dots[lane];
    const v = pts.map(([x, y]) => grayMean(img, x, y));
    return { lit: v.slice(0, 9).map(x => x > prof.litThreshold), ready: v[9] > prof.litThreshold };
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
  function minFilter(a, w, h, k) { // Rechteck-Erosion, Rand ignoriert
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

  // rgb: Float32Array (w*h*3, gemittelte Bilder) des Geschwindigkeitsfelds
  function binarize(rgb, w, h, shear = 0.2, up = 4, frac = 0.5) {
    const s = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) {
      const r = rgb[i * 3], g = rgb[i * 3 + 1], b = rgb[i * 3 + 2];
      let v = g;
      if (r - g > 25) v = 0;
      else if (b > g - 5 && r > g - 5) v *= 0.4;
      s[i] = v;
    }
    const W = w * up, H = h * up;
    let u = resizeCubic(s, w, h, up);
    const bg = boxBlur(minFilter(u, W, H, 21), W, H, 21);
    for (let i = 0; i < u.length; i++) u[i] -= bg[i];
    const d = new Float32Array(W * H); // Schrägstellung der Ziffern entzerren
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

  // ---------- Wurferkennung ----------
  class Tracker {
    constructor(prof) { this.prof = prof; this.cur = {}; this.throws = []; }
    // t: Videozeit (s); dotsImg: Ausschnitt mit allen Kegelbildern; speedImg: Ausschnitt mit Geschwindigkeitsfeldern
    step(t, dotsImg, speedImg, lanePlayer) {
      const P = this.prof;
      for (const lane of P.lanes) {
        const { lit, ready } = readDots(dotsImg, P, lane);
        let c = this.cur[lane];
        if (!c && lit.some(Boolean) && !ready) {
          c = this.cur[lane] = { bahn: lane, t, fall: [], blink: false, buckets: {} };
        }
        if (!c) continue;
        if (ready) { this.finish(c, t, lanePlayer); delete this.cur[lane]; continue; }
        const n = lit.filter(Boolean).length;
        if (n === 9) c.blink = true;
        if (n >= c.fall.length) c.fall = lit.map((x, i) => x ? i + 1 : 0).filter(Boolean);
        const dt = t - c.t;
        if (speedImg && dt >= 0.8 && dt < 10) { // Bilder für Geschwindigkeit in 0,4-s-Gruppen mitteln
          const k = Math.floor((dt - 0.8) / 0.4), f = P.speedField[lane];
          const w = f[1] - f[0], h = f[3] - f[2];
          const b = c.buckets[k] || (c.buckets[k] = { sum: new Float32Array(w * h * 3), n: 0, w, h });
          for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let ch = 0; ch < 3; ch++)
            b.sum[(y * w + x) * 3 + ch] += px(speedImg, f[0] + x, f[2] + y, ch);
          b.n++;
        }
      }
    }
    finish(c, t, lanePlayer) {
      if (c.blink) c.fall = [1, 2, 3, 4, 5, 6, 7, 8, 9];
      const votes = {};
      for (const k in c.buckets) { const b = c.buckets[k];
        const avg = b.sum.map(v => v / b.n);
        const v = readSpeed(avg, b.w, b.h, this.prof, c.bahn);
        if (v !== null) votes[v] = (votes[v] || 0) + 1; }
      let sp = null, best = 0; for (const v in votes) if (votes[v] > best) { best = votes[v]; sp = parseFloat(v); }
      const pl = lanePlayer ? lanePlayer(c.bahn) : null;
      this.throws.push({ bahn: c.bahn, t: c.t, ende: t, kegel: c.fall, anzahl: c.fall.length,
        neuner: c.fall.length === 9, geschw: sp, spieler: pl ? pl.name : null, team: pl ? pl.team : null,
        vollstaendig: t !== null });
    }
    end(lanePlayer) { for (const l in this.cur) this.finish(this.cur[l], null, lanePlayer); this.cur = {};
      this.throws.sort((a, b) => a.t - b.t); return this.throws; }
  }

  const api = { Tracker, readDots, readSpeed, binarize, KEGEL };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.KegelCore = api;
})(typeof self !== 'undefined' ? self : this);
