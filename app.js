// 9pinanalyse – Oberfläche und Videoverarbeitung im Browser
(function () {
  'use strict';
  const $ = s => document.querySelector(s);
  const video = $('#video'), fileIn = $('#file'), startBtn = $('#start'), stopBtn = $('#stop');
  const rateSel = $('#rate'), profSel = $('#profile'), statusEl = $('#status'), bar = $('#bar');
  const KEGEL = KegelCore.KEGEL;
  let prof = null, T = null, running = false, tracker = null, lanes = {}, results = [], names = {};
  let ocrWorker = null, lastOv = null, lastOvT = -99, highRes = false;

  for (const id in KegelProfiles) profSel.add(new Option(KegelProfiles[id].name, id));

  fileIn.addEventListener('change', () => {
    const f = fileIn.files[0]; if (!f) return;
    video.src = URL.createObjectURL(f); video.muted = true;
    $('#filename').textContent = f.name + ' · ' + (f.size / 1e6).toFixed(0) + ' MB';
    startBtn.disabled = false; status('Video geladen. „Analyse starten“ drücken.');
  });
  video.addEventListener('loadedmetadata', () => {
    $('#filename').textContent += ` · ${video.videoWidth}×${video.videoHeight} · ${fmt(video.duration)}`;
    if (video.videoHeight < 700) status('Hinweis: Video unter 720p – Kegel und Probewürfe werden erkannt, Geschwindigkeit und Spielernamen nicht (Namen kannst du danach eintragen).', true);
  });
  video.addEventListener('error', () => status('Dieses Video kann der Browser nicht abspielen. Bitte als MP4 (H.264) speichern.', true));
  function status(t, err) { statusEl.textContent = t; statusEl.className = err ? 'err' : ''; }

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const clampRect = r => [Math.max(0, r[0]), Math.min(canvas.width, r[1]), Math.max(0, r[2]), Math.min(canvas.height, r[3])];
  function grab(r) {
    const [x0, x1, y0, y1] = clampRect(r), d = ctx.getImageData(x0, y0, x1 - x0, y1 - y0);
    return { data: d.data, width: x1 - x0, height: y1 - y0, x0, y0 };
  }
  // Zeitangaben: "75", "1:15", "0:01:15" oder "1:02:30"
  function parseTime(v) {
    v = (v || '').trim().replace(',', '.'); if (!v) return null;
    const p = v.split(':').map(Number); if (p.some(isNaN)) return NaN;
    return p.reduce((s, x) => s * 60 + x, 0);
  }
  const hms = s => `${Math.floor(s / 3600)}:${String(Math.floor(s % 3600 / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  $('#fromNow').addEventListener('click', () => { $('#from').value = hms(video.currentTime); });
  $('#toNow').addEventListener('click', () => { $('#to').value = hms(video.currentTime); });
  let RANGE = { from: 0, to: Infinity };
  const seek = t => new Promise(r => { video.addEventListener('seeked', r, { once: true }); video.currentTime = t; });

  // ---------- Einmessen ----------
  async function calibrateVideo() {
    const T0 = KegelCore.makeT(prof, canvas.width, canvas.height);
    const cr = clampRect(KegelCore.rect(T0, prof.calibRegion));
    const reg = { x0: cr[0], y0: cr[2], w: cr[1] - cr[0], h: cr[3] - cr[2] };
    const mn = new Float32Array(reg.w * reg.h).fill(255), mx = new Float32Array(reg.w * reg.h);
    // Proben im gewählten Zeitraum (mind. 10 Minuten, damit genug Lichter wechseln)
    let a = RANGE.from, b = Math.min(RANGE.to, video.duration);
    if (b - a < 600) { const m = (a + b) / 2; a = Math.max(0, m - 300); b = Math.min(video.duration, a + 600); }
    b = Math.min(b, a + 1800);
    const N = 80;
    for (let i = 0; i < N && running; i++) {
      await seek(a + (b - a) * (i + 0.5) / N);
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const d = ctx.getImageData(reg.x0, reg.y0, reg.w, reg.h).data;
      for (let k = 0; k < reg.w * reg.h; k++) {
        const g = .299 * d[k * 4] + .587 * d[k * 4 + 1] + .114 * d[k * 4 + 2];
        if (g < mn[k]) mn[k] = g; if (g > mx[k]) mx[k] = g;
      }
      bar.style.width = (i / N * 100).toFixed(0) + '%'; status(`Video wird eingemessen … ${i + 1}/${N}`);
    }
    const range = mx.map((v, k) => v - mn[k]);
    return KegelCore.calibrate(range, reg, prof, canvas.width, canvas.height);
  }

  // ---------- Overlay: Spieler + Bahn per Texterkennung (nur ab 720p) ----------
  async function getWorker() {
    if (!ocrWorker) { status('Texterkennung wird geladen …'); ocrWorker = await Tesseract.createWorker('deu'); }
    return ocrWorker;
  }
  function ovRect(xr, yr) { return clampRect(KegelCore.rect(T, [xr[0], xr[1], yr[0], yr[1]])); }
  function cropCanvas(r, scale) {
    const [x0, x1, y0, y1] = r, c = document.createElement('canvas'); c.width = (x1 - x0) * scale; c.height = (y1 - y0) * scale;
    const g = c.getContext('2d'); g.imageSmoothingQuality = 'high';
    g.drawImage(canvas, x0, y0, x1 - x0, y1 - y0, 0, 0, c.width, c.height);
    const d = g.getImageData(0, 0, c.width, c.height), a = d.data, hist = new Array(256).fill(0);
    for (let i = 0; i < a.length; i += 4) { const v = (a[i] * .299 + a[i + 1] * .587 + a[i + 2] * .114) | 0; a[i] = v; hist[v]++; }
    const tot = a.length / 4; let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
    let sB = 0, wB = 0, best = 0, th = 128;
    for (let i = 0; i < 256; i++) { wB += hist[i]; if (!wB) continue; const wF = tot - wB; if (!wF) break;
      sB += i * hist[i]; const mB = sB / wB, mF = (sum - sB) / wF, v = wB * wF * (mB - mF) ** 2; if (v > best) { best = v; th = i; } }
    for (let i = 0; i < a.length; i += 4) { const v = a[i] > th ? 0 : 255; a[i] = a[i + 1] = a[i + 2] = v; a[i + 3] = 255; }
    g.putImageData(d, 0, 0); return c;
  }
  function overlayChanged(t) {
    const o = prof.overlay, sig = [];
    for (const yr of o.rows) for (const xr of [o.left, o.right]) {
      const [x0, x1, y0, y1] = ovRect(xr, yr), d = ctx.getImageData(x0, y0, x1 - x0, y1 - y0).data; let s = 0;
      for (let i = 0; i < d.length; i += 16) s += d[i] + d[i + 1]; sig.push(s / (d.length / 16));
    }
    if (lastOv && t - lastOvT < 90 && sig.every((v, i) => Math.abs(v - lastOv[i]) < 3)) return false;
    lastOv = sig; lastOvT = t; return true;
  }
  async function readOverlay() {
    const w = await getWorker(), o = prof.overlay, found = {}, scale = Math.max(2, Math.round(2400 / canvas.width));
    for (const yr of o.rows) for (const side of ['left', 'right']) {
      const { data } = await w.recognize(cropCanvas(ovRect(o[side], yr), scale));
      const txt = data.text.replace(/\n/g, ' ').trim();
      const m = side === 'left' ? txt.match(/\((\d)\)\s*(.+)/) : txt.match(/(.+?)\s*\((\d)\)/);
      if (!m) continue;
      const lane = +(side === 'left' ? m[1] : m[2]), name = (side === 'left' ? m[2] : m[1]).replace(/[^\p{L}\s.\-']/gu, '').trim();
      if (lane >= 1 && lane <= 4 && name.length > 2) found[lane] = { name, team: side === 'left' ? 'Heim' : 'Gast' };
    }
    Object.assign(lanes, found); renderLanes();
  }
  function renderLanes() {
    $('#lanes').innerHTML = highRes ? prof.lanes.map(l => `<span class="chip">Bahn ${l}: <b>${lanes[l] ? lanes[l].name : '–'}</b></span>`).join('') : '';
  }

  // ---------- Hauptlauf ----------
  startBtn.addEventListener('click', start);
  stopBtn.addEventListener('click', () => { running = false; video.pause(); finish(); });

  async function start() {
    prof = KegelProfiles[profSel.value];
    const f = parseTime($('#from').value), t2 = parseTime($('#to').value);
    if (Number.isNaN(f) || Number.isNaN(t2)) { status('Zeitangabe nicht verstanden – bitte z. B. 0:45:00 oder 45:00 eingeben.', true); return; }
    RANGE = { from: Math.max(0, f || 0), to: t2 == null ? Infinity : t2 };
    if (RANGE.to <= RANGE.from + 30) { status('„Bis“ muss mindestens 30 Sekunden nach „Von“ liegen.', true); return; }
    if (video.readyState < 2) await new Promise(r => video.addEventListener('loadeddata', r, { once: true }));
    canvas.width = video.videoWidth; canvas.height = video.videoHeight; highRes = video.videoHeight >= 700;
    lanes = {}; results = []; names = {}; lastOv = null; lastOvT = -99; tracker = null;
    $('#results').hidden = true; startBtn.disabled = true; stopBtn.disabled = false; running = true;
    video.pause(); video.playbackRate = 1;
    T = await calibrateVideo();
    if (!running) return;
    if (T.quality < 40) status('Achtung: Die Kegelbild-Anzeige wurde im Video nicht sicher gefunden – passt das Bahnprofil zu diesem Video?', true);
    tracker = new KegelCore.Tracker(prof, T, { speed: highRes });
    const R = clampRect(KegelCore.rect(T, prof.region)), CNT = prof.counter.map(r => clampRect(KegelCore.rect(T, r)));
    await seek(RANGE.from);
    video.playbackRate = +rateSel.value;
    let lastT = -1, busy = false, lastCheck = -99, lastCnt = -99, prevCnt = null;
    const onFrame = async (now, meta) => {
      if (!running) return;
      const t = meta ? meta.mediaTime : video.currentTime;
      if (!busy && t > lastT) {
        lastT = t; busy = true;
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        tracker.step(t, grab(R), l => lanes[l]);
        if (t - lastCnt >= 2) { // Wurfzähler im Overlay: Änderung = echter Wurf (bei Probewürfen bleibt er stehen)
          lastCnt = t;
          const cur = CNT.map(r => grab(r).data);
          if (prevCnt) { let s = 0, n = 0;
            cur.forEach((d, k) => { for (let i = 0; i < d.length; i += 4) { s += Math.abs(d[i] - prevCnt[k][i]) + Math.abs(d[i + 1] - prevCnt[k][i + 1]) + Math.abs(d[i + 2] - prevCnt[k][i + 2]); n += 3; } });
            tracker.counterSample(t, s / n > prof.counterThreshold); }
          prevCnt = cur;
        }
        if (highRes && t - lastCheck >= 2) { lastCheck = t;
          if (overlayChanged(t)) { video.pause(); await readOverlay(); if (running) video.play(); } }
        const end = Math.min(RANGE.to, video.duration || Infinity);
        bar.style.width = (isFinite(end) ? (t - RANGE.from) / (end - RANGE.from) * 100 : 0).toFixed(1) + '%';
        status(`Analysiere … ${fmt(t)} / ${fmt(end)} · ${tracker.count} Würfe erkannt`);
        busy = false;
      }
      if (video.ended || t >= RANGE.to) { if (running) { running = false; video.pause(); finish(); } return; }
      if ('requestVideoFrameCallback' in video) video.requestVideoFrameCallback(onFrame); else setTimeout(() => onFrame(0, null), 30);
    };
    video.addEventListener('ended', () => { if (running) { running = false; finish(); } }, { once: true });
    if (highRes) await getWorker();
    if ('requestVideoFrameCallback' in video) video.requestVideoFrameCallback(onFrame); else setTimeout(() => onFrame(0, null), 30);
    video.play();
  }

  function finish() {
    if (!tracker) { startBtn.disabled = false; stopBtn.disabled = true; return; }
    results = tracker.end();
    for (const r of results) if (!r.probe && r.spieler) { const k = key(r); if (!names[k]) names[k] = { name: r.spieler, team: r.team }; }
    startBtn.disabled = false; stopBtn.disabled = true; bar.style.width = '100%';
    const g = results.filter(r => !r.probe);
    const rng = RANGE.from > 0 || isFinite(RANGE.to) ? ` im Zeitraum ${hms(RANGE.from)}–${isFinite(RANGE.to) ? hms(Math.min(RANGE.to, video.duration)) : 'Ende'}` : '';
    status(`Fertig: ${g.length} Spielwürfe, ${results.length - g.length} Probewürfe erkannt${rng}.`);
    render();
  }

  // ---------- Darstellung ----------
  const key = r => `${r.durchgang}-${r.satz}-${r.bahn}`;
  const who = r => r.probe ? null : (names[key(r)] && names[key(r)].name) || null;
  const fmt = s => isFinite(s) ? `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}` : '–';
  const dec = (v, n = 1) => v.toFixed(n).replace('.', ',');
  const POS = { 1: [50, 88], 2: [32, 70], 3: [68, 70], 4: [14, 52], 5: [50, 52], 6: [86, 52], 7: [32, 34], 8: [68, 34], 9: [50, 16] };
  function pinSvg(r, size = 46) {
    return `<svg viewBox="0 0 100 104" width="${size}" height="${size}">` + Object.entries(POS).map(([k, [x, y]]) => {
      const c = r.kegel.includes(+k) ? 'down' : r.vorher.includes(+k) ? 'before' : 'up';
      return `<circle cx="${x}" cy="${y}" r="9" class="${c}"><title>${k} ${KEGEL[k]}</title></circle>`; }).join('') + '</svg>';
  }
  function heatSvg(rate) {
    return `<svg viewBox="0 0 100 104" width="120" height="125">` + Object.entries(POS).map(([k, [x, y]]) => {
      const r = rate[k] || 0;
      return `<circle cx="${x}" cy="${y}" r="10" fill="rgba(255,99,71,${0.12 + r * 0.88})" stroke="#fff3" />` +
        `<text x="${x}" y="${y + 3.5}" text-anchor="middle" font-size="9" fill="#fff">${Math.round(r * 100)}</text>`;
    }).join('') + '</svg>';
  }
  function stats(rs) {
    const v = rs.filter(r => r.phase === 'Volle'), a = rs.filter(r => r.phase === 'Abräumen');
    const sum = x => x.reduce((s, r) => s + r.anzahl, 0);
    const sp = rs.map(r => r.geschw).filter(Boolean);
    const stand = {}; for (const r of v) for (let k = 1; k <= 9; k++) if (!r.kegel.includes(k)) stand[k] = (stand[k] || 0) + 1;
    const rate = {}; for (const k in stand) rate[k] = stand[k] / Math.max(1, v.length);
    return { n: rs.length, ges: sum(rs), volle: sum(v), abr: sum(a), fw: rs.filter(r => r.anzahl === 0).length,
      neuner: v.filter(r => r.neuner).length, speed: sp.length ? sp.reduce((x, y) => x + y, 0) / sp.length : null, rate };
  }
  function render() {
    $('#results').hidden = false;
    const game = results.filter(r => !r.probe);
    const combos = [...new Set(game.map(r => `${r.durchgang}-${r.satz}`))];
    $('#names').innerHTML = `<table class="names"><thead><tr><th>Durchgang / Satz</th>${prof.lanes.map(l => `<th>Bahn ${l}</th>`).join('')}</tr></thead><tbody>` +
      combos.map(c => { const [d, s] = c.split('-');
        const rel = game.some(r => r.satzRelativ && `${r.durchgang}-${r.satz}` === c);
        return `<tr><td>${rel ? `${s}. Satz im Zeitraum` : `${d}. Durchgang · Satz ${s}`}</td>${prof.lanes.map(l => { const k = `${c}-${l}`;
          return `<td><input data-k="${k}" value="${names[k] ? names[k].name : ''}" placeholder="Spieler" list="namelist"></td>`; }).join('')}</tr>`; }).join('') +
      `</tbody></table><datalist id="namelist">${[...new Set(Object.values(names).map(n => n.name))].map(n => `<option value="${n}">`).join('')}</datalist>`;
    document.querySelectorAll('#names input').forEach(inp => inp.addEventListener('change', () => {
      const v = inp.value.trim(); if (v) names[inp.dataset.k] = { name: v, team: (names[inp.dataset.k] || {}).team || '' }; else delete names[inp.dataset.k];
      renderStats(); renderTable();
    }));
    renderStats(); renderTable();
  }
  function renderStats() {
    const game = results.filter(r => !r.probe), by = {};
    for (const r of game) (by[who(r) || (r.satzRelativ ? `Bahn ${r.bahn} · Satz ${r.satz} im Zeitraum` : `Bahn ${r.bahn} · D${r.durchgang} S${r.satz}`)] ||= []).push(r);
    const t = stats(game);
    $('#total').innerHTML = `<b>${t.n}</b> Spielwürfe · <b>${t.ges}</b> Kegel (Volle ${t.volle} · Abräumen ${t.abr}) · <b>${t.fw}</b> Fehlwürfe · ${results.length - game.length} Probewürfe`;
    $('#players').innerHTML = Object.entries(by).map(([name, rs]) => { const s = stats(rs);
      return `<div class="card"><h3>${name}</h3><div class="sub">Bahn ${[...new Set(rs.map(r => r.bahn))].join(', ')} · ${s.n} Würfe</div>
        <div class="kpis"><div><b>${s.ges}</b><span>Gesamt</span></div><div><b>${s.volle}</b><span>Volle</span></div>
        <div><b>${s.abr}</b><span>Abräumen</span></div><div><b>${s.fw}</b><span>Fehlw.</span></div>
        <div><b>${s.neuner}</b><span>Neuner</span></div><div><b>${s.speed ? dec(s.speed) : '–'}</b><span>Ø Geschw.</span></div></div>
        <div class="heat">${heatSvg(s.rate)}<p>In die Vollen: wie oft blieb welcher Kegel stehen (in %)</p></div></div>`; }).join('');
  }
  function renderTable() {
    const showP = $('#showProbe').checked;
    $('#tbody').innerHTML = results.filter(r => showP || !r.probe).map(r => `<tr class="${r.probe ? 'probe' : ''}" data-t="${r.t}">
      <td><a href="#" class="jump">${fmt(r.t)}</a></td><td>${r.probe ? '<span class="tag p">Probe</span>' : r.satzRelativ ? `<span title="Satz im gewählten Zeitraum">Z${r.satz}</span>` : `${r.durchgang}/${r.satz}`}</td>
      <td>${r.wurf ? (r.satzRelativ ? '≈' : '') + r.wurf : '–'}</td><td class="small">${r.phase}</td><td>${r.bahn}</td><td>${who(r) || '–'}</td>
      <td class="num">${r.anzahl}${r.neuner ? ' <span class="tag">Neuner</span>' : ''}${!r.probe && r.anzahl === 0 ? ' <span class="tag warn">FW</span>' : ''}</td>
      <td>${pinSvg(r)}</td>
      <td class="small">${[1,2,3,4,5,6,7,8,9].filter(k => !r.kegel.includes(k) && !r.vorher.includes(k)).map(k => KEGEL[k]).join(', ') || '–'}</td>
      <td class="num">${r.geschw ? dec(r.geschw) : '–'}</td>
      <td>${r.vollstaendig ? '' : '<span class="tag warn">unvollständig</span>'}</td></tr>`).join('');
    document.querySelectorAll('.jump').forEach(a => a.addEventListener('click', e => {
      e.preventDefault(); video.playbackRate = 1; video.currentTime = Math.max(0, +a.closest('tr').dataset.t - 1.5); video.play();
      video.scrollIntoView({ behavior: 'smooth', block: 'center' }); }));
  }
  $('#showProbe').addEventListener('change', renderTable);

  function download(name, text, type) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
  }
  $('#csv').addEventListener('click', () => {
    const head = ['Videozeit', 'Probe', 'Durchgang', 'Satz', 'Wurf', 'Phase', 'Bahn', 'Spieler', 'Kegel', 'Gefallene Kegel', 'Vorher gefallen', 'Neuner', 'Fehlwurf', 'Stehen geblieben', 'Geschwindigkeit', 'Vollständig'];
    const rows = results.map(r => [fmt(r.t), r.probe ? 'ja' : '', r.durchgang || '', r.satz || '', r.wurf || '', r.phase, r.bahn, who(r) || '', r.anzahl,
      r.kegel.join(' '), r.vorher.join(' '), r.neuner ? 'ja' : '', !r.probe && r.anzahl === 0 ? 'ja' : '',
      [1,2,3,4,5,6,7,8,9].filter(k => !r.kegel.includes(k) && !r.vorher.includes(k)).map(k => KEGEL[k]).join(', '),
      r.geschw ? dec(r.geschw) : '', r.vollstaendig ? 'ja' : 'nein']);
    download('wuerfe.csv', '﻿' + [head, ...rows].map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(';')).join('\n'), 'text/csv');
  });
  $('#json').addEventListener('click', () => download('wuerfe.json', JSON.stringify(results.map(r => ({ ...r, spieler: who(r) })), null, 2), 'application/json'));
})();
