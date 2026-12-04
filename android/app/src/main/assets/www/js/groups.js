/* Gruppierung wie im Mein Tourentagebuch: Reisen (automatisch erkannt + eigene Zeiträume), Gebiete (Region aus Ortssuche, je Zelle von ca. 50 km,
   oder eigener Name je Startplatz), Orte, Tage. Reine Logik, läuft in der App und unter Node (tests/run.js).
   Ein Eintrag ist {id, site, area, summary:{takeoffTimeMs, takeoffLat, takeoffLon, durationS, trackLengthM, maxAlt, thermalCount}} . */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./core.js'))
  else root.FBGroups = factory(root.FBCore)
})(typeof self !== 'undefined' ? self : this, function (Core) {
  'use strict'
  const dayNo = (ms) => { const d = new Date(ms); return Math.round(new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() / 86400000) }
  const dayKey = (ms) => { const d = new Date(ms); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') }
  const T = (r) => r.summary.takeoffTimeMs
  const dist = (a, b) => Core.distanceM(a.summary.takeoffLat, a.summary.takeoffLon, b.summary.takeoffLat, b.summary.takeoffLon)

  /** Heimat: von Hand gesetzt, sonst das Gebiet (30 km) mit den meisten Flügen, wenn es mindestens 6 Flüge und 35 % aller Flüge hat. */
  function home(list, manual) {
    if (manual && isFinite(manual.lat) && isFinite(manual.lon)) return [[manual.lat, manual.lon]]
    if (list.length < 6) return []
    const cl = []
    for (const r of list) {
      const la = r.summary.takeoffLat, lo = r.summary.takeoffLon, c = cl.find((c) => Core.distanceM(c[0], c[1], la, lo) <= 30000)
      if (c) { c[0] += (la - c[0]) / (c[2] + 1); c[1] += (lo - c[1]) / (c[2] + 1); c[2]++ } else cl.push([la, lo, 1])
    }
    cl.sort((a, b) => b[2] - a[2])
    return cl[0][2] >= 6 && cl[0][2] >= list.length * 0.35 ? [[cl[0][0], cl[0][1]]] : []
  }

  function sumOf(items) {
    const s = (f) => items.reduce((a, r) => a + f(r.summary), 0)
    return { flights: items.length, hours: s((x) => x.durationS) / 3600, km: s((x) => x.trackLengthM) / 1000, maxAlt: items.reduce((a, r) => Math.max(a, r.summary.maxAlt), 0), thermals: s((x) => x.thermalCount) }
  }

  /** Reisen wie im Tagebuch: Flüge mehr als 60 km von zu Hause; ein Flug zu Hause beendet die Reise; mehr als 1 Tag Pause beginnt eine neue Reise,
      außer es sind höchstens 7 Tage und der Flug liegt höchstens 150 km von einem Flug der Reise entfernt. Mindestens minDays Tage. */
  function detectTrips(list, homes, minDays) {
    if (!homes || !homes.length) return []
    const ts = list.slice().sort((a, b) => T(a) - T(b)), out = []
    let cur = []
    const flush = () => { if (cur.length && new Set(cur.map((r) => dayNo(T(r)))).size >= (minDays || 2)) out.push(make(cur)); cur = [] }
    for (const r of ts) {
      const far = Math.min(...homes.map((h) => Core.distanceM(h[0], h[1], r.summary.takeoffLat, r.summary.takeoffLon))) > 60000
      if (!far) { flush(); continue }
      if (cur.length) {
        const gap = dayNo(T(r)) - dayNo(T(cur[cur.length - 1])), close = cur.some((q) => dist(q, r) <= 150000)
        if (gap > 1 && !(gap <= 7 && close)) flush()
      }
      cur.push(r)
    }
    flush()
    return out.reverse()
  }
  function make(items, id, name) {
    const first = T(items[0]), last = T(items[items.length - 1])
    return { id: id || 'a' + first, name: name || '', auto: !id, first, last, items, days: new Set(items.map((r) => dayNo(T(r)))).size, sum: sumOf(items) }
  }
  /** Eigene Zeiträume {id,name,from,to} (Millisekunden; to = Beginn des letzten Tages). Flüge, die hineinfallen. */
  function manualTrips(list, defs) {
    return (defs || []).map((d) => { const items = list.filter((r) => T(r) >= d.from && T(r) < d.to + 86400000).sort((a, b) => T(a) - T(b)); return items.length ? make(items, d.id, d.name) : Object.assign(make([{ summary: { takeoffTimeMs: d.from, durationS: 0, trackLengthM: 0, maxAlt: 0, thermalCount: 0 } }], d.id, d.name), { items: [], days: 0, sum: sumOf([]) }) }).sort((a, b) => b.first - a.first)
  }
  /** Alle Reisen: eigene Zeiträume haben Vorrang; automatisch erkannte, die sich mit einem eigenen Zeitraum überschneiden oder ausgeblendet sind, fallen weg. */
  function trips(list, ctx) {
    const man = manualTrips(list, ctx.trips), auto = detectTrips(list, home(list, ctx.home), 2).filter((a) => !(ctx.hidden || {})[a.id] && !man.some((m) => m.first <= a.last + 86400000 && m.last + 86400000 >= a.first))
    const all = man.concat(auto).sort((a, b) => b.first - a.first)
    for (const t of all) { const nm = (ctx.tripNames || {})[t.id]; if (nm) t.name = nm }
    return all
  }
  const MONTH = (ms) => new Date(ms).toLocaleDateString('de-DE', { month: 'long' })
  function season(a, b) {
    const m = new Date((a + b) / 2), v = (m.getMonth() + 1) * 100 + m.getDate(), y = m.getFullYear()
    if (v >= 320 && v < 621) return 'Frühjahr ' + y
    if (v >= 621 && v < 923) return 'Sommer ' + y
    if (v >= 923 && v < 1221) return 'Herbst ' + y
    return v >= 1221 ? 'Winter ' + y + '/' + String(y + 1).slice(2) : 'Winter ' + (y - 1) + '/' + String(y).slice(2)
  }
  function range(a, b) {
    const A = new Date(a), B = new Date(b)
    if (A.getFullYear() === B.getFullYear() && A.getMonth() === B.getMonth()) return A.getDate() + '.–' + B.getDate() + '. ' + MONTH(a) + ' ' + A.getFullYear()
    if (A.getFullYear() === B.getFullYear()) return A.getDate() + '. ' + MONTH(a) + ' – ' + B.getDate() + '. ' + MONTH(b) + ' ' + A.getFullYear()
    return A.toLocaleDateString('de-DE') + ' – ' + B.toLocaleDateString('de-DE')
  }
  /** Anzeigename einer Reise: eigener Name, sonst „Gebiet Jahreszeit Jahr“, sonst der Zeitraum. */
  function tripTitle(t, areaName) {
    if (t.name) return t.name
    return areaName ? areaName + ' ' + season(t.first, t.last) : 'Reise ' + range(t.first, t.last)
  }
  const cell = (r) => Math.round(r.summary.takeoffLat * 2) + ',' + Math.round(r.summary.takeoffLon * 2)
  /** Gebiet eines Fluges: eigener Name des Startplatzes, sonst Region der Zelle (aus der Ortssuche), sonst ''. */
  function areaOf(r, areas, cells) { return (r.site && areas && areas[r.site]) || r.area || (cells && cells[cell(r)]) || '' }
  /** Häufigstes Gebiet der Flüge einer Reise. */
  function tripArea(t, areas, cells) {
    const n = {}; for (const r of t.items) { const a = areaOf(r, areas, cells); if (a) n[a] = (n[a] || 0) + 1 }
    return Object.keys(n).sort((x, y) => n[y] - n[x]).slice(0, 2).join(' und ')
  }
  function tripOf(r, tl) { return tl.find((t) => t.items.some((x) => x.id === r.id)) || null }

  /** Gruppen für die Liste: mode = none | day | site | area | trip. Rückgabe [{key, title, items, sum}] (Flüge je Gruppe neueste zuerst). */
  function group(list, mode, ctx) {
    const items = list.slice().sort((a, b) => T(b) - T(a))
    if (mode === 'none') return [{ key: 'all', title: '', items, sum: sumOf(items) }]
    const tl = mode === 'trip' ? trips(list, ctx) : null
    const keyOf = {
      day: (r) => [dayKey(T(r)), new Date(T(r)).toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' })],
      site: (r) => [r.site || '~', r.site || 'Ohne Ort'],
      area: (r) => { const a = areaOf(r, ctx.areas, ctx.cells); return [a || '~', a || 'Ohne Gebiet'] },
      trip: (r) => { const t = tripOf(r, tl); return t ? [t.id, tripTitle(t, tripArea(t, ctx.areas, ctx.cells)) + ' · ' + range(t.first, t.last)] : ['~', 'Ohne Reise'] },
    }[mode]
    const m = new Map()
    for (const r of items) { const [k, title] = keyOf(r); if (!m.has(k)) m.set(k, { key: k, title, items: [] }); m.get(k).items.push(r) }
    const gs = [...m.values()]; for (const g of gs) g.sum = sumOf(g.items)
    if (mode === 'day' || mode === 'trip') gs.sort((a, b) => (a.key === '~') - (b.key === '~') || T(b.items[0]) - T(a.items[0]))
    else gs.sort((a, b) => (a.key === '~') - (b.key === '~') || b.items.length - a.items.length || (a.title < b.title ? -1 : 1))
    return gs
  }

  // ---- gelöschte Flüge merken, damit der Abgleich sie nicht zurückholt (wie „Steine“ im Tagebuch) ----
  function stone(r) { return { mt: r.mtId || '', t: T(r) } }
  function isDeleted(stones, mtId, startMs) { return (stones || []).some((s) => (mtId && s.mt && s.mt === String(mtId)) || (startMs != null && Math.abs(s.t - startMs) < 30000)) }

  return { dayKey, dayNo, home, detectTrips, manualTrips, trips, tripTitle, tripArea, tripOf, season, range, cell, areaOf, group, sumOf, stone, isDeleted }
})
