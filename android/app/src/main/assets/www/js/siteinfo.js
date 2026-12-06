// Platz-Info online: Beschreibung, Anreise, Regeln eines Start-/Landeplatzes von ParaglidingEarth abrufen
// (nur beim Anschauen, ein kleiner Abruf) und bei Bedarf mit einem Übersetzungsdienst ins Deutsche bringen.
;(function (root) {
  'use strict'
  const HOSTS = ['https://www.paragliding.earth', 'https://www.paraglidingearth.com']
  const un = (s) => String(s).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/\n{3,}/g, '\n\n').trim()
  const tag = (s, n) => { const m = new RegExp('<' + n + '>([\\s\\S]*?)</' + n + '>').exec(s); return m ? un(m[1]) : '' }
  // Feldname -> Beschriftung (Reihenfolge der Anzeige)
  const FIELDS = {
    T: [['takeoff_altitude', 'Starthöhe (m)'], ['takeoff_description', 'Beschreibung'], ['going_there', 'Anreise'], ['flight_rules', 'Regeln'], ['comments', 'Hinweise'], ['weather', 'Wetter']],
    L: [['landing_altitude', 'Höhe (m)'], ['landing_description', 'Beschreibung'], ['landing_comments', 'Hinweise'], ['comments', 'Hinweise']]
  }
  const dist = (a, b, c, d) => { const r = Math.PI / 180, x = Math.sin((c - a) * r / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin((d - b) * r / 2) ** 2; return 12742000 * Math.asin(Math.min(1, Math.sqrt(x))) }

  /** XML (getAroundLatLngSites, detailled) -> {fields:[[Label,Text]], url} für den Platz x ({t,la,lo,id,n}) oder null */
  function pick(xml, x) {
    const kind = x.t === 'T' ? 'takeoff' : 'landing'
    const re = new RegExp('<' + kind + '>([\\s\\S]*?)</' + kind + '>', 'g'); let m, best = null, bd = 1e9
    while ((m = re.exec(xml))) {
      const b = m[1].replace(/<(takeoff_parking|landing_parking|alternate_takeoffs|alternate_landings)>[\s\S]*?<\/\1>/g, '')
      const la = parseFloat(tag(b, x.t === 'T' ? 'lat' : 'landing_lat') || tag(b, 'lat')), lo = parseFloat(tag(b, x.t === 'T' ? 'lng' : 'landing_lng') || tag(b, 'lng'))
      const id = tag(b, x.t === 'T' ? 'pge_site_id' : 'landing_pge_site_id') || tag(b, 'pge_site_id')
      const d = isFinite(la) && isFinite(lo) ? dist(x.la, x.lo, la, lo) : 1e9
      const score = (x.id && id && String(x.id) === String(id) ? -1 : 0) + d / 1e6
      if (score < bd && (d < 400 || (x.id && String(x.id) === String(id)))) { bd = score; best = { b, id } }
    }
    if (!best) return null
    const fields = []; const seen = new Set()
    for (const [k, l] of FIELDS[x.t]) { const v = tag(best.b, k); if (v && v !== '0' && !seen.has(v)) { seen.add(v); fields.push([l, v]) } }
    const link = tag(best.b, 'pge_link') || (best.id ? 'https://www.paragliding.earth/site/' + best.id : '')
    return { fields, url: link }
  }

  async function detail(x, http) {
    if (/^osm/.test(String(x.id))) x = Object.assign({}, x, { id: '' })
    let why = ''
    for (const h of HOSTS) {
      const u = h + '/api/getAroundLatLngSites.php?lat=' + x.la + '&lng=' + x.lo + '&distance=0.6&limit=12&style=detailled'
      for (let k = 0; k < 2; k++) {
        try {
          const r = await http({ url: u, method: 'GET', headers: { Accept: '*/*', 'User-Agent': 'Mozilla/5.0 (Android) Flugbuch/1.0' } })
          if (r.status >= 200 && r.status < 300) return pick(String(r.body || ''), x) || { fields: [], url: '' }
          why = 'HTTP ' + r.status; if (r.status === 503 || r.status === 429) { await new Promise((q) => setTimeout(q, 1200)); continue } break
        } catch (e) { why = String((e && e.message) || e).slice(0, 40); break }
      }
    }
    throw new Error(why || 'keine Antwort')
  }

  // ---------- Übersetzen (MyMemory, kostenlos, ca. 500 Zeichen je Anfrage) ----------
  const DE_WORDS = /\b(der|die|das|und|nicht|mit|ist|auf|von|für|zum|zur|bei|sind|wird|nach|oder|ein|eine|einen|dem|den)\b/gi
  const looksGerman = (t) => ((t.match(DE_WORDS) || []).length / Math.max(1, t.split(/\s+/).length)) > 0.12
  function chunks(t, max) {
    const out = []; let cur = ''
    for (const s of t.replace(/\r/g, '').split(/(?<=[.!?\n])\s+/)) {
      if ((cur + ' ' + s).length > max && cur) { out.push(cur); cur = '' }
      if (s.length > max) { for (let i = 0; i < s.length; i += max) out.push(s.slice(i, i + max)); continue }
      cur = cur ? cur + ' ' + s : s
    }
    if (cur) out.push(cur)
    return out
  }
  const CK = 'fb_tr'
  const cget = () => { try { return JSON.parse(localStorage.getItem(CK) || '{}') } catch (e) { return {} } }
  const cset = (o) => { try { const k = Object.keys(o); if (k.length > 150) for (const x of k.slice(0, k.length - 150)) delete o[x]; localStorage.setItem(CK, JSON.stringify(o)) } catch (e) { /* egal */ } }
  async function toDe(text, http) {
    if (looksGerman(text)) return text
    const c = cget(); if (c[text]) return c[text]
    const parts = []
    for (const p of chunks(text, 450)) {
      const r = await http({ url: 'https://api.mymemory.translated.net/get?langpair=' + encodeURIComponent('Autodetect|de') + '&q=' + encodeURIComponent(p), method: 'GET', headers: { Accept: 'application/json' } })
      if (r.status !== 200) throw new Error('Übersetzungsdienst HTTP ' + r.status)
      const j = JSON.parse(r.body)
      if (j.quotaFinished || /MYMEMORY WARNING|QUOTA/i.test(String((j.responseData && j.responseData.translatedText) || ''))) throw new Error('Tageskontingent des Übersetzungsdienstes aufgebraucht')
      parts.push(String((j.responseData && j.responseData.translatedText) || p))
    }
    const res = parts.join(' '); c[text] = res; cset(c); return res
  }

  root.FBSiteInfo = { pick, detail, toDe, chunks, looksGerman }
  if (typeof module !== 'undefined') module.exports = root.FBSiteInfo
})(typeof window !== 'undefined' ? window : globalThis)
