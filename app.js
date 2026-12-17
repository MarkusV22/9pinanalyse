// 9pinanalyse – Oberfläche und Videoverarbeitung im Browser
// Quellen: YouTube-Link (eingebettet + Tab-Freigabe) oder lokale Videodatei.
(function () {
  'use strict';
  const $ = s => document.querySelector(s);
  const video = $('#video'), fileIn = $('#file'), startBtn = $('#start'), stopBtn = $('#stop');
  const rateSel = $('#rate'), profSel = $('#profile'), statusEl = $('#status'), bar = $('#bar');
  const KEGEL = KegelCore.KEGEL;
  let prof = null, T = null, running = false, tracker = null, lanes = {}, results = [], names = {};
  let ocrWorker = null, lastOv = null, lastOvT = -99, highRes = false, src = null, mode = 'yt';

  for (const id in KegelProfiles) profSel.add(new Option(KegelProfiles[id].name, id));
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  function status(t, err) { statusEl.textContent = t; statusEl.className = err ? 'err' : ''; }
  const fmt = s => isFinite(s) ? `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}` : '–';
  const hms = s => `${Math.floor(s / 3600)}:${String(Math.floor(s % 3600 / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  function parseTime(v) { // "75", "1:15", "0:01:15", "1:02:30"
    v = (v || '').trim().replace(',', '.'); if (!v) return null;
    const p = v.split(':').map(Number); if (p.some(isNaN)) return NaN;
    return p.reduce((s, x) => s * 60 + x, 0);
  }
  function setRates(list, def) {
    rateSel.innerHTML = ''; for (const [v, l] of list) rateSel.add(new Option(l, v));
    rateSel.value = String(def);
  }

  // ---------- Quelle: Videodatei ----------
  const fileSource = {
    kind: 'file',
    get width() { return video.videoWidth; }, get height() { return video.videoHeight; },
    get duration() { return video.duration; }, get live() { return false; },
    time() { return video.currentTime; },
    async ready() { if (video.readyState < 2) await new Promise(r => video.addEventListener('loadeddata', r, { once: true })); },
    seek(t) { return new Promise(r => { video.addEventListener('seeked', r, { once: true }); video.currentTime = t; }); },
    play(rate) { video.playbackRate = rate; return video.play(); },
    pause() { video.pause(); },
    ended() { return video.ended; },
    draw(ctx) { ctx.drawImage(video, 0, 0, ctx.canvas.width, ctx.canvas.height); },
    onFrame(cb) { if ('requestVideoFrameCallback' in video) video.requestVideoFrameCallback(cb); else setTimeout(cb, 30); },
    stop() {}
  };

  // ---------- Quelle: YouTube (eingebettet, über Tab-Freigabe gelesen) ----------
  let ytPlayer = null, ytReady = null;
  const cap = document.createElement('video'); cap.muted = true; cap.playsInline = true;
  let capStream = null, capCrop = null, capRel = null; // capRel: Videobereich relativ zum Player [fx,fy,fw,fh]
  function ytId(u) {
    u = (u || '').trim();
    const m = u.match(/(?:youtu\.be\/|v=|\/live\/|\/embed\/|\/shorts\/)([A-Za-z0-9_-]{11})/) || u.match(/^([A-Za-z0-9_-]{11})$/);
    return m ? m[1] : null;
  }
  function ytStart(u) { const m = (u || '').match(/[?&#]t=(\d+h)?(\d+m)?(\d+)s?/); if (!m) return null;
    return (parseInt(m[1]) || 0) * 3600 + (parseInt(m[2]) || 0) * 60 + (parseInt(m[3]) || 0); }
  function apiReady() {
    return new Promise(r => { if (window.YT && YT.Player) return r();
      const prev = window.onYouTubeIframeAPIReady; window.onYouTubeIframeAPIReady = () => { prev && prev(); r(); }; });
  }
  async function loadYouTube() {
    const id = ytId($('#ytUrl').value);
    if (!id) { status('Das sieht nicht nach einem YouTube-Link aus. Beispiel: https://www.youtube.com/watch?v=…', true); return; }
    status('YouTube wird geladen …');
    await apiReady();
    $('#ytwrap').hidden = false;
    if (ytPlayer) { ytPlayer.destroy(); ytPlayer = null; $('#ytwrap').insertAdjacentHTML('afterbegin', '<div id="yt"></div>'); }
    ytReady = new Promise(res => {
      ytPlayer = new YT.Player('yt', {
        videoId: id, width: '100%', height: '100%',
        playerVars: { controls: 1, rel: 0, modestbranding: 1, iv_load_policy: 3, playsinline: 1, fs: 0, disablekb: 1 },
        events: { onReady: () => { ytPlayer.mute(); res(); },
          onError: e => status(`YouTube meldet Fehler ${e.data} – ist das Video öffentlich und darf eingebettet werden?`, true) }
      });
    });
    await ytReady;
    const st = ytStart($('#ytUrl').value); if (st && !$('#from').value) $('#from').value = hms(st);
    const d = ytPlayer.getVideoData ? ytPlayer.getVideoData() : {};
    $('#filename').textContent = (d.title || 'YouTube-Video') + (ytSource.live ? ' · Livestream' : ` · ${hms(ytPlayer.getDuration() || 0)}`);
    startBtn.disabled = false;
    status('Video geladen. Zeitraum wählen (optional) und „Analyse starten“ drücken.');
  }
  async function startCapture() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia)
      throw new Error('Dieser Browser kann keinen Tab freigeben. Bitte Chrome oder Edge am Computer verwenden.');
    status('Bitte im Browser-Dialog „Diesen Tab teilen“ bestätigen …');
    capStream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 30 }, width: { ideal: 3840 }, height: { ideal: 2160 } }, audio: false,
      preferCurrentTab: true, selfBrowserSurface: 'include', surfaceSwitching: 'exclude', monitorTypeSurfaces: 'exclude'
    });
    const track = capStream.getVideoTracks()[0];
    track.addEventListener('ended', () => { if (running) { status('Tab-Freigabe wurde beendet – Analyse gestoppt.', true); stopRun(); } });
    capCrop = null;
    if (window.CropTarget && track.cropTo) { // nur den Videobereich übertragen
      try { await track.cropTo(await CropTarget.fromElement($('#ytwrap'))); } catch (e) { capCrop = 'manual'; }
    } else capCrop = 'manual';
    cap.srcObject = capStream; await cap.play();
    for (let i = 0; i < 50 && !cap.videoWidth; i++) await sleep(100);
    if (!cap.videoWidth) throw new Error('Kein Bild von der Tab-Freigabe erhalten.');
  }
  // Schwarze Ränder abschneiden: Bereich suchen, in dem wirklich Video zu sehen ist
  function findContent() {
    const base = capCrop === 'manual' ? manualRect() : [0, 0, cap.videoWidth, cap.videoHeight];
    const W = Math.round(base[2]), H = Math.round(base[3]), c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(cap, base[0], base[1], base[2], base[3], 0, 0, W, H);
    const d = g.getImageData(0, 0, W, H).data, bright = (x, y) => { const i = (y * W + x) * 4; return Math.max(d[i], d[i + 1], d[i + 2]) > 30; };
    const rowOk = y => { let n = 0; for (let x = 0; x < W; x += 4) if (bright(x, y)) n++; return n > W / 4 * 0.05; };
    const colOk = x => { let n = 0; for (let y = 0; y < H; y += 4) if (bright(x, y)) n++; return n > H / 4 * 0.05; };
    let y0 = 0, y1 = H - 1, x0 = 0, x1 = W - 1;
    while (y0 < H / 3 && !rowOk(y0)) y0++; while (y1 > H * 2 / 3 && !rowOk(y1)) y1--;
    while (x0 < W / 3 && !colOk(x0)) x0++; while (x1 > W * 2 / 3 && !colOk(x1)) x1--;
    return [x0 / W, y0 / H, (x1 - x0 + 1) / W, (y1 - y0 + 1) / H];
  }
  function capRect() { // aktueller Videobereich im übertragenen Bild – folgt dem Player, falls sich die Seite verschiebt
    const b = capCrop === 'manual' ? manualRect() : [0, 0, cap.videoWidth, cap.videoHeight];
    return [b[0] + capRel[0] * b[2], b[1] + capRel[1] * b[3], capRel[2] * b[2], capRel[3] * b[3]];
  }
  function manualRect() { // Ausschnitt des Players im freigegebenen Tab (ohne Region Capture)
    const r = $('#ytwrap').getBoundingClientRect(), s = cap.videoWidth / window.innerWidth;
    return [r.left * s, r.top * s, r.width * s, r.height * s];
  }
  const ytSource = {
    kind: 'yt',
    get width() { return Math.round(capRect()[2]); },
    get height() { return Math.round(capRect()[3]); },
    get duration() { return ytPlayer ? ytPlayer.getDuration() : NaN; },
    get live() { const d = ytPlayer && ytPlayer.getVideoData ? ytPlayer.getVideoData() : {}; return !!d.isLive; },
    time() { return ytPlayer.getCurrentTime(); },
    async ready() { await ytReady; },
    async seek(t) { // im Abspielen springen (pausiert zeigt YouTube Einblendungen)
      ytPlayer.seekTo(t, true); ytPlayer.playVideo();
      let last = -1;
      for (let i = 0; i < 80; i++) { await sleep(100);
        const c = ytPlayer.getCurrentTime();
        if (ytPlayer.getPlayerState() === 1 && Math.abs(c - t) < 5 && last >= 0 && c > last) break; // läuft wieder an der neuen Stelle
        last = c; }
      await new Promise(r => this.onFrame(() => r()));
    },
    play(rate) { ytPlayer.setPlaybackRate(Math.min(2, rate)); ytPlayer.playVideo(); },
    pause() { ytPlayer.pauseVideo(); },
    ended() { return ytPlayer.getPlayerState() === 0; },
    draw(ctx) { const [x, y, w, h] = capRect(); ctx.drawImage(cap, x, y, w, h, 0, 0, ctx.canvas.width, ctx.canvas.height); },
    onFrame(cb) { if ('requestVideoFrameCallback' in cap) cap.requestVideoFrameCallback(cb); else setTimeout(cb, 33); },
    stop() { if (capStream) capStream.getTracks().forEach(t => t.stop()); capStream = null; $('#ytshield').hidden = true; }
  };

  // ---------- Umschalten YouTube / Datei ----------
  function setMode(m) {
    mode = m;
    document.querySelectorAll('.tab').forEach(b => b.classList.toggle('active', b.dataset.src === m));
    $('#srcYt').hidden = m !== 'yt'; $('#srcFile').hidden = m !== 'file';
    $('#ytwrap').hidden = m !== 'yt' || !ytPlayer; video.hidden = m !== 'file' || !video.src; $('#ytHint').hidden = m !== 'yt';
    if (m === 'yt') setRates([[1, '1× (Livestream / genau)'], [2, '2× (schnellstes bei YouTube)']], 2);
    else setRates([[2, '2× (genauer)'], [4, '4×'], [8, '8×'], [16, '16× (nur bei 360p/480p)']], 4);
    startBtn.disabled = m === 'yt' ? !ytPlayer : !video.src;
  }
  document.querySelectorAll('.tab').forEach(b => b.addEventListener('click', () => setMode(b.dataset.src)));
  $('#ytLoad').addEventListener('click', loadYouTube);
  $('#ytUrl').addEventListener('keydown', e => { if (e.key === 'Enter') loadYouTube(); });
  setMode('yt');

  fileIn.addEventListener('change', () => {
    const f = fileIn.files[0]; if (!f) return;
    video.src = URL.createObjectURL(f); video.muted = true; video.hidden = false;
    $('#filename').textContent = f.name + ' · ' + (f.size / 1e6).toFixed(0) + ' MB';
    startBtn.disabled = false; status('Video geladen. „Analyse starten“ drücken.');
  });
  video.addEventListener('loadedmetadata', () => {
    $('#filename').textContent += ` · ${video.videoWidth}×${video.videoHeight} · ${fmt(video.duration)}`;
    if (video.videoHeight < 700) status('Hinweis: Video unter 720p – Kegel und Probewürfe werden erkannt, Geschwindigkeit und Spielernamen nicht (Namen kannst du danach eintragen).', true);
  });
  video.addEventListener('error', () => { if (mode === 'file') status('Dieses Video kann der Browser nicht abspielen. Bitte als MP4 (H.264) speichern.', true); });
  const curTime = () => mode === 'yt' ? (ytPlayer ? ytPlayer.getCurrentTime() : 0) : video.currentTime;
  $('#fromNow').addEventListener('click', () => { $('#from').value = hms(curTime()); });
  $('#toNow').addEventListener('click', () => { $('#to').value = hms(curTime()); });

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const clampRect = r => [Math.max(0, r[0]), Math.min(canvas.width, r[1]), Math.max(0, r[2]), Math.min(canvas.height, r[3])];
  function grab(r) {
    const [x0, x1, y0, y1] = clampRect(r), d = ctx.getImageData(x0, y0, x1 - x0, y1 - y0);
    return { data: d.data, width: x1 - x0, height: y1 - y0, x0, y0 };
  }
  let RANGE = { from: 0, to: Infinity };
  let liveList = [], liveFlash = {}, liveLast = 0, liveDirty = false, liveSig = '', liveLogN = -1;
  window.__9pin = { canvas, get T() { return T; } }; // zur Fehlersuche

  // ---------- Einmessen ----------
  function newRange() { // ganzes Bild – die Anzeige wird überall gesucht
    const reg = { x0: 0, y0: 0, w: canvas.width, h: canvas.height };
    return { reg, mn: new Float32Array(reg.w * reg.h).fill(255), mx: new Float32Array(reg.w * reg.h) };
  }
  function accumulate(R) {
    src.draw(ctx);
    const d = ctx.getImageData(R.reg.x0, R.reg.y0, R.reg.w, R.reg.h).data;
    for (let k = 0; k < R.reg.w * R.reg.h; k++) {
      const g = .299 * d[k * 4] + .587 * d[k * 4 + 1] + .114 * d[k * 4 + 2];
      if (g < R.mn[k]) R.mn[k] = g; if (g > R.mx[k]) R.mx[k] = g;
    }
  }
  async function calibrateVideo() {
    const R = newRange();
    if (src.live) { // Livestream: 2 Minuten zusehen
      const t0 = performance.now();
      while (running && performance.now() - t0 < 120000) {
        accumulate(R); await sleep(500);
        bar.style.width = ((performance.now() - t0) / 1200).toFixed(0) + '%';
        status(`Livestream wird eingemessen … ${Math.round(120 - (performance.now() - t0) / 1000)} s`);
      }
    } else {
      let a = RANGE.from, b = Math.min(RANGE.to, src.duration);
      if (b - a < 600) { const m = (a + b) / 2; a = Math.max(0, m - 300); b = Math.min(src.duration, a + 600); }
      b = Math.min(b, a + 1800);
      const N = src.kind === 'yt' ? 30 : 80;
      for (let i = 0; i < N && running; i++) {
        await src.seek(a + (b - a) * (i + 0.5) / N);
        accumulate(R);
        bar.style.width = (i / N * 100).toFixed(0) + '%'; status(`Video wird eingemessen … ${i + 1}/${N}`);
      }
    }
    const range = R.mx.map((v, k) => v - R.mn[k]);
    status('Suche die Kegelbild-Anzeige im Bild …'); await sleep(50);
    return KegelCore.calibrate(range, R.reg, prof, canvas.width, canvas.height);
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
  startBtn.addEventListener('click', () => start().catch(e => { status(e.message || String(e), true); stopRun(true); }));
  stopBtn.addEventListener('click', () => stopRun());
  function stopRun(silent) {
    const was = running; running = false;
    try { src && src.pause(); } catch (e) {}
    if (src) src.stop();
    if (!silent || was) finish();
  }

  async function start() {
    prof = KegelProfiles[profSel.value];
    const f = parseTime($('#from').value), t2 = parseTime($('#to').value);
    if (Number.isNaN(f) || Number.isNaN(t2)) { status('Zeitangabe nicht verstanden – bitte z. B. 0:45:00 oder 45:00 eingeben.', true); return; }
    RANGE = { from: Math.max(0, f || 0), to: t2 == null ? Infinity : t2 };
    if (RANGE.to <= RANGE.from + 30) { status('„Bis“ muss mindestens 30 Sekunden nach „Von“ liegen.', true); return; }
    src = mode === 'yt' ? ytSource : fileSource;
    lanes = {}; results = []; names = {}; lastOv = null; lastOvT = -99; tracker = null;
    $('#results').hidden = true; startBtn.disabled = true; stopBtn.disabled = false; running = true;
    if (src.kind === 'yt') await startCapture();   // sofort nach dem Klick – der Browser verlangt das
    document.body.classList.add('running'); $('#live').hidden = false; $('#noScroll').hidden = false;
    liveList = []; liveSig = ''; liveLogN = -1; $('#liveLog').innerHTML = ''; $('#liveLanes').innerHTML = '';
    (src.kind === 'yt' ? $('#ytwrap') : video).scrollIntoView({ block: 'start' });
    await sleep(300);
    await src.ready();
    if (src.kind === 'yt') {
      $('#ytshield').hidden = false;               // keine Maus-Einblendungen im Player während der Analyse
      await sleep(600); capRel = findContent();    // Videobereich nach dem Umbau der Seite bestimmen
      if (src.live) RANGE = { from: 0, to: Infinity };
    } else { video.pause(); video.playbackRate = 1; }
    canvas.width = src.width; canvas.height = src.height; highRes = canvas.height >= 700;
    if (src.kind === 'yt' && !highRes)
      status(`Hinweis: Das Video kommt nur mit ${canvas.width}×${canvas.height} an – für Geschwindigkeit und Namen das Fenster vergrößern.`, true);
    T = await calibrateVideo();
    if (!running) return;
    if (T.quality < 50) status('Achtung: Die Kegelbild-Anzeige wurde im Video nicht sicher gefunden – passt das Bahnprofil zu diesem Video? In der Live-Ansicht prüfen, ob die Kreise auf den Lichtern sitzen.', true);
    liveList = []; liveFlash = {};
    tracker = new KegelCore.Tracker(prof, T, { speed: highRes, onThrow: w => {
      liveList.unshift(w); if (liveList.length > 40) liveList.pop(); liveFlash[w.bahn] = performance.now(); liveDirty = true; } });
    const R = clampRect(KegelCore.rect(T, prof.region)), CNT = prof.counter.map(r => clampRect(KegelCore.rect(T, r)));
    if (!src.live) await src.seek(RANGE.from);
    src.play(+rateSel.value);
    let lastT = -1, busy = false, lastCheck = -99, lastCnt = -99, prevCnt = null;
    const onFrame = async () => {
      if (!running) return;
      const t = src.time();
      if (!busy && t > lastT) {
        lastT = t; busy = true;
        src.draw(ctx);
        tracker.step(t, grab(R), l => lanes[l]);
        if (performance.now() - liveLast > 300 || liveDirty) renderLive(R, t);
        if (t - lastCnt >= 2) { // Wurfzähler im Overlay: Änderung = echter Wurf (bei Probewürfen bleibt er stehen)
          lastCnt = t;
          const cur = CNT.map(r => grab(r).data);
          if (prevCnt) { let s = 0, n = 0;
            cur.forEach((d, k) => { for (let i = 0; i < d.length; i += 4) { s += Math.abs(d[i] - prevCnt[k][i]) + Math.abs(d[i + 1] - prevCnt[k][i + 1]) + Math.abs(d[i + 2] - prevCnt[k][i + 2]); n += 3; } });
            tracker.counterSample(t, s / n > prof.counterThreshold); }
          prevCnt = cur;
        }
        if (highRes && t - lastCheck >= 2) { lastCheck = t;
          if (overlayChanged(t)) { if (!src.live) src.pause(); await readOverlay(); if (running && !src.live) src.play(+rateSel.value); } }
        const end = Math.min(RANGE.to, src.duration || Infinity);
        bar.style.width = (isFinite(end) && !src.live ? (t - RANGE.from) / (end - RANGE.from) * 100 : 100).toFixed(1) + '%';
        status(`Analysiere … ${fmt(t)}${src.live ? ' (live)' : ' / ' + fmt(end)} · ${tracker.count} Würfe erkannt`);
        busy = false;
      }
      if (src.ended() || t >= RANGE.to) { if (running) stopRun(); return; }
      src.onFrame(onFrame);
    };
    if (highRes) await getWorker();
    src.onFrame(onFrame);
  }

  function finish() {
    startBtn.disabled = false; stopBtn.disabled = true; $('#noScroll').hidden = true; document.body.classList.remove('running');
    if (!tracker) return;
    results = tracker.end();
    for (const r of results) if (!r.probe && r.spieler) { const k = key(r); if (!names[k]) names[k] = { name: r.spieler, team: r.team }; }
    bar.style.width = '100%';
    const g = results.filter(r => !r.probe);
    const rng = RANGE.from > 0 || isFinite(RANGE.to) ? ` im Zeitraum ${hms(RANGE.from)}–${isFinite(RANGE.to) ? hms(Math.min(RANGE.to, src.duration || RANGE.to)) : 'Ende'}` : '';
    status(`Fertig: ${g.length} Spielwürfe, ${results.length - g.length} Probewürfe erkannt${rng}.`);
    render();
  }

  // ---------- Live-Ansicht während der Analyse ----------
  const liveView = $('#liveView'), lctx = liveView.getContext('2d');
  function renderLive(R, t) {
    liveLast = performance.now(); const dirty = liveDirty; liveDirty = false;
    if (document.hidden) return;
    const [x0, x1, y0, y1] = R, w = x1 - x0, h = y1 - y0, W = 700, s = W / w;
    if (liveView.width !== W) { liveView.width = W; liveView.height = Math.round(h * s); }
    lctx.imageSmoothingQuality = 'high';
    lctx.drawImage(canvas, x0, y0, w, h, 0, 0, liveView.width, liveView.height);
    const rad = Math.max(5, 9 * T.sx * T.f * s);
    for (const l of prof.lanes) {
      const st = tracker.live[l]; if (!st) continue;
      prof.dots[l].forEach(([X, Y], i) => {
        const px = (KegelCore.tx(T, X) - x0) * s, py = (KegelCore.ty(T, Y) - y0) * s;
        lctx.beginPath(); lctx.arc(px, py, rad, 0, Math.PI * 2);
        if (i === 9) { lctx.lineWidth = 2; lctx.strokeStyle = st.ready ? '#4aa3ff' : '#4aa3ff55'; if (st.ready) { lctx.fillStyle = '#4aa3ff99'; lctx.fill(); } lctx.stroke(); }
        else if (st.lit[i]) { lctx.fillStyle = 'rgba(62,207,142,.55)'; lctx.fill(); lctx.lineWidth = 2; lctx.strokeStyle = '#3ecf8e'; lctx.stroke(); }
        else { lctx.lineWidth = 2; lctx.strokeStyle = 'rgba(255,99,71,.9)'; lctx.stroke(); }
      });
      const cx = (KegelCore.tx(T, prof.dots[l][8][0]) - x0) * s, cy = (KegelCore.ty(T, prof.dots[l][8][1]) - y0) * s - rad * 2.2;
      lctx.font = 'bold 16px system-ui'; lctx.fillStyle = '#fff'; lctx.textAlign = 'center'; lctx.fillText('Bahn ' + l, cx, Math.max(16, cy));
    }
    const now = performance.now();
    $('#liveInfo').textContent = `Videozeit ${fmt(t)} · ${tracker.count} Würfe erkannt`;
    // Bahnkarten nur neu aufbauen, wenn sich ein Zustand geändert hat
    const sig = prof.lanes.map(l => { const st = tracker.live[l] || { lit: [], ready: true };
      return st.lit.map(Number).join('') + (st.ready ? 'r' : 'w') + (now - (liveFlash[l] || 0) < 1500 ? 'f' : ''); }).join('|') + tracker.count;
    if (sig !== liveSig) { liveSig = sig;
    $('#liveLanes').innerHTML = prof.lanes.map(l => {
      const st = tracker.live[l] || { lit: [], ready: true }, last = liveList.find(w => w.bahn === l);
      const cur = { kegel: st.lit.map((x, i) => x ? i + 1 : 0).filter(Boolean), vorher: [] };
      const cls = now - (liveFlash[l] || 0) < 1500 ? 'flash' : (!st.ready ? 'busy' : '');
      const n = tracker.raw.filter(c => c.bahn === l).length, kg = tracker.raw.filter(c => c.bahn === l && c.result).reduce((a, c) => a + c.result.anzahl, 0);
      return `<div class="lane ${cls}">${pinSvg(cur, 54)}<div><h4>Bahn ${l}${lanes[l] ? ' · ' + lanes[l].name : ''}</h4>
        <div class="st">${st.ready ? 'bereit' : 'Wurf läuft …'} · ${n} Würfe · ${kg} Kegel</div>
        <div class="last">${last ? `Letzter Wurf: <b>${last.anzahl}</b>${last.neuner ? ' <span class="tag">Neuner</span>' : ''}${last.anzahl === 0 ? ' <span class="tag warn">0</span>' : ''} <span class="st">${fmt(last.t)}</span>` : '<span class="st">noch kein Wurf</span>'}</div></div></div>`;
    }).join(''); }
    if (!dirty && liveLogN === liveList.length) return;
    liveLogN = liveList.length;
    $('#liveLog').innerHTML = liveList.map(w => `<tr><td>${fmt(w.t)}</td><td>${w.bahn}</td><td>${w.spieler || '–'}</td>
      <td class="num">${w.anzahl}${w.neuner ? ' <span class="tag">Neuner</span>' : ''}</td><td>${pinSvg(w, 40)}</td>
      <td class="small">${[1,2,3,4,5,6,7,8,9].filter(k => !w.kegel.includes(k) && !w.vorher.includes(k)).map(k => KEGEL[k]).join(', ') || '–'}</td>
      <td class="num">${w.geschw ? dec(w.geschw) : '–'}</td></tr>`).join('');
  }

  // ---------- Darstellung ----------
  const key = r => `${r.durchgang}-${r.satz}-${r.bahn}`;
  const who = r => r.probe ? null : (names[key(r)] && names[key(r)].name) || null;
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
      e.preventDefault(); const t = Math.max(0, +a.closest('tr').dataset.t - 1.5);
      if (mode === 'yt' && ytPlayer) { ytPlayer.setPlaybackRate(1); ytPlayer.seekTo(t, true); ytPlayer.unMute(); ytPlayer.playVideo(); $('#ytwrap').scrollIntoView({ behavior: 'smooth', block: 'center' }); }
      else { video.playbackRate = 1; video.currentTime = t; video.play(); video.scrollIntoView({ behavior: 'smooth', block: 'center' }); } }));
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
    download('wuerfe.csv', '\ufeff' + [head, ...rows].map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(';')).join('\n'), 'text/csv');
  });
  $('#json').addEventListener('click', () => download('wuerfe.json', JSON.stringify(results.map(r => ({ ...r, spieler: who(r) })), null, 2), 'application/json'));
})();
