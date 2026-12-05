// Platzdatenbank: Start- und Landeplätze aus ParaglidingEarth (CC BY-SA 3.0), je Land geladen und lokal gespeichert.
// Erweiterbar: weitere Länder (ISO-Code) lassen sich in der App hinzufügen; Quelle und Länderliste stehen unten.
;(function (root) {
  'use strict'
  const COUNTRIES = [['DE', 'Deutschland'], ['AT', 'Österreich'], ['CH', 'Schweiz'], ['IT', 'Italien'], ['FR', 'Frankreich']]
  // Abfrage-Adressen (erste, die antwortet); ParaglidingEarth liefert XML.
  const urls = (iso) => ['https://www.paragliding.earth/api/getCountrySites.php?iso=' + iso.toLowerCase() + '&style=detailled',
    'https://www.paraglidingearth.com/api/getCountrySites.php?iso=' + iso.toLowerCase() + '&style=detailled',
    'http://www.paraglidingearth.com/api/getCountrySites.php?iso=' + iso.toLowerCase() + '&style=detailled']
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
  const rebuild = (store) => { all = []; for (const k of Object.keys(store)) all.push(...(store[k].sites || [])) }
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

  /** Land laden. http(q) -> {status, body}. Gibt die Zahl der Plätze zurück. */
  async function load(iso, http) {
    let last = 'keine Antwort'
    for (const url of urls(iso)) {
      try {
        const r = await http({ url, method: 'GET', headers: { Accept: 'application/xml,text/xml,*/*', 'User-Agent': 'Flugbuch/1.0 (Gleitschirm-Logbuch)' } })
        if (r.status >= 200 && r.status < 300 && /<(takeoff|landing)>/.test(r.body)) {
          const sites = parse(r.body, iso.toUpperCase())
          if (!sites.length) { last = 'keine Plätze gefunden'; continue }
          await put(iso.toUpperCase(), sites)
          return sites.length
        }
        last = 'Antwort ' + r.status
      } catch (e) { last = String(e && e.message || e) }
    }
    throw new Error(last)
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
  root.FBSites = { COUNTRIES, parse, init, load, remove, nearest, dist, all: () => all, meta: () => meta, count: () => all.length }
  if (typeof module !== 'undefined') module.exports = root.FBSites
})(typeof window !== 'undefined' ? window : globalThis)
