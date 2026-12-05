// Lufträume aus OpenAIP (Core API, kostenloser Schlüssel): laden, lokal speichern, zeichnen, prüfen.
// Die Warnung während der Aufzeichnung rechnet der Android-Dienst (AirCheck.java) mit denselben Regeln wie check() hier.
;(function (root) {
  'use strict'
  const API = 'https://api.core.openaip.net/api/airspaces'
  const COUNTRIES = [['DE', 'Deutschland'], ['AT', 'Österreich'], ['CH', 'Schweiz'], ['IT', 'Italien'], ['FR', 'Frankreich']]
  // OpenAIP-Typcodes (nur die für Gleitschirme relevanten) -> [Name, Stufe]; Stufe 2 = Sperr-/Kontrollbereich (rot), 1 = Hinweis (gelb)
  const TYPES = { 1: ['Beschränkungsgebiet', 2], 2: ['Gefahrengebiet', 2], 3: ['Verbotsgebiet', 2], 4: ['CTR', 2], 5: ['TMZ', 1], 6: ['RMZ', 1], 7: ['TMA', 1], 8: ['TRA', 2], 9: ['TSA', 2], 13: ['ATZ', 2], 14: ['MATZ', 2], 17: ['Alert Area', 1], 18: ['Warning Area', 1], 19: ['Schutzgebiet', 1], 20: ['HTZ', 2], 23: ['TIZ', 1], 24: ['TIA', 1], 26: ['CTA', 1], 28: ['Flugsport-Gebiet', 1], 29: ['Überflugbeschränkung', 2], 31: ['TFR', 2], 34: ['LTA', 1], 35: ['UTA', 1], 36: ['MCTR', 2] }
  const CLS = ['A', 'B', 'C', 'D', 'E', 'F', 'G']
  const FREE_CLASS = { 4: 1, 5: 1, 6: 1 } // Klasse E/F/G: für VFR ohne Freigabe offen
  const UNIT_M = { 0: 1, 1: 0.3048, 2: 0.3048 * 100, 6: 30.48 }

  // ---------- Umrechnen ----------
  const lim = (l) => {
    if (!l || typeof l.value !== 'number') return null
    const f = UNIT_M[l.unit] == null ? 0.3048 : UNIT_M[l.unit]
    const agl = l.referenceDatum === 0
    return [Math.round(l.value * f), agl ? 1 : 0]
  }
  /** Ein OpenAIP-Luftraum (API-Item oder GeoJSON-Feature) -> einfache Einträge (je Polygon einer), oder [] wenn irrelevant. */
  function norm(it) {
    const p = it && it.properties ? Object.assign({}, it.properties, { geometry: it.geometry }) : it
    if (!p || !p.geometry) return []
    const ty = TYPES[p.type]; if (!ty) return []
    if (FREE_CLASS[p.icaoClass] && p.type !== 4 && p.type !== 13) return []
    const lo = lim(p.lowerLimit), hi = lim(p.upperLimit); if (!lo || !hi) return []
    const g = p.geometry, polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : []
    const out = []
    for (const poly of polys) {
      const ring = (poly[0] || []).map((c) => [Math.round(c[1] * 1e4) / 1e4, Math.round(c[0] * 1e4) / 1e4])
      if (ring.length < 4) continue
      const r = simplify(ring, 0.0002)
      let a = 90, b = -90, c = 180, d = -180
      for (const q of r) { a = Math.min(a, q[0]); b = Math.max(b, q[0]); c = Math.min(c, q[1]); d = Math.max(d, q[1]) }
      out.push({ id: String(p._id || p.name) + '#' + out.length, n: String(p.name || ty[0]).slice(0, 50), ty: p.type, tn: ty[0], cl: CLS[p.icaoClass] || '', sev: ty[1], lo, hi, b: [a, c, b, d], r })
    }
    return out
  }
  /** Douglas-Peucker auf [lat,lon]-Ring (Toleranz in Grad) */
  function simplify(pts, tol) {
    if (pts.length < 12) return pts
    const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1
    const st = [[0, pts.length - 1]]
    while (st.length) {
      const [i, j] = st.pop(); let md = 0, mi = -1
      const A = pts[i], B = pts[j], dx = B[0] - A[0], dy = B[1] - A[1], L = dx * dx + dy * dy
      for (let k = i + 1; k < j; k++) {
        const P = pts[k]; let t = L ? ((P[0] - A[0]) * dx + (P[1] - A[1]) * dy) / L : 0; t = Math.max(0, Math.min(1, t))
        const d = Math.hypot(P[0] - A[0] - t * dx, P[1] - A[1] - t * dy)
        if (d > md) { md = d; mi = k }
      }
      if (md > tol && mi > 0) { keep[mi] = 1; st.push([i, mi], [mi, j]) }
    }
    return pts.filter((_, i) => keep[i])
  }

  // ---------- Geometrie ----------
  const M_LAT = 111320
  function inside(r, lat, lon) {
    let c = false
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const a = r[i], b = r[j]
      if ((a[1] > lon) !== (b[1] > lon) && lat < (b[0] - a[0]) * (lon - a[1]) / (b[1] - a[1]) + a[0]) c = !c
    }
    return c
  }
  /** Abstand Punkt–Ringkante in m */
  function edgeDist(r, lat, lon) {
    const kx = M_LAT * Math.cos(lat * Math.PI / 180); let md = Infinity
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const ax = (r[j][1] - lon) * kx, ay = (r[j][0] - lat) * M_LAT, bx = (r[i][1] - lon) * kx, by = (r[i][0] - lat) * M_LAT
      const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy
      let t = L ? -(ax * dx + ay * dy) / L : 0; t = Math.max(0, Math.min(1, t))
      md = Math.min(md, Math.hypot(ax + t * dx, ay + t * dy))
    }
    return md
  }
  const NEAR_H = 500, NEAR_V = 100, LOW_TOL = 30 // m
  const ground0 = (x, g) => x[1] ? g + x[0] : x[0]
  /** Prüfung eines Punktes. ground = Geländehöhe (m MSL) für AGL-Grenzen. Ergebnis {lvl:0|1|2, s, d, why} – Regeln wie AirCheck.java */
  function check(list, lat, lon, alt, ground) {
    let best = null
    for (const s of list) {
      const m = 0.01
      if (lat < s.b[0] - m || lat > s.b[2] + m || lon < s.b[1] - m || lon > s.b[3] + m) continue
      const lo = s.lo[1] && s.lo[0] === 0 ? -1e9 : ground0(s.lo, ground), hi = ground0(s.hi, ground)
      const inn = inside(s.r, lat, lon), dist = inn ? 0 : edgeDist(s.r, lat, lon)
      let lvl = 0, why = ''
      if (inn && alt >= lo - LOW_TOL && alt <= hi) { lvl = 2; why = 'im Luftraum' }
      else if (inn && alt < lo - LOW_TOL && alt >= lo - NEAR_V) { lvl = 1; why = Math.round(lo - alt) + ' m unter der Untergrenze' }
      else if (!inn && dist <= NEAR_H && alt >= lo - NEAR_V && alt <= hi + NEAR_V) { lvl = 1; why = Math.round(dist) + ' m vom Rand' }
      if (!lvl) continue
      if (!best || lvl > best.lvl || (lvl === best.lvl && s.sev > best.s.sev) || (lvl === best.lvl && s.sev === best.s.sev && dist < best.d)) best = { lvl, s, d: dist, why }
    }
    return best || { lvl: 0 }
  }
  /** Ganzen Flug prüfen -> Liste der Durchflüge {s, t0, t1, minLo, ...}; ground = Starthöhe */
  function scan(list, fixes, ground, i0, i1) {
    const near = list.filter((s) => {
      for (let i = i0; i <= i1; i += 5) { const f = fixes[i]; if (f.lat >= s.b[0] - 0.01 && f.lat <= s.b[2] + 0.01 && f.lon >= s.b[1] - 0.01 && f.lon <= s.b[3] + 0.01) return true }
      return false
    })
    const res = new Map()
    for (let i = i0; i <= i1; i++) {
      const f = fixes[i], c = check(near, f.lat, f.lon, f.alt, ground)
      if (c.lvl !== 2) continue
      const k = c.s.id; let e = res.get(k)
      if (!e) res.set(k, (e = { s: c.s, t0: f.t, t1: f.t, maxIn: 0, n: 0 }))
      e.t1 = f.t; e.n++
      const lo = c.s.lo[1] && c.s.lo[0] === 0 ? f.alt : ground0(c.s.lo, ground); e.maxIn = Math.max(e.maxIn, f.alt - lo)
    }
    return [...res.values()].sort((a, b) => a.t0 - b.t0)
  }

  // ---------- Text ----------
  const limTxt = (x) => (x[1] ? (x[0] === 0 ? 'GND' : x[0] + ' m AGL') : x[0] + ' m')
  const desc = (s) => s.tn + (s.cl ? ' ' + s.cl : '') + ' ' + s.n + ' · ' + limTxt(s.lo) + ' – ' + limTxt(s.hi)

  // ---------- Laden und Speichern ----------
  const KEY = 'fb_oaip'
  const getKey = () => { try { return localStorage.getItem(KEY) || '' } catch (e) { return '' } }
  const setKey = (k) => { try { k ? localStorage.setItem(KEY, k.trim()) : localStorage.removeItem(KEY) } catch (e) { /* egal */ } }
  let dbp = null
  const db = () => dbp || (dbp = new Promise((res, rej) => { const q = indexedDB.open('flugbuch_air', 1); q.onupgradeneeded = () => q.result.createObjectStore('r'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error) }))
  const tx = (m, f) => db().then((d) => new Promise((res, rej) => { const t = d.transaction('r', m), s = t.objectStore('r'), q = f(s); t.oncomplete = () => res(q && q.result); t.onerror = () => rej(t.error) }))
  const put = (k, v) => tx('readwrite', (s) => s.put(v, k))
  const getAll = () => db().then((d) => new Promise((res, rej) => { const o = [], q = d.transaction('r').objectStore('r').openCursor(); q.onsuccess = () => { const c = q.result; if (c) { o.push([c.key, c.value]); c.continue() } else res(o) }; q.onerror = () => rej(q.error) }))
  const clear = () => tx('readwrite', (s) => s.clear())

  let ALL = [], meta = {}
  async function init() {
    ALL = []; meta = {}
    try { for (const [k, v] of await getAll()) { meta[k] = { t: v.t, n: v.items.length }; ALL = ALL.concat(v.items) } } catch (e) { /* egal */ }
    return ALL.length
  }
  const status = () => ({ n: ALL.length, regions: Object.keys(meta).length, keys: meta })

  async function page(http, q, key) {
    let last = ''
    for (let a = 0; a < 3; a++) {
      try {
        const r = await http({ url: API + '?' + q + '&apiKey=' + encodeURIComponent(key), method: 'GET', headers: { Accept: 'application/json', 'x-openaip-api-key': key } })
        if (r.status === 200) return JSON.parse(r.body)
        last = 'HTTP ' + r.status
        if (r.status === 401 || r.status === 403) throw new Error('Schlüssel abgelehnt (' + r.status + ')')
      } catch (e) { last = String((e && e.message) || e).slice(0, 60); if (/Schlüssel/.test(last)) throw e }
      await new Promise((r) => setTimeout(r, 700))
    }
    throw new Error(last || 'keine Antwort')
  }
  /** Alle Seiten einer Abfrage lesen -> normalisierte Einträge */
  async function fetchQ(http, q, key, prog) {
    const out = []; let p = 1, tp = 1
    do {
      const j = await page(http, q + '&limit=500&page=' + p, key)
      tp = j.totalPages || 1
      for (const it of j.items || []) for (const e of norm(it)) out.push(e)
      if (prog) prog(p, tp)
      p++
    } while (p <= tp && p <= 60)
    return out
  }
  const DAY = 864e5
  /** Land laden (iso) oder Kachel (lat0, lon0) mit 1°x1,5° Größe. Ergebnis: Anzahl Lufträume */
  async function loadCountry(http, iso, prog) {
    const key = getKey(); if (!key) throw new Error('Kein Schlüssel eingetragen')
    const items = await fetchQ(http, 'country=' + iso + '&approved=true', key, prog)
    await put('c:' + iso, { t: Date.now(), items }); await init(); return items.length
  }
  async function loadTile(http, la, lo, prog) {
    const key = getKey(); if (!key) throw new Error('Kein Schlüssel eingetragen')
    const items = await fetchQ(http, 'bbox=' + lo + ',' + la + ',' + (lo + 1.5) + ',' + (la + 1), key, prog)
    await put('t:' + la + ':' + lo, { t: Date.now(), items }); await init(); return items.length
  }
  /** Kachel um eine Position sicherstellen (3x3), wenn weder Land noch Kachel geladen ist */
  async function ensureAround(http, lat, lon, prog) {
    const la = Math.floor(lat), lo = Math.floor(lon / 1.5) * 1.5
    let n = 0
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const a = la + dy, o = lo + dx * 1.5, k = 't:' + a + ':' + o
      if (meta[k] && Date.now() - meta[k].t < 30 * DAY) continue
      if (hasCover(a + 0.5, o + 0.75)) continue
      try { n += await loadTile(http, a, o, prog) } catch (e) { if (/Schlüssel/.test(e.message)) throw e }
    }
    return n
  }
  const hasCover = (la, lo) => Object.keys(meta).some((k) => k[0] === 'c' && Date.now() - meta[k].t < 90 * DAY && inCountry(k.slice(2), la, lo))
  const BOX = { DE: [47.2, 55.1, 5.8, 15.1], AT: [46.3, 49.1, 9.5, 17.2], CH: [45.8, 47.9, 5.9, 10.6], IT: [36.5, 47.1, 6.6, 18.6], FR: [41.3, 51.1, -5.2, 9.6] }
  const inCountry = (iso, la, lo) => { const b = BOX[iso]; return !!b && la >= b[0] && la <= b[1] && lo >= b[2] && lo <= b[3] }

  const inBox = (la, lo, rad) => ALL.filter((s) => s.b[0] <= la + rad && s.b[2] >= la - rad && s.b[1] <= lo + rad * 1.5 && s.b[3] >= lo - rad * 1.5)
  const inBounds = (bn) => ALL.filter((s) => s.b[0] <= bn[1] && s.b[2] >= bn[0] && s.b[1] <= bn[3] && s.b[3] >= bn[2]) // bn = [südlich, nördlich, west, ost]

  /** Zeichnen auf TileMap-Canvas */
  function draw(ctx, map, list) {
    for (const s of list) {
      ctx.beginPath()
      s.r.forEach((p, i) => { const q = map.project(p[0], p[1]); i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]) })
      ctx.closePath()
      ctx.fillStyle = s.sev === 2 ? 'rgba(230,57,70,.18)' : 'rgba(255,183,3,.14)'; ctx.fill()
      ctx.strokeStyle = s.sev === 2 ? '#e63946' : '#ffb703'; ctx.lineWidth = 1.5; ctx.stroke()
    }
  }
  /** Daten für den Android-Dienst: nur die in der Nähe, kompakt */
  function forNative(la, lo) {
    return JSON.stringify(inBox(la, lo, 1.2).map((s) => ({ n: s.tn + ' ' + s.n, sev: s.sev, lo: s.lo, hi: s.hi, b: s.b, r: [].concat.apply([], s.r) })))
  }

  root.FBAir = { norm, simplify, inside, edgeDist, check, scan, desc, limTxt, getKey, setKey, init, status, loadCountry, loadTile, ensureAround, inBox, inBounds, draw, forNative, clear, COUNTRIES, TYPES }
  if (typeof module !== 'undefined') module.exports = root.FBAir
})(typeof window !== 'undefined' ? window : globalThis)
