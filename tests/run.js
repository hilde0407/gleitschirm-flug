const C = require('../android/app/src/main/assets/www/js/core.js')
let fail = 0
const ok = (c, m) => { if (!c) { fail++; console.log('FAIL', m) } else console.log('ok  ', m) }

// Simulierter Flug: 1 Hz, Start, Gleiten, 2 Thermiken (rechts), Gleiten, Landung
function sim() {
  const f = []; let t = Date.UTC(2026, 6, 4, 9, 0, 0), lat = 47.0, lon = 11.0, alt = 1800, hdg = 90
  const step = (v, sink, turn) => {
    hdg = (hdg + turn + 360) % 360
    const d = v, r = Math.PI / 180
    lat += d * Math.cos(hdg * r) / 111320; lon += d * Math.sin(hdg * r) / (111320 * Math.cos(lat * r))
    alt += sink; t += 1000; f.push({ t, lat, lon, alt, gpsAlt: alt })
  }
  for (let i = 0; i < 30; i++) f.push({ t: t += 1000, lat, lon, alt, gpsAlt: alt }) // Stand
  for (let i = 0; i < 60; i++) step(10, -1.0, 0)
  for (let i = 0; i < 120; i++) step(9, 2.0, 9)   // Thermik 1: 9°/s rechts
  for (let i = 0; i < 90; i++) step(10, -1.0, 0)
  for (let i = 0; i < 100; i++) step(9, 1.5, 9)   // Thermik 2
  for (let i = 0; i < 80; i++) step(10, -1.1, 0)
  for (let i = 0; i < 40; i++) f.push({ t: t += 1000, lat, lon, alt, gpsAlt: alt })
  return f
}
const fixes = sim()
const r = C.analyze(fixes), s = r.summary
ok(s.detectedTakeoff, 'Start erkannt')
ok(r.thermals.length === 2, 'zwei Thermiken: ' + r.thermals.length)
ok(r.thermals.every((x) => x.direction === 'RIGHT'), 'Richtung rechts')
ok(Math.abs(r.thermals[0].avgClimb - 2.0) < 0.3, 'Steigen ~2 m/s: ' + r.thermals[0].avgClimb.toFixed(2))
ok(r.glides.length >= 3, 'Gleitflüge: ' + r.glides.length)
ok(r.glides[0].ratio > 8 && r.glides[0].ratio < 12, 'Gleitzahl ~10: ' + r.glides[0].ratio)
ok(s.durationS > 400 && s.durationS < 500, 'Dauer: ' + s.durationS)
ok(s.maxAlt > s.takeoffAlt, 'Max Höhe')

// IGC Rundlauf
const igc = C.writeIgc(fixes, 'Test', 'Gleiter')
const back = C.parseIgc(igc).fixes
ok(back.length === fixes.length, 'IGC Anzahl')
ok(Math.abs(back[100].lat - fixes[100].lat) < 2e-5 && Math.abs(back[100].lon - fixes[100].lon) < 2e-5, 'IGC Position')
ok(back[100].t === fixes[100].t, 'IGC Zeit')
ok(Math.abs(back[100].alt - fixes[100].alt) <= 0.5, 'IGC Höhe')

// GPX Rundlauf
const gp = C.parseAny(C.writeGpx(fixes, 'Flug')).fixes
ok(gp.length === fixes.length && gp[5].t === fixes[5].t, 'GPX Rundlauf')

// Mitternacht und Südhalbkugel
const ig2 = 'HFDTE311226\r\nB235958' + '3300000S' + '07000000W' + 'A0100001000\r\nB000002' + '3300100S' + '07000100W' + 'A0100501005\r\n'
const m = C.parseIgc(ig2).fixes
ok(m.length === 2 && m[1].t - m[0].t === 4000, 'Mitternacht')
ok(m[0].lat < 0 && m[0].lon < 0, 'S/W Vorzeichen')

// 2-s-Abtastung
const f2 = fixes.filter((_, i) => i % 2 === 0), r2 = C.analyze(f2)
ok(r2.thermals.length === 2, '2 s Abtastung: Thermiken ' + r2.thermals.length)

// Statistik
const list = [{ summary: s, site: 'A', glider: 'G' }, { summary: s, site: 'B', glider: 'G' }]
ok(C.Stats.byYear(list)[0].flights === 2 && C.Stats.bySite(list).length === 2, 'Statistik')
ok(C.nearestSite(list, s.takeoffLat, s.takeoffLon) === 'A', 'nächster Platz')
console.log(fail ? fail + ' FEHLER' : 'alle Tests bestanden')
process.exit(fail ? 1 : 0)
