// Platzdatenbank: Start- und Landeplätze aus ParaglidingEarth (CC BY-SA 3.0), je Land geladen und lokal gespeichert.
// Erweiterbar: weitere Länder (ISO-Code) lassen sich in der App hinzufügen; Quelle und Länderliste stehen unten.
;(function (root) {
  'use strict'
  const COUNTRIES = [['DE', 'Deutschland'], ['AT', 'Österreich'], ['CH', 'Schweiz'], ['IT', 'Italien'], ['FR', 'Frankreich']]
  // Abfrage-Adressen (erste, die antwortet); ParaglidingEarth liefert XML.
  const urls = (iso) => {
    const i = iso.toLowerCase(), out = []
    for (const h of ['https://www.paragliding.earth', 'https://paragliding.earth', 'https://www.paraglidingearth.com', 'http://www.paraglidingearth.com']) {
      out.push(h + '/api/getCountrySites.php?iso=' + i + '&style=detailled', h + '/api/geojson/getCountrySites.php?iso=' + i + '&style=detailled&limit=5000', h + '/api/getCountrySites.php?iso=' + i)
    }
    return out
  }
  const DIRS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'], DE_DIR = { E: 'O', NE: 'NO', SE: 'SO' }

  const un = (s) => String(s).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").trim()
  const tag = (s, names) => { for (const n of names) { const m = new RegExp('<' + n + '>([\\s\\S]*?)</' + n + '>').exec(s); if (m) return un(m[1]) } return '' }

  /** XML von ParaglidingEarth lesen -> [{n, la, lo, t: 'T'|'L', h, id}] */
  function parse(xml, iso) {
    const out = []
    const add = (t, n, la, lo, h, id) => {
      la = parseFloat(la); lo = parseFloat(lo)
      if (!n || !isFinite(la) || !isFinite(lo) || Math.abs(la) > 90 || Math.abs(lo) > 180) return
      out.push({ n: n.slice(0, 60), la: Math.round(la * 1e5) / 1e5, lo: Math.round(lo * 1e5) / 1e5, t, h: h || '', c: iso, id: id || '' })
    }
    const re = /<(takeoff|landing)>([\s\S]*?)<\/\1>/g
    let m
    while ((m = re.exec(xml))) {
      const kind = m[1] === 'takeoff' ? 'T' : 'L'
      let b = m[2]
      const alts = []
      b = b.replace(/<alternate_(takeoff|landing)>([\s\S]*?)<\/alternate_\1>/g, (x, k, body) => { alts.push([k, body]); return '' })
      b = b.replace(/<(takeoff_parking|landing_parking|alternate_takeoffs|alternate_landings)>[\s\S]*?<\/\1>/g, '')
      let h = ''
      if (kind === 'T') {
        const good = DIRS.filter((d) => new RegExp('<' + d + '>\\s*2\\s*</' + d + '>').test(b))
        const ok = good.length ? good : DIRS.filter((d) => new RegExp('<' + d + '>\\s*1\\s*</' + d + '>').test(b))
        h = ok.length && ok.length < 8 ? ok.map((d) => DE_DIR[d] || d).join(', ') : ''
      }
      const name = tag(b, kind === 'T' ? ['name'] : ['landing_name', 'name'])
      const id = tag(b, kind === 'T' ? ['pge_site_id'] : ['landing_pge_site_id', 'pge_site_id'])
      add(kind, name, tag(b, kind === 'T' ? ['lat'] : ['landing_lat', 'lat']), tag(b, kind === 'T' ? ['lng'] : ['landing_lng', 'lng']), h, id)
      for (const [k, body] of alts) add(k === 'takeoff' ? 'T' : 'L', tag(body, ['name']) || name, tag(body, ['lat']), tag(body, ['lng']), h, id)
    }
    // doppelte Einträge (gleicher Name, gleicher Punkt) entfernen
    const seen = new Set()
    return out.filter((s) => { const k = s.t + s.n + s.la.toFixed(4) + s.lo.toFixed(4); if (seen.has(k)) return false; seen.add(k); return true })
  }

  /** Ausrichtung aus unterschiedlichen Schreibweisen lesen: {N:2,..} / "N, NE" / ["N","NE"] */
  function dirsFrom(p) {
    const DEN = { NO: 'NE', O: 'E', SO: 'SE' }, norm = (t) => DEN[t] || t
    for (const k of ['orientations', 'orientation', 'directions', 'direction', 'dir', 'wind', 'wind_dir', 'exposition']) {
      const v = p[k]; if (v == null || v === '') continue
      if (Array.isArray(v)) { const d = v.map((x) => norm(String(x).toUpperCase())).filter((x) => DIRS.includes(x)); if (d.length) return d }
      else if (typeof v === 'string') { const d = (v.toUpperCase().match(/\b(NE|NO|SE|SO|SW|NW|N|E|O|S|W)\b/g) || []).map(norm); if (d.length) return [...new Set(d)] }
      else if (typeof v === 'object') { const good = DIRS.filter((d) => +v[d] === 2), ok = good.length ? good : DIRS.filter((d) => +v[d] === 1); if (ok.length) return ok }
    }
    const good = DIRS.filter((d) => +p[d] === 2), ok = good.length ? good : DIRS.filter((d) => +p[d] === 1)
    return ok
  }

  /** GeoJSON (Features mit Point) -> gleiche Struktur. opt.box = [süd, nord, west, ost] filtert auf ein Land */
  function parseGeo(text, iso, opt) {
    let j; try { j = JSON.parse(text) } catch (e) { return [] }
    const out = [], box = opt && opt.box
    for (const f of (j && j.features) || []) {
      let g = f.geometry && f.geometry.coordinates; const p = f.properties || {}
      if (g && Array.isArray(g[0])) g = g[0]
      const name = p.name || p.title || p.site || p.n
      if (!g || !name) continue
      const la = +g[1], lo = +g[0]; if (!isFinite(la) || !isFinite(lo)) continue
      if (box && (la < box[0] || la > box[1] || lo < box[2] || lo > box[3])) continue
      const cc = String(p.country || p.countryCode || p.cc || '').toUpperCase(); if (opt && opt.strict && cc.length === 2 && cc !== iso) continue
      const d = dirsFrom(p), h = d.length && d.length < 8 ? d.map((x) => DE_DIR[x] || x).join(', ') : ''
      const landing = /land/i.test(String(p.type || p.kind || p.site_type || ''))
      out.push({ n: String(name).slice(0, 60), la: Math.round(la * 1e5) / 1e5, lo: Math.round(lo * 1e5) / 1e5, t: landing ? 'L' : 'T', h, c: iso, id: String(p.pge_site_id || p.id || '') })
    }
    return out
  }

  function dist(a, b, c, d) {
    const R = 6371000, r = Math.PI / 180, dl = (c - a) * r, dn = (d - b) * r
    const x = Math.sin(dl / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin(dn / 2) ** 2
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(x)))
  }

  // ---- Speicher (IndexedDB), Arbeitskopie im Speicher ----
  let all = [], meta = {}, dbp = null
  const db = () => dbp || (dbp = new Promise((res, rej) => {
    const q = indexedDB.open('flugbuch_sites', 1)
    q.onupgradeneeded = () => q.result.createObjectStore('c')
    q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error)
  }))
  const tx = async (mode, fn) => { const d = await db(); return new Promise((res, rej) => { const t = d.transaction('c', mode), r = fn(t.objectStore('c')); t.oncomplete = () => res(r && r.result); t.onerror = () => rej(t.error) }) }
  const rebuild = (store) => { all = []; const seen = new Set(); for (const k of Object.keys(store)) for (const x of store[k].sites || []) { const key = x.t + '|' + x.n.toLowerCase() + '|' + x.la.toFixed(3) + '|' + x.lo.toFixed(3); if (seen.has(key)) continue; seen.add(key); all.push(x) } }
  async function init() {
    try {
      const d = await db(), store = {}
      await new Promise((res) => { const r = d.transaction('c').objectStore('c').openCursor(); r.onsuccess = () => { const c = r.result; if (c) { store[c.key] = c.value; c.continue() } else res() }; r.onerror = () => res() })
      meta = {}; for (const k of Object.keys(store)) meta[k] = { n: (store[k].sites || []).length, at: store[k].at }
      rebuild(store)
    } catch (e) { all = [] }
  }
  async function put(iso, sites) {
    await tx('readwrite', (s) => s.put({ sites, at: Date.now() }, iso))
    await init()
  }
  async function remove(iso) { await tx('readwrite', (s) => s.delete(iso)); await init() }

  // Grobe Umrisse (Süd, Nord, West, Ost) für das Laden in Kacheln, falls die Länderabfrage nicht antwortet
  const BOX = { DE: [47.2, 55.1, 5.8, 15.1], AT: [46.3, 49.1, 9.5, 17.2], CH: [45.8, 47.9, 5.9, 10.6], IT: [36.6, 47.1, 6.6, 18.6], FR: [41.3, 51.2, -5.2, 9.7] }
  const HOSTS = ['https://www.paragliding.earth', 'https://www.paraglidingearth.com']
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  let pgeDownAt = 0 // ParaglidingEarth zuletzt nicht erreichbar (Serverfehler/keine Antwort): 10 Minuten lang gar nicht erst versuchen
  const pgeDown = () => Date.now() - pgeDownAt < 600000
  const serverErr = (m) => /HTTP 5\d\d|HTTP 429|keine Antwort|timeout|Failed|network/i.test(String(m))
  const notes = {} // Hinweis je Land, wenn nicht ParaglidingEarth die Quelle war

  /** eine Adresse abfragen (bei 503/429 bis zu 3 Mal mit Pause) -> Plätze oder wirft Fehlertext */
  async function ask(url, iso, http, tries) {
    let why = ''
    for (let k = 0; k < (tries || 3); k++) {
      let r
      try { r = await http({ url, method: 'GET', headers: { Accept: '*/*', 'User-Agent': 'Mozilla/5.0 (Android) Flugbuch/1.0' } }) } catch (e) { why = String((e && e.message) || e).slice(0, 40); await sleep(800); continue }
      const body = String(r.body || '')
      if (r.status >= 200 && r.status < 300) {
        let sites = /<(takeoff|landing)[\s>]/.test(body) ? parse(body, iso) : []
        if (!sites.length && /^\s*[{\[]/.test(body)) sites = parseGeo(body, iso)
        if (sites.length || /<results>\s*0\s*<\/results>/.test(body) || /"features"\s*:\s*\[\s*\]/.test(body)) return sites
        why = 'unbekanntes Format (' + body.slice(0, 40).replace(/\s+/g, ' ') + ')'
        break
      }
      why = 'HTTP ' + r.status
      if ((r.status === 503 || r.status === 429 || r.status === 502) && k + 1 < (tries || 3)) { await sleep(1500 * (k + 1)); continue }
      break
    }
    throw new Error(why || 'keine Antwort')
  }

  /** OpenStreetMap-Elemente (Overpass, out center tags) -> Plätze */
  function parseOsm(text, iso) {
    let j; try { j = JSON.parse(text) } catch (e) { return [] }
    const out = [], seen = new Set()
    const yes = (v) => v === 'yes' || v === 'permissive'
    for (const e of (j && j.elements) || []) {
      const t = e.tags || {}, la = e.lat != null ? e.lat : e.center && e.center.lat, lo = e.lon != null ? e.lon : e.center && e.center.lon
      if (la == null || lo == null) continue
      const name = String(t.name || t['name:de'] || '').trim()
      const kinds = []
      if (yes(t['free_flying:takeoff']) || t['free_flying:site'] === 'takeoff') kinds.push('T')
      if (yes(t['free_flying:landing']) || t['free_flying:site'] === 'landing') kinds.push('L')
      if (!kinds.length && /landeplatz|landing|atterrissage|landeplaats/i.test(name)) kinds.push('L')
      if (!kinds.length && /startplatz|takeoff|décollage|decollage|decollo|start/i.test(name)) kinds.push('T')
      for (const k of kinds) {
        const n = name || (k === 'T' ? 'Startplatz' : 'Landeplatz')
        const key = k + n + la.toFixed(4) + lo.toFixed(4); if (seen.has(key)) continue; seen.add(key)
        out.push({ n: n.slice(0, 60), la: Math.round(la * 1e5) / 1e5, lo: Math.round(lo * 1e5) / 1e5, t: k, h: '', c: iso, id: 'osm' + e.id })
      }
    }
    return out
  }

  const VELI = 'https://data.velivole.fr/data/launch_sites.min.geojson'
  let veliText = ''
  /** Zweite Quelle: Startplatzliste von Velivole (GeoJSON, ganz Europa), gefiltert auf das Land */
  async function loadVeli(iso, http, say, stop) {
    stop(); say(iso + ': Velivole-Liste …', 0.2)
    if (!veliText) {
      const r = await http({ url: VELI, method: 'GET', headers: { Accept: '*/*', 'User-Agent': 'Flugbuch/1.0 (Android)' } })
      if (r.status < 200 || r.status >= 300) throw new Error('Velivole HTTP ' + r.status)
      veliText = String(r.body || '')
    }
    const sites = parseGeo(veliText, iso, { box: BOX[iso], strict: true })
    if (!sites.length) throw new Error('Velivole: keine Plätze für ' + iso)
    return sites
  }

  /** Ersatzquelle OpenStreetMap über Overpass */
  async function loadOsm(iso, http, say, stop) {
    const q = '[out:json][timeout:180];area["ISO3166-1"="' + iso + '"][admin_level=2]->.a;nwr["sport"="free_flying"](area.a);out center tags;'
    let why = ''
    for (const h of ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://overpass.private.coffee/api/interpreter']) {
      for (let k = 0; k < 2; k++) {
        stop(); say(iso + ': OpenStreetMap (' + h.replace(/^https:\/\/|\/api.*/g, '') + ') …', 0.3)
        try {
          const r = await http({ url: h + '?data=' + encodeURIComponent(q), method: 'GET', headers: { Accept: '*/*', 'User-Agent': 'Flugbuch/1.0 (Android)' } })
          if (r.status >= 200 && r.status < 300) { const s = parseOsm(String(r.body || ''), iso); if (s.length) return s; why = 'OSM: keine Plätze'; break }
          why = 'OSM HTTP ' + r.status
          if (r.status === 429 || r.status === 504 || r.status === 503) { await sleep(3000); continue }
          break
        } catch (e) { why = 'OSM: ' + String((e && e.message) || e).slice(0, 40); await sleep(1500) }
      }
    }
    throw new Error(why)
  }

  /** Land laden: erst als Ganzes, sonst in Kacheln. http(q) -> {status, body}. progress(text). Gibt die Zahl der Plätze zurück. */
  async function load(iso, http, progress, cancel) {
    iso = iso.toUpperCase()
    const say = (t, f) => { try { progress && progress(t, f) } catch (e) { /* egal */ } }
    const stop = () => { if (cancel && cancel()) throw new Error('abgebrochen') }
    say(iso + ': Verbindung …', 0.02)
    const errs = []
    if (pgeDown()) errs.push('ParaglidingEarth: Server antwortet nicht (übersprungen)')
    for (const h of pgeDown() ? [] : HOSTS) {
      stop()
      try {
        const sites = await ask(h + '/api/getCountrySites.php?iso=' + iso.toLowerCase() + '&style=detailled', iso, http, 1)
        if (sites.length) { say(iso + ': speichere …', 0.99); await put(iso, sites); delete notes[iso]; return sites.length }
      } catch (e) { errs.push(h.replace(/^https:\/\/(www\.)?/, '') + ': ' + e.message); if (serverErr(e.message)) { pgeDownAt = Date.now(); break } }
    }
    const bx = BOX[iso]
    const skipTiles = pgeDown()
    const viaOsm = async (why) => {
      let vs = [], vw = '', os = [], ow = ''
      const [rv, ro] = await Promise.allSettled([loadVeli(iso, http, say, stop), loadOsm(iso, http, say, stop)])
      for (const r of [rv, ro]) if (r.status === 'rejected' && /abgebrochen/.test(String(r.reason && r.reason.message))) throw r.reason
      if (rv.status === 'fulfilled') vs = rv.value; else vw = String(rv.reason && rv.reason.message)
      if (ro.status === 'fulfilled') os = ro.value; else ow = String(ro.reason && ro.reason.message)
      if (!vs.length && !os.length) throw new Error(vw + ' | ' + ow)
      // Velivole: Startplätze (mit Ausrichtung); OpenStreetMap: Landeplätze und Starts, die Velivole nicht kennt
      const all3 = vs.concat(os.filter((o) => o.t === 'L' || !vs.some((v) => v.t === 'T' && dist(v.la, v.lo, o.la, o.lo) < 200)))
      notes[iso] = 'ParaglidingEarth nicht nutzbar (' + why + ') – Plätze aus ' + [vs.length ? 'Velivole' : '', os.length ? 'OpenStreetMap' : ''].filter(Boolean).join(' und ')
      say(iso + ': speichere …', 0.99); await put(iso, all3); return all3.length
    }
    if (!bx || skipTiles) { try { return await viaOsm(errs.join(' | ')) } catch (e) { if (/abgebrochen/.test(e.message)) throw e; throw new Error(errs.concat([e.message]).join(' | ') || 'keine Antwort') } }
    // Kacheln von 2° Breite und 3° Länge
    const tiles = []
    for (let la = bx[0]; la < bx[1]; la += 1) for (let lo = bx[2]; lo < bx[3]; lo += 1.5) tiles.push([la, Math.min(la + 1, bx[1]), lo, Math.min(lo + 1.5, bx[3])])
    const all2 = new Map(); let fail = 0, lastWhy = ''
    for (let i = 0; i < tiles.length; i++) {
      const [s0, n0, w0, e0] = tiles[i]
      stop()
      say(iso + ': Kachel ' + (i + 1) + ' von ' + tiles.length + ' · ' + all2.size + ' Plätze' + (fail ? ' · ' + fail + ' Fehler (' + lastWhy + ')' : ''), 0.1 + 0.88 * i / tiles.length)
      const q0 = 'north=' + n0 + '&south=' + s0 + '&east=' + e0 + '&west=' + w0
      let got = null
      for (const u of [HOSTS[0] + '/api/getBoundingBoxSites.php?' + q0 + '&style=detailled&limit=500', HOSTS[0] + '/api/getBoundingBoxSites.php?' + q0 + '&limit=500', HOSTS[0] + '/api/geojson/getBoundingBoxSites.php?' + q0 + '&limit=500', HOSTS[1] + '/api/getBoundingBoxSites.php?' + q0 + '&limit=500']) {
        try { got = await ask(u, iso, http, 1); break } catch (e) { lastWhy = e.message; if (serverErr(e.message)) break }
      }
      if (got) for (const x of got) all2.set(x.t + x.n + x.la.toFixed(4) + x.lo.toFixed(4), x); else { fail++; if (!all2.size && fail >= 2 && serverErr(lastWhy)) { pgeDownAt = Date.now(); break } }
      await sleep(350)
    }
    if (!all2.size) {
      const why = errs.concat(['Kacheln: ' + lastWhy]).join(' | ')
      try { return await viaOsm(why) } catch (e) { if (/abgebrochen/.test(e.message)) throw e; throw new Error(why + ' | ' + e.message) }
    }
    delete notes[iso]
    say(iso + ': speichere …', 0.99)
    await put(iso, [...all2.values()])
    if (fail) throw new Error(all2.size + ' Plätze geladen, aber ' + fail + ' von ' + tiles.length + ' Kacheln fehlten (' + lastWhy + ') – später „Aktualisieren“')
    return all2.size
  }

  /** nächster Platz der Art kind ('T' Start, 'L' Landung) innerhalb maxM Meter */
  function nearest(lat, lon, kind, maxM) {
    let best = null, bd = maxM
    for (const s of all) {
      if (s.t !== kind || Math.abs(s.la - lat) > 0.01 || Math.abs(s.lo - lon) > 0.02) continue
      const d = dist(lat, lon, s.la, s.lo)
      if (d <= bd) { bd = d; best = s }
    }
    return best
  }
  root.FBSites = { notes, COUNTRIES, parse, parseGeo, parseOsm, init, load, remove, nearest, dist, all: () => all, meta: () => meta, count: () => all.length }
  if (typeof module !== 'undefined') module.exports = root.FBSites
})(typeof window !== 'undefined' ? window : globalThis)
