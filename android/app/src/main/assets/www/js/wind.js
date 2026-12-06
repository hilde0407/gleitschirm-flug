// Windkarte wie bei Windy: bewegte Strömungslinien über der Karte, Farbe nach Windstärke.
// Daten: Open-Meteo (ein Abruf mit einem Raster von Punkten für den sichtbaren Ausschnitt), Boden, ca. 1500 m (850 hPa), ca. 3000 m (700 hPa).
;(function (root) {
  'use strict'
  const LEVELS = [['10m', 'Boden', 'wind_speed_10m', 'wind_direction_10m'], ['850', '1500 m', 'wind_speed_850hPa', 'wind_direction_850hPa'], ['700', '3000 m', 'wind_speed_700hPa', 'wind_direction_700hPa']]
  // Farbstufen in km/h (Obergrenze, Farbe)
  const SCALE = [[5, '#7aa7ff'], [10, '#4fd0e0'], [15, '#53e08a'], [20, '#c8e65a'], [30, '#ffc24a'], [40, '#ff7a45'], [1e9, '#ff4d9a']]
  const bucket = (s) => { for (let i = 0; i < SCALE.length; i++) if (s < SCALE[i][0]) return i; return SCALE.length - 1 }
  const RAD = Math.PI / 180
  /** Wind (aus Richtung dir°, Betrag s) -> Komponenten nach Osten (u) und Norden (v) */
  const uv = (s, dir) => [-s * Math.sin(dir * RAD), -s * Math.cos(dir * RAD)]
  const dirOf = (u, v) => (Math.atan2(-u, -v) / RAD + 360) % 360
  /** Rasterpunkte für einen Ausschnitt bd = [süd, nord, west, ost], mit Rand */
  function gridFor(bd, n) {
    n = n || 9
    const dla = (bd[1] - bd[0]) * 0.15, dlo = (bd[3] - bd[2]) * 0.15
    const la0 = Math.max(-80, bd[0] - dla), la1 = Math.min(80, bd[1] + dla), lo0 = bd[2] - dlo, lo1 = bd[3] + dlo
    const la = [], lo = []
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { la.push(la0 + (la1 - la0) * j / (n - 1)); lo.push(lo0 + (lo1 - lo0) * i / (n - 1)) }
    return { la0, la1, lo0, lo1, n, la, lo }
  }
  const r3 = (x) => Math.round(x * 1000) / 1000
  const urlFor = (g, level) => {
    const L = LEVELS.find((x) => x[0] === level) || LEVELS[0]
    return 'https://api.open-meteo.com/v1/forecast?latitude=' + g.la.map(r3).join(',') + '&longitude=' + g.lo.map(r3).join(',') + '&hourly=' + L[2] + ',' + L[3] + '&wind_speed_unit=kmh&timezone=auto&forecast_days=2'
  }
  /** Antwort (Array oder einzelnes Objekt) -> {times, U[t][k], V[t][k]} */
  function parse(json, g, level) {
    const L = LEVELS.find((x) => x[0] === level) || LEVELS[0], arr = Array.isArray(json) ? json : [json]
    if (!arr.length || !arr[0].hourly) throw new Error('keine Winddaten')
    const times = arr[0].hourly.time, T = times.length, K = g.n * g.n
    const U = [], V = []
    for (let t = 0; t < T; t++) { U.push(new Float32Array(K)); V.push(new Float32Array(K)) }
    for (let k = 0; k < K; k++) {
      const h = (arr[k] || arr[0]).hourly, sp = h[L[2]] || [], dr = h[L[3]] || []
      for (let t = 0; t < T; t++) { const c = sp[t] == null || dr[t] == null ? [0, 0] : uv(sp[t], dr[t]); U[t][k] = c[0]; V[t][k] = c[1] }
    }
    return { g, times, U, V }
  }
  /** Bilinear aus dem Raster (Breite/Länge) für Stunde t -> [u, v] (am Rand begrenzt) */
  function at(d, t, la, lo) {
    const g = d.g, n = g.n
    let fy = (la - g.la0) / (g.la1 - g.la0) * (n - 1), fx = (lo - g.lo0) / (g.lo1 - g.lo0) * (n - 1)
    fy = Math.max(0, Math.min(n - 1, fy)); fx = Math.max(0, Math.min(n - 1, fx))
    const j = Math.min(n - 2, Math.floor(fy)), i = Math.min(n - 2, Math.floor(fx)), a = fx - i, b = fy - j
    const U = d.U[t], V = d.V[t], k = j * n + i
    const m = (A) => (A[k] * (1 - a) + A[k + 1] * a) * (1 - b) + (A[k + n] * (1 - a) + A[k + n + 1] * a) * b
    return [m(U), m(V)]
  }
  /** Index der ersten Stunde ab jetzt (Zeitstrings in Ortszeit, wie von Open-Meteo geliefert) */
  function startIdx(times, now) {
    const d = now || new Date(), p = (x) => String(x).padStart(2, '0')
    const key = d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':00'
    let i = 0; while (i < times.length - 1 && times[i] < key) i++
    return i
  }
  const DAYS = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa']
  const label = (s) => { if (!s) return ''; const d = new Date(s.slice(0, 10) + 'T12:00:00'); return DAYS[d.getDay()] + ' ' + s.slice(11, 16) }

  /** Windschicht auf einer Karte (TileMap). host: Element, in dem die Karte liegt (position:relative). get(url) -> Promise<Objekt>. */
  function Layer(host, map, get, o) {
    o = o || {}
    const self = this, cv = document.createElement('canvas'); cv.className = 'windcv'; host.appendChild(cv)
    const ctx = cv.getContext('2d')
    let on = false, level = o.level || '10m', hour = 0, d = null, cover = null, W = 0, H = 0, dpr = 1
    let field = null, FW = 0, FH = 0, parts = [], raf = 0, key = '', fetchT = null, busy = false, token = 0
    const CELL = 20, SPD = 0.032 // Pixel je km/h und Bild (langsame, ruhige Strömung)
    self.onState = null
    const state = (s) => { if (self.onState) self.onState(s) }
    function size() {
      dpr = Math.min(2, window.devicePixelRatio || 1)
      const sz = map.size(); W = sz[0]; H = sz[1]
      cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); cv.style.width = W + 'px'; cv.style.height = H + 'px'
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }
    function unproj(x, y) { return map.unproject(x, y) }
    // Windfeld in Bildschirmraster vorberechnen (nach Ansichts- oder Stundenwechsel)
    function buildField() {
      if (!d) { field = null; return }
      FW = Math.ceil(W / CELL) + 1; FH = Math.ceil(H / CELL) + 1
      field = new Float32Array(FW * FH * 2)
      const t = Math.min(hour, d.times.length - 1)
      for (let j = 0; j < FH; j++) for (let i = 0; i < FW; i++) {
        const p = unproj(i * CELL, j * CELL), w = at(d, t, p[0], p[1]), k = (j * FW + i) * 2
        field[k] = w[0]; field[k + 1] = -w[1] // Bildschirm: y nach unten
      }
    }
    function sample(x, y) {
      let fx = x / CELL, fy = y / CELL
      if (fx < 0 || fy < 0 || fx > FW - 1 || fy > FH - 1) return null
      const i = Math.min(FW - 2, Math.floor(fx)), j = Math.min(FH - 2, Math.floor(fy)), a = fx - i, b = fy - j, k = (j * FW + i) * 2
      const q = (o2) => (field[k + o2] * (1 - a) + field[k + 2 + o2] * a) * (1 - b) + (field[k + FW * 2 + o2] * (1 - a) + field[k + FW * 2 + 2 + o2] * a) * b
      return [q(0), q(1)]
    }
    const spawn = (p) => { p.x = Math.random() * W; p.y = Math.random() * H; p.a = 0; p.m = 60 + Math.random() * 100 }
    function reset() {
      size(); ctx.clearRect(0, 0, W, H)
      const n = Math.min(2200, Math.round(W * H / 220))
      parts = []; for (let i = 0; i < n; i++) { const p = {}; spawn(p); p.a = Math.random() * p.m; parts.push(p) }
      buildField()
    }
    function frame() {
      raf = 0
      if (!on) return
      if (!cv.isConnected) { on = false; return }
      const c = map.getCenter(), k = c[0].toFixed(5) + '|' + c[1].toFixed(5) + '|' + map.getZoom() + '|' + hour + '|' + (d ? d.times.length : 0)
      const sz = map.size(); if (sz[0] !== W || sz[1] !== H) key = ''
      if (k !== key) { key = k; reset(); schedule() }
      if (field && !document.hidden) {
        ctx.globalCompositeOperation = 'destination-out'; ctx.fillStyle = 'rgba(0,0,0,0.045)'; ctx.fillRect(0, 0, W, H)
        ctx.globalCompositeOperation = 'source-over'; ctx.lineWidth = 1.4; ctx.lineCap = 'round'
        const paths = SCALE.map(() => new Path2D())
        for (const p of parts) {
          const w = sample(p.x, p.y)
          if (!w || ++p.a > p.m) { spawn(p); continue }
          const s = Math.hypot(w[0], w[1]), nx = p.x + w[0] * SPD, ny = p.y + w[1] * SPD
          const b = paths[bucket(s)]; b.moveTo(p.x, p.y); b.lineTo(nx, ny); p.x = nx; p.y = ny
        }
        for (let i = 0; i < SCALE.length; i++) { ctx.strokeStyle = SCALE[i][1]; ctx.stroke(paths[i]) }
      }
      raf = requestAnimationFrame(frame)
    }
    // Daten holen, wenn der Ausschnitt das Raster verlässt oder stark gezoomt wurde
    function schedule() {
      clearTimeout(fetchT); fetchT = setTimeout(load, 700)
    }
    async function load() {
      if (!on) return
      const bd = map.bounds(), z = map.getZoom()
      const inside = cover && cover.level === level && bd[0] >= cover.g.la0 && bd[1] <= cover.g.la1 && bd[2] >= cover.g.lo0 && bd[3] <= cover.g.lo1 && z - cover.z < 1.5 && cover.z - z < 1.5
      if (inside || busy) return
      if (z < 4) { state({ msg: 'Weiter hineinzoomen für Wind' }); return }
      const g = gridFor(bd), my = ++token; busy = true; state({ msg: 'Wind wird geladen …' })
      try {
        const json = await get(urlFor(g, level)); if (my !== token) { busy = false; return }
        const nd = parse(json, g, level)
        const keep = d && d.times[Math.min(hour, d.times.length - 1)]
        d = nd; cover = { g, level, z }
        const i0 = startIdx(d.times); self.i0 = i0
        if (keep) { const j = d.times.indexOf(keep); if (j >= 0) hour = j } else hour = i0
        busy = false; key = ''
        state({ msg: '', times: d.times, hour, i0, n: d.times.length })
      } catch (e) { busy = false; state({ msg: 'Wind nicht verfügbar: ' + (e.message || e) }) }
    }
    self.setOn = (b) => {
      on = !!b; cv.style.display = on ? '' : 'none'
      if (on) { key = ''; if (!raf) raf = requestAnimationFrame(frame); load() } else { cancelAnimationFrame(raf); raf = 0; clearTimeout(fetchT); ctx.clearRect(0, 0, W, H); token++; busy = false }
    }
    self.isOn = () => on
    self.setLevel = (l) => { level = l; d = null; cover = null; token++; busy = false; key = ''; ctx.clearRect(0, 0, W, H); if (on) load() }
    self.getLevel = () => level
    self.setHour = (h) => { hour = h; key = '' }
    self.getHour = () => hour
    /** Wind an Bildschirmpunkt -> {speed, dir} (dir = Richtung, aus der der Wind weht) */
    self.at = (x, y) => {
      if (!d) return null
      const p = unproj(x, y), w = at(d, Math.min(hour, d.times.length - 1), p[0], p[1])
      return { speed: Math.hypot(w[0], w[1]), dir: dirOf(w[0], w[1]), time: d.times[Math.min(hour, d.times.length - 1)] }
    }
    self.destroy = () => { on = false; cancelAnimationFrame(raf); clearTimeout(fetchT); token++; cv.remove() }
    cv.style.display = 'none'
  }

  root.FBWind = { LEVELS, SCALE, bucket, uv, dirOf, gridFor, urlFor, parse, at, startIdx, label, Layer }
  if (typeof module !== 'undefined') module.exports = root.FBWind
})(typeof window !== 'undefined' ? window : globalThis)
