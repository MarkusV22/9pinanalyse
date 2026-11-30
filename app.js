// 9pinanalyse – Oberfläche und Videoverarbeitung im Browser
(function () {
  'use strict';
  const $ = s => document.querySelector(s);
  const video = $('#video'), fileIn = $('#file'), startBtn = $('#start'), stopBtn = $('#stop');
  const rateSel = $('#rate'), profSel = $('#profile'), statusEl = $('#status'), bar = $('#bar');
  const KEGEL = KegelCore.KEGEL;
  let prof = null, running = false, tracker = null, lanes = {}, results = [], ocrWorker = null, lastOv = null, lastOvT = -99;

  for (const id in KegelProfiles) profSel.add(new Option(KegelProfiles[id].name, id));

  fileIn.addEventListener('change', () => {
    const f = fileIn.files[0]; if (!f) return;
    video.src = URL.createObjectURL(f); video.muted = true;
    $('#filename').textContent = f.name + ' · ' + (f.size / 1e6).toFixed(0) + ' MB';
    startBtn.disabled = false; status('Video geladen. „Analyse starten“ drücken.');
  });
  video.addEventListener('error', () => status('Dieses Video kann der Browser nicht abspielen. Bitte als MP4 (H.264) speichern.', true));

  function status(t, err) { statusEl.textContent = t; statusEl.className = err ? 'err' : ''; }

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  // ---------- Overlay: Spieler + Bahn per Texterkennung ----------
  async function getWorker() {
    if (!ocrWorker) { status('Texterkennung wird geladen …'); ocrWorker = await Tesseract.createWorker('deu'); }
    return ocrWorker;
  }
  function cropCanvas(x0, x1, y0, y1, scale = 3) {
    const c = document.createElement('canvas'); c.width = (x1 - x0) * scale; c.height = (y1 - y0) * scale;
    const g = c.getContext('2d'); g.imageSmoothingQuality = 'high';
    g.drawImage(canvas, x0, y0, x1 - x0, y1 - y0, 0, 0, c.width, c.height);
    const d = g.getImageData(0, 0, c.width, c.height), a = d.data, hist = new Array(256).fill(0);
    for (let i = 0; i < a.length; i += 4) { const v = (a[i] * .299 + a[i + 1] * .587 + a[i + 2] * .114) | 0; a[i] = v; hist[v]++; }
    // Otsu-Schwelle, weiße Schrift auf blau -> schwarz auf weiß
    const tot = a.length / 4; let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
    let sB = 0, wB = 0, best = 0, th = 128;
    for (let i = 0; i < 256; i++) { wB += hist[i]; if (!wB) continue; const wF = tot - wB; if (!wF) break;
      sB += i * hist[i]; const mB = sB / wB, mF = (sum - sB) / wF, v = wB * wF * (mB - mF) ** 2; if (v > best) { best = v; th = i; } }
    for (let i = 0; i < a.length; i += 4) { const v = a[i] > th ? 0 : 255; a[i] = a[i + 1] = a[i + 2] = v; a[i + 3] = 255; }
    g.putImageData(d, 0, 0); return c;
  }
  function overlaySignature() {
    const o = prof.overlay; const parts = [];
    for (const [y0, y1] of o.rows) for (const [x0, x1] of [o.left, o.right]) {
      const d = ctx.getImageData(x0, y0, x1 - x0, y1 - y0).data; let s = 0;
      for (let i = 0; i < d.length; i += 16) s += d[i] + d[i + 1]; parts.push(s / (d.length / 16));
    }
    return parts;
  }
  function overlayChanged(t) {
    const sig = overlaySignature();
    if (lastOv && t - lastOvT < 60 && sig.every((v, i) => Math.abs(v - lastOv[i]) < 3)) return false;
    lastOv = sig; lastOvT = t; return true;
  }
  async function readOverlay() {
    const w = await getWorker(); const o = prof.overlay; const found = {};
    for (const [y0, y1] of o.rows) {
      for (const side of ['left', 'right']) {
        const [x0, x1] = o[side];
        const { data } = await w.recognize(cropCanvas(x0, x1, y0, y1));
        const txt = data.text.replace(/\n/g, ' ').trim();
        const m = side === 'left' ? txt.match(/\((\d)\)\s*(.+)/) : txt.match(/(.+?)\s*\((\d)\)/);
        if (!m) continue;
        const lane = +(side === 'left' ? m[1] : m[2]), name = (side === 'left' ? m[2] : m[1]).replace(/[^\p{L}\s.\-']/gu, '').trim();
        if (lane >= 1 && lane <= 4 && name.length > 2) found[lane] = { name, team: side === 'left' ? 'Heim' : 'Gast' };
      }
    }
    Object.assign(lanes, found); renderLanes();
  }
  function renderLanes() {
    $('#lanes').innerHTML = prof.lanes.map(l => `<span class="chip">Bahn ${l}: <b>${lanes[l] ? lanes[l].name : '–'}</b></span>`).join('');
  }

  // ---------- Hauptschleife ----------
  startBtn.addEventListener('click', start);
  stopBtn.addEventListener('click', () => { running = false; video.pause(); finish(); });

  async function start() {
    prof = KegelProfiles[profSel.value];
    canvas.width = prof.ref.w; canvas.height = prof.ref.h;
    tracker = new KegelCore.Tracker(prof); lanes = {}; results = []; lastOv = null;
    $('#results').hidden = true; startBtn.disabled = true; stopBtn.disabled = false; running = true;
    if (video.readyState < 2) await new Promise(r => video.addEventListener('loadeddata', r, { once: true }));
    if (video.currentTime > 0) { const sk = new Promise(r => video.addEventListener('seeked', r, { once: true })); video.currentTime = 0; await sk; }
    if (Math.abs(video.videoWidth / video.videoHeight - prof.ref.w / prof.ref.h) > 0.03)
      status('Achtung: Seitenverhältnis passt nicht zum Bahnprofil – Ergebnisse prüfen.', true);
    video.playbackRate = +rateSel.value;
    const R = prof.region; let lastT = -1, busy = false, lastCheck = -99;
    const onFrame = async (now, meta) => {
      if (!running) return;
      const t = meta ? meta.mediaTime : video.currentTime;
      if (!busy && t > lastT) {
        lastT = t; busy = true;
        ctx.drawImage(video, 0, 0, prof.ref.w, prof.ref.h);
        const d = ctx.getImageData(R.x, R.y, R.w, R.h);
        const img = { data: d.data, width: R.w, height: R.h, x0: R.x, y0: R.y };
        tracker.step(t, img, img, l => lanes[l]);
        if (t - lastCheck >= 2) { lastCheck = t;
          if (overlayChanged(t)) { video.pause(); await readOverlay(); if (running) video.play(); } }
        const p = video.duration ? t / video.duration : 0;
        bar.style.width = (p * 100).toFixed(1) + '%';
        status(`Analysiere … ${fmt(t)} / ${fmt(video.duration)} · ${tracker.throws.length} Würfe erkannt`);
        busy = false;
      }
      if (video.ended) { running = false; finish(); return; }
      if ('requestVideoFrameCallback' in video) video.requestVideoFrameCallback(onFrame);
      else setTimeout(() => onFrame(0, null), 33);
    };
    video.addEventListener('ended', () => { if (running) { running = false; finish(); } }, { once: true });
    if ('requestVideoFrameCallback' in video) video.requestVideoFrameCallback(onFrame); else setTimeout(() => onFrame(0, null), 33);
    await getWorker(); video.play();
  }

  function finish() {
    if (!tracker) return;
    results = tracker.end(l => lanes[l]);
    for (const r of results) if (prof.speedBroken && prof.speedBroken.includes(r.bahn)) r.geschw = null;
    const cnt = {}; for (const r of results) { const k = r.spieler || 'Bahn ' + r.bahn; r.wurf = cnt[k] = (cnt[k] || 0) + 1; }
    startBtn.disabled = false; stopBtn.disabled = true; bar.style.width = '100%';
    status(`Fertig: ${results.length} Würfe erkannt.`);
    render();
  }

  // ---------- Darstellung ----------
  const fmt = s => isFinite(s) ? `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}` : '–';
  const POS = { 1: [50, 88], 2: [32, 70], 3: [68, 70], 4: [14, 52], 5: [50, 52], 6: [86, 52], 7: [32, 34], 8: [68, 34], 9: [50, 16] };
  function pinSvg(fallen, size = 46) {
    return `<svg viewBox="0 0 100 104" width="${size}" height="${size}">` + Object.entries(POS).map(([k, [x, y]]) =>
      `<circle cx="${x}" cy="${y}" r="9" class="${fallen.includes(+k) ? 'down' : 'up'}"><title>${k} ${KEGEL[k]}</title></circle>`).join('') + '</svg>';
  }
  function heatSvg(rate) { // Anteil "stehen geblieben" je Kegel
    return `<svg viewBox="0 0 100 104" width="120" height="125">` + Object.entries(POS).map(([k, [x, y]]) => {
      const r = rate[k] || 0;
      return `<circle cx="${x}" cy="${y}" r="10" fill="rgba(255,99,71,${0.12 + r * 0.88})" stroke="#fff3" />` +
        `<text x="${x}" y="${y + 3.5}" text-anchor="middle" font-size="9" fill="#fff">${Math.round(r * 100)}</text>`;
    }).join('') + '</svg>';
  }
  function render() {
    $('#results').hidden = false;
    const by = {};
    for (const r of results) (by[r.spieler || 'Bahn ' + r.bahn] ||= []).push(r);
    $('#players').innerHTML = Object.entries(by).map(([name, rs]) => {
      const done = rs.filter(r => r.vollstaendig), sum = done.reduce((s, r) => s + r.anzahl, 0);
      const sp = done.map(r => r.geschw).filter(v => v), avg = sp.length ? (sp.reduce((a, b) => a + b, 0) / sp.length).toFixed(1).replace('.', ',') : '–';
      const stand = {}; for (const r of done) for (let k = 1; k <= 9; k++) if (!r.kegel.includes(k)) stand[k] = (stand[k] || 0) + 1;
      const rate = {}; for (const k in stand) rate[k] = stand[k] / Math.max(1, done.length);
      return `<div class="card"><h3>${name}</h3><div class="sub">${rs[0].team || ''} · Bahn ${[...new Set(rs.map(r => r.bahn))].join(', ')}</div>
        <div class="kpis"><div><b>${done.length}</b><span>Würfe</span></div><div><b>${sum}</b><span>Kegel</span></div>
        <div><b>${done.length ? (sum / done.length).toFixed(2).replace('.', ',') : '–'}</b><span>Schnitt</span></div>
        <div><b>${done.filter(r => r.neuner).length}</b><span>Neuner</span></div><div><b>${avg}</b><span>Ø Geschw.*</span></div></div>
        <div class="heat">${heatSvg(rate)}<p>Wie oft blieb welcher Kegel stehen (in %)</p></div></div>`;
    }).join('');
    $('#tbody').innerHTML = results.map((r, i) => `<tr data-t="${r.t}">
      <td><a href="#" class="jump">${fmt(r.t)}</a></td><td>${r.bahn}</td><td>${r.spieler || '–'}</td><td>${r.wurf}</td>
      <td class="num">${r.anzahl}${r.neuner ? ' <span class="tag">Neuner</span>' : ''}</td><td>${pinSvg(r.kegel)}</td>
      <td class="small">${[1,2,3,4,5,6,7,8,9].filter(k => !r.kegel.includes(k)).map(k => KEGEL[k]).join(', ') || '–'}</td>
      <td class="num">${r.geschw ? r.geschw.toFixed(1).replace('.', ',') : '–'}</td>
      <td>${r.vollstaendig ? '' : '<span class="tag warn">unvollständig</span>'}</td></tr>`).join('');
    document.querySelectorAll('.jump').forEach(a => a.addEventListener('click', e => {
      e.preventDefault(); video.playbackRate = 1; video.currentTime = Math.max(0, +a.closest('tr').dataset.t - 1.5); video.play();
      video.scrollIntoView({ behavior: 'smooth', block: 'center' }); }));
  }

  function download(name, text, type) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
  }
  $('#csv').addEventListener('click', () => {
    const head = ['Videozeit', 'Bahn', 'Spieler', 'Team', 'Wurf', 'Kegel', 'Gefallene Kegel', 'Neuner', 'Stehen geblieben', 'Geschwindigkeit', 'Vollständig'];
    const rows = results.map(r => [fmt(r.t), r.bahn, r.spieler || '', r.team || '', r.wurf, r.anzahl, r.kegel.join(' '), r.neuner ? 'ja' : '',
      [1,2,3,4,5,6,7,8,9].filter(k => !r.kegel.includes(k)).map(k => KEGEL[k]).join(', '),
      r.geschw ? r.geschw.toFixed(1).replace('.', ',') : '', r.vollstaendig ? 'ja' : 'nein']);
    download('wuerfe.csv', '﻿' + [head, ...rows].map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(';')).join('\n'), 'text/csv');
  });
  $('#json').addEventListener('click', () => download('wuerfe.json', JSON.stringify(results, null, 2), 'application/json'));
})();
