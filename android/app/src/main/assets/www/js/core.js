/* Kern der Auswertung: Geo-Hilfen, IGC/GPX lesen und schreiben, Flugerkennung, Thermiken, Gleitflüge, Statistik.
   Reine Logik ohne Browser-Abhängigkeit: läuft in der App und unter Node (tests/run.js).
   Ein Fix ist {t (ms, Unix), lat, lon, alt (m, Baro wenn vorhanden), gpsAlt}. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory()
  else root.FBCore = factory()
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict'
  const RAD = Math.PI / 180

  // ---------- Geo ----------
  function distanceM(lat1, lon1, lat2, lon2) {
    const dLat = (lat2 - lat1) * RAD, dLon = (lon2 - lon1) * RAD
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLon / 2) ** 2
    return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(a)))
  }
  function bearing(lat1, lon1, lat2, lon2) {
    const dLon = (lon2 - lon1) * RAD
    const y = Math.sin(dLon) * Math.cos(lat2 * RAD)
    const x = Math.cos(lat1 * RAD) * Math.sin(lat2 * RAD) - Math.sin(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.cos(dLon)
    return ((Math.atan2(y, x) / RAD) + 360) % 360
  }
  function angleDiff(a, b) {
    let d = (b - a) % 360
    if (d > 180) d -= 360
    if (d < -180) d += 360
    return d
  }

  // ---------- IGC ----------
  function parseIgc(text) {
    let dayStart = 0, lastSod = -1, dayOff = 0
    const fixes = []
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim()
      if (line.startsWith('HFDTE')) {
        const digits = line.substring(5).replace('DATE:', '').substring(0, 6)
        if (/^\d{6}$/.test(digits)) {
          dayStart = Date.UTC(2000 + +digits.substring(4, 6), +digits.substring(2, 4) - 1, +digits.substring(0, 2))
        }
      } else if (line.length >= 35 && line[0] === 'B') {
        const hh = +line.substring(1, 3), mm = +line.substring(3, 5), ss = +line.substring(5, 7)
        const latDeg = +line.substring(7, 9), latMin = +line.substring(9, 14)
        const lonDeg = +line.substring(15, 18), lonMin = +line.substring(18, 23)
        const pAlt = parseInt(line.substring(25, 30), 10) || 0
        const gAlt = parseInt(line.substring(30, 35), 10) || 0
        if ([hh, mm, ss, latDeg, latMin, lonDeg, lonMin].some(Number.isNaN)) continue
        const sod = hh * 3600 + mm * 60 + ss
        if (lastSod >= 0 && sod < lastSod) dayOff += 86400
        lastSod = sod
        let lat = latDeg + latMin / 60000, lon = lonDeg + lonMin / 60000
        if (line[14] === 'S') lat = -lat
        if (line[23] === 'W') lon = -lon
        fixes.push({ t: dayStart + (dayOff + sod) * 1000, lat, lon, alt: pAlt !== 0 ? pAlt : gAlt, gpsAlt: gAlt })
      }
    }
    return { fixes, source: 'IGC' }
  }

  const p2 = (n) => (n < 10 ? '0' : '') + n
  function pad(n, l) { let s = String(n); while (s.length < l) s = '0' + s; return s }

  /** IGC-Datei erzeugen (nicht signiert, für DHV-XC und XContest ausreichend). */
  function writeIgc(fixes, pilot, glider) {
    const out = []
    const d = new Date(fixes.length ? fixes[0].t : 0)
    out.push('AXXXFlugbuch')
    out.push('HFDTE' + p2(d.getUTCDate()) + p2(d.getUTCMonth() + 1) + p2(d.getUTCFullYear() % 100))
    out.push('HFPLTPILOTINCHARGE:' + (pilot || ''))
    out.push('HFGTYGLIDERTYPE:' + (glider || ''))
    out.push('HFFTYFRTYPE:Flugbuch')
    out.push('HFDTM100GPSDATUM:WGS-1984')
    for (const f of fixes) {
      const t = new Date(f.t)
      const latM = Math.round(Math.abs(f.lat) * 60000), lonM = Math.round(Math.abs(f.lon) * 60000)
      out.push('B' + p2(t.getUTCHours()) + p2(t.getUTCMinutes()) + p2(t.getUTCSeconds()) +
        pad(Math.floor(latM / 60000), 2) + pad(latM % 60000, 5) + (f.lat >= 0 ? 'N' : 'S') +
        pad(Math.floor(lonM / 60000), 3) + pad(lonM % 60000, 5) + (f.lon >= 0 ? 'E' : 'W') +
        'A' + pad(Math.round(f.alt), 5) + pad(Math.round(f.gpsAlt != null ? f.gpsAlt : f.alt), 5))
    }
    return out.join('\r\n') + '\r\n'
  }

  // ---------- GPX ----------
  function parseGpx(text) {
    const fixes = []
    const re = /<trkpt\b([^>]*?)(?:\/>|>([\s\S]*?)<\/trkpt>)/g
    let m
    while ((m = re.exec(text))) {
      const attrs = m[1], body = m[2] || ''
      const la = /lat\s*=\s*["']([-+0-9.eE]+)["']/.exec(attrs), lo = /lon\s*=\s*["']([-+0-9.eE]+)["']/.exec(attrs)
      const tm = /<time>\s*([^<\s]+)\s*<\/time>/.exec(body)
      if (!la || !lo || !tm) continue
      const t = Date.parse(tm[1])
      if (Number.isNaN(t)) continue
      const el = /<ele>\s*([-+0-9.eE]+)\s*<\/ele>/.exec(body)
      fixes.push({ t, lat: +la[1], lon: +lo[1], alt: el ? +el[1] : 0 })
    }
    const tn = /<trk\b[^>]*>\s*(?:<[^>]+>[^<]*<\/[^>]+>\s*)*?<name>\s*([^<]*?)\s*<\/name>/.exec(text)
    return { fixes, source: 'GPX', trackName: tn ? tn[1].replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'") : '' }
  }

  function writeGpx(fixes, name) {
    const l = ['<?xml version="1.0" encoding="UTF-8"?>',
      '<gpx version="1.1" creator="Flugbuch" xmlns="http://www.topografix.com/GPX/1/1">',
      '<trk><name>' + String(name || 'Flug').replace(/[<&>]/g, '') + '</name><trkseg>']
    for (const f of fixes) {
      l.push('<trkpt lat="' + f.lat.toFixed(6) + '" lon="' + f.lon.toFixed(6) + '"><ele>' + f.alt.toFixed(1) + '</ele><time>' + new Date(f.t).toISOString().replace('.000Z', 'Z') + '</time></trkpt>')
    }
    l.push('</trkseg></trk></gpx>')
    return l.join('\n') + '\n'
  }

  /** Datei nach Inhalt erkennen und lesen. */
  /** „Buchenberg (NW)“ → { site: 'Buchenberg', heading: 'NW' }; nur wenn die Klammer eine Himmelsrichtung ist. */
  function parseSiteName(name) {
    const m = /^\s*(.+?)\s*\(\s*(N|NNO|NO|ONO|O|OSO|SO|SSO|S|SSW|SW|WSW|W|WNW|NW|NNW|NE|E|SE)\s*\)\s*$/i.exec(name || '')
    if (!m) return null
    return { site: m[1], heading: m[2].toUpperCase().replace(/E/g, 'O') }
  }

  function parseAny(text) {
    const head = text.slice(0, 2000)
    if (/<gpx\b|<trkpt\b/.test(head) || /<trkpt\b/.test(text)) return parseGpx(text)
    return parseIgc(text)
  }

  /** Teildateien (z.B. _p01, _p02 der Uhr) zusammenführen, nach Zeit sortiert, ohne Doppelte. */
  function mergeFixes(parts) {
    const all = [].concat(...parts.map((p) => p.fixes)).sort((a, b) => a.t - b.t)
    const out = []
    for (const f of all) if (!out.length || f.t > out[out.length - 1].t) out.push(f)
    return out
  }

  // ---------- Analyse ----------
  const C = {
    MOVING_MS: 3.3, MOVING_MIN_S: 15, CIRCLE_RATE: 6, CIRCLE_MERGE_S: 8, CIRCLE_MIN_TURN: 270,
    THERMAL_MIN_S: 20, THERMAL_MAX_S: 1800, THERMAL_MIN_GAIN: 10, THERMAL_MIN_CLIMB: 0.1,
    GLIDE_MIN_S: 30, GAIN_HYST: 3, SOAR_BAND: 40, SOAR_MIN_S: 120,
  }

  function analyze(fixes) {
    const n = fixes.length
    if (n < 2) throw new Error('Zu wenige Punkte')
    const t = fixes.map((f) => f.t), alt = fixes.map((f) => f.alt)
    const stepDist = new Float64Array(n - 1), stepBrg = new Float64Array(n - 1), stepTurn = new Float64Array(n - 1)
    for (let i = 0; i < n - 1; i++) stepDist[i] = distanceM(fixes[i].lat, fixes[i].lon, fixes[i + 1].lat, fixes[i + 1].lon)
    let lastB = 0
    for (let i = 0; i < n - 1; i++) {
      if (stepDist[i] >= 0.5) lastB = bearing(fixes[i].lat, fixes[i].lon, fixes[i + 1].lat, fixes[i + 1].lon)
      stepBrg[i] = lastB
    }
    for (let i = 1; i < n - 1; i++) stepTurn[i] = stepDist[i] >= 0.5 && stepDist[i - 1] >= 0.5 ? angleDiff(stepBrg[i - 1], stepBrg[i]) : 0
    const lowIdx = (i, w) => { let k = i; while (k > 0 && t[i] - t[k - 1] <= w) k--; return k }
    const highIdx = (i, w) => { let k = i; while (k < n - 1 && t[k + 1] - t[i] <= w) k++; return k }
    const cumDist = new Float64Array(n), cumTurn = new Float64Array(n)
    for (let i = 1; i < n; i++) { cumDist[i] = cumDist[i - 1] + stepDist[i - 1]; cumTurn[i] = cumTurn[i - 1] + stepTurn[i - 1] }
    const vario = new Float64Array(n), speed = new Float64Array(n), turnRate = new Float64Array(n)
    // Bei dünn aufgezeichneten Tracks (Lücken von vielen Sekunden) hat das Zeitfenster keinen Nachbarn: dann den nächsten Punkt nehmen.
    const win = (i, w) => { let lo = lowIdx(i, w), hi = highIdx(i, w); if (hi === lo) { lo = Math.max(0, i - 1); hi = Math.min(n - 1, i + 1) } return [lo, hi] }
    for (let i = 0; i < n; i++) {
      let [lo, hi] = win(i, 3000)
      vario[i] = hi > lo ? (alt[hi] - alt[lo]) / ((t[hi] - t[lo]) / 1000) : 0
      ;[lo, hi] = win(i, 2000)
      speed[i] = hi > lo ? (cumDist[hi] - cumDist[lo]) / ((t[hi] - t[lo]) / 1000) : 0
      lo = lowIdx(i, 4000); hi = highIdx(i, 4000)
      turnRate[i] = hi - lo >= 2 ? (cumTurn[hi - 1] - cumTurn[lo]) / ((t[hi - 1] - t[lo]) / 1000) : 0
    }

    // Start und Landung: erste und letzte anhaltende Bewegung
    let takeoff = -1, landing = -1
    for (let i = 0; i < n;) {
      if (speed[i] >= C.MOVING_MS) {
        let j = i
        while (j + 1 < n && speed[j + 1] >= C.MOVING_MS) j++
        if ((t[j] - t[i]) / 1000 >= C.MOVING_MIN_S) { if (takeoff < 0) takeoff = i; landing = j }
        i = j + 1
      } else i++
    }
    const detected = takeoff >= 0
    if (!detected) { takeoff = 0; landing = n - 1 }

    // Kreisen
    const raw = []
    for (let i = takeoff; i <= landing;) {
      if (Math.abs(turnRate[i]) >= C.CIRCLE_RATE) {
        let j = i, k = i
        while (k + 1 <= landing) {
          k++
          if (Math.abs(turnRate[k]) >= C.CIRCLE_RATE) j = k
          else if ((t[k] - t[j]) / 1000 > C.CIRCLE_MERGE_S) break
        }
        raw.push({ a: i, b: j })
        i = j + 1
      } else i++
    }
    const circ = raw.filter((s) => {
      let sum = 0
      for (let k = s.a; k < s.b; k++) sum += Math.abs(stepTurn[k])
      return sum >= C.CIRCLE_MIN_TURN
    })

    const thermals = []
    for (const s of circ) {
      const dur = (t[s.b] - t[s.a]) / 1000, gain = alt[s.b] - alt[s.a]
      if (dur < C.THERMAL_MIN_S || dur > C.THERMAL_MAX_S) continue
      if (gain < C.THERMAL_MIN_GAIN || gain / dur < C.THERMAL_MIN_CLIMB) continue
      let sumAbs = 0, net = 0, maxV = -1e9, la = 0, lo = 0
      for (let k = s.a; k <= s.b; k++) {
        if (k < n - 1) { sumAbs += Math.abs(stepTurn[k]); net += stepTurn[k] }
        maxV = Math.max(maxV, vario[k]); la += fixes[k].lat; lo += fixes[k].lon
      }
      const cnt = s.b - s.a + 1
      const dir = Math.abs(net) < 0.5 * sumAbs ? 'MIXED' : net > 0 ? 'RIGHT' : 'LEFT'
      thermals.push({ startIdx: s.a, endIdx: s.b, durationS: dur, startAlt: alt[s.a], endAlt: alt[s.b], gain, avgClimb: gain / dur, maxClimb: maxV, turns: sumAbs / 360, direction: dir, lat: la / cnt, lon: lo / cnt })
    }

    // Gleitflüge zwischen den Kreis-Abschnitten
    const glides = []
    const bounds = []
    let from = takeoff
    for (const s of circ) { bounds.push([from, s.a]); from = s.b }
    bounds.push([from, landing])
    for (const [a, b] of bounds) {
      if (b <= a) continue
      const dur = (t[b] - t[a]) / 1000
      if (dur < C.GLIDE_MIN_S) continue
      const dist = cumDist[b] - cumDist[a], loss = alt[a] - alt[b]
      glides.push({ startIdx: a, endIdx: b, durationS: dur, distanceM: dist, heightLoss: loss, ratio: loss >= 20 ? dist / loss : null, avgSpeedKmh: dist / dur * 3.6 })
    }

    // Hangflug (Soaren): längere Abschnitte ohne Kreisen, in denen die Höhe in einem schmalen Band bleibt und hin und her geflogen wird
    const soaring = []
    {
      const inCirc = (k) => circ.some((c) => k >= c.a && k <= c.b)
      let i = takeoff
      while (i < landing) {
        let hi = alt[i], lo = alt[i], j = i
        while (j + 1 <= landing && !inCirc(j + 1)) {
          const nh = Math.max(hi, alt[j + 1]), nl = Math.min(lo, alt[j + 1])
          if (nh - nl > C.SOAR_BAND) break
          hi = nh; lo = nl; j++
        }
        const dur = (t[j] - t[i]) / 1000
        let ok = false
        if (j > i && dur >= C.SOAR_MIN_S) {
          let mnLa = 90, mxLa = -90, mnLo = 180, mxLo = -180
          for (let k = i; k <= j; k++) { mnLa = Math.min(mnLa, fixes[k].lat); mxLa = Math.max(mxLa, fixes[k].lat); mnLo = Math.min(mnLo, fixes[k].lon); mxLo = Math.max(mxLo, fixes[k].lon) }
          const diag = distanceM(mnLa, mnLo, mxLa, mxLo), path = cumDist[j] - cumDist[i]
          ok = path >= 150 && path >= 2 * diag
        }
        if (ok) { soaring.push({ startIdx: i, endIdx: j, durationS: dur, minAlt: lo, maxAlt: hi, distanceM: cumDist[j] - cumDist[i] }); i = j } else i++
      }
    }

    // Kennzahlen
    let maxAlt = -1e9, minAlt = 1e9, maxV = -1e9, minV = 1e9, climb = 0, ref = alt[takeoff], circTime = 0, maxDist = 0
    for (let i = takeoff; i <= landing; i++) {
      maxAlt = Math.max(maxAlt, alt[i]); minAlt = Math.min(minAlt, alt[i])
      maxV = Math.max(maxV, vario[i]); minV = Math.min(minV, vario[i])
      if (alt[i] > ref + C.GAIN_HYST) { climb += alt[i] - ref; ref = alt[i] } else if (alt[i] < ref - C.GAIN_HYST) ref = alt[i]
      maxDist = Math.max(maxDist, distanceM(fixes[takeoff].lat, fixes[takeoff].lon, fixes[i].lat, fixes[i].lon))
    }
    for (const s of circ) circTime += (t[s.b] - t[s.a]) / 1000
    const durationS = (t[landing] - t[takeoff]) / 1000
    const trackLen = cumDist[landing] - cumDist[takeoff]
    const summary = {
      takeoffIdx: takeoff, landingIdx: landing, takeoffTimeMs: t[takeoff], landingTimeMs: t[landing], durationS,
      takeoffAlt: alt[takeoff], landingAlt: alt[landing], maxAlt, minAlt, totalClimb: climb, maxClimb: maxV, maxSink: minV,
      trackLengthM: trackLen, straightDistM: distanceM(fixes[takeoff].lat, fixes[takeoff].lon, fixes[landing].lat, fixes[landing].lon),
      maxDistFromTakeoffM: maxDist, circlingShare: durationS > 0 ? circTime / durationS : 0, soaringS: soaring.reduce((m, x) => m + x.durationS, 0), avgSpeedKmh: durationS > 0 ? trackLen / durationS * 3.6 : 0,
      thermalCount: thermals.length, bestThermalClimb: thermals.reduce((m, x) => Math.max(m, x.avgClimb), 0), detectedTakeoff: detected,
      takeoffLat: fixes[takeoff].lat, takeoffLon: fixes[takeoff].lon, landingLat: fixes[landing].lat, landingLon: fixes[landing].lon,
    }
    return { vario, speed, turnRate, thermals, glides, soaring, summary }
  }

  // ---------- Statistik ----------
  // Ein Eintrag: {summary, site, glider}
  function buildPeriod(key, list) {
    const s = list.map((r) => r.summary)
    const sum = (f) => s.reduce((a, x) => a + f(x), 0)
    const max = (f) => s.reduce((a, x) => Math.max(a, f(x)), 0)
    return {
      key, flights: list.length, hours: sum((x) => x.durationS) / 3600, trackKm: sum((x) => x.trackLengthM) / 1000,
      maxAlt: max((x) => x.maxAlt), maxGain: max((x) => x.maxAlt - x.takeoffAlt), bestClimb: max((x) => x.maxClimb),
      longestMin: max((x) => x.durationS) / 60, totalClimbM: sum((x) => x.totalClimb), thermals: sum((x) => x.thermalCount),
    }
  }
  function groupBy(list, keyFn) {
    const m = new Map()
    for (const r of list) { const k = keyFn(r); if (!m.has(k)) m.set(k, []); m.get(k).push(r) }
    return m
  }
  const Stats = {
    byYear: (list) => [...groupBy(list, (r) => new Date(r.summary.takeoffTimeMs).getFullYear())].sort((a, b) => b[0] - a[0]).map(([k, l]) => buildPeriod(String(k), l)),
    bySite: (list) => [...groupBy(list, (r) => r.site || 'Unbekannt')].map(([k, l]) => buildPeriod(k, l)).sort((a, b) => b.flights - a.flights),
    byGlider: (list) => [...groupBy(list, (r) => r.glider || 'Unbekannt')].map(([k, l]) => buildPeriod(k, l)).sort((a, b) => b.hours - a.hours),
    between: (list, fromMs, toMs) => buildPeriod('Zeitraum', list.filter((r) => r.summary.takeoffTimeMs >= fromMs && r.summary.takeoffTimeMs < toMs)),
    byMonth: (list) => [...groupBy(list, (r) => { const d = new Date(r.summary.takeoffTimeMs); return d.getFullYear() + '-' + p2(d.getMonth() + 1) })].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, l]) => buildPeriod(k, l)),
  }

  // Nächster bereits benannter Startplatz innerhalb maxM Metern (aus früheren Flügen)
  function nearestSite(records, lat, lon, maxM, kind) {
    const land = kind === 'landing'
    let best = null, bd = maxM == null ? 300 : maxM
    for (const r of records) {
      const nm = land ? r.landing : r.site
      if (!nm) continue
      const d = land ? distanceM(lat, lon, r.summary.landingLat, r.summary.landingLon) : distanceM(lat, lon, r.summary.takeoffLat, r.summary.takeoffLon)
      if (d <= bd && (best === null || d < bd)) { bd = d; best = nm }
    }
    return best
  }

  return { distanceM, bearing, angleDiff, parseIgc, writeIgc, parseGpx, writeGpx, parseAny, parseSiteName, mergeFixes, analyze, Stats, nearestSite, C }
})
