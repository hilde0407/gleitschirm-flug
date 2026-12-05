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

// Gruppierung (Reisen, Gebiete, Tage, gelöschte Flüge)
const G = require('../android/app/src/main/assets/www/js/groups.js')
const mk = (id, y, m, d, lat, lon, site) => ({ id, site, summary: { takeoffTimeMs: new Date(y, m - 1, d, 11).getTime(), takeoffLat: lat, takeoffLon: lon, durationS: 3600, trackLengthM: 20000, maxAlt: 2000, thermalCount: 3 } })
const L = []
for (let i = 0; i < 8; i++) L.push(mk('h' + i, 2026, 4 + (i % 3), 1 + i, 47.5 + i * 0.001, 11.0, 'Heimat'))
L.push(mk('b1', 2026, 6, 10, 45.8, 11.7, 'Grappa'), mk('b2', 2026, 6, 10, 45.8, 11.7, 'Grappa'), mk('b3', 2026, 6, 11, 45.9, 11.8, 'Asolo'), mk('b4', 2026, 6, 13, 45.8, 11.7, 'Grappa'))
ok(G.home(L, null).length === 1, 'Heimat erkannt')
const tr = G.trips(L, {})
ok(tr.length === 1 && tr[0].items.length === 4 && tr[0].days === 3, 'Reise erkannt: ' + tr.length + ' / ' + (tr[0] && tr[0].items.length))
ok(G.group(L, 'day', {}).length === 11, 'Tage: ' + G.group(L, 'day', {}).length)
const gs = G.group(L, 'site', {}); ok(gs[0].title === 'Heimat' && gs[0].items.length === 8, 'Gruppe Ort')
ok(G.group(L, 'trip', {}).some((g) => g.title === 'Ohne Reise' && g.items.length === 8), 'Gruppe Reise + ohne Reise')
ok(G.areaOf(L[8], { Grappa: 'Bassano' }, {}) === 'Bassano' && G.areaOf(L[8], {}, { [G.cell(L[8])]: 'Venetien' }) === 'Venetien', 'Gebiet')
const man = G.trips(L, { trips: [{ id: 'm1', name: 'Urlaub Bassano', from: new Date(2026, 5, 9).getTime(), to: new Date(2026, 5, 14).getTime() }] })
ok(man.length === 1 && man[0].name === 'Urlaub Bassano' && man[0].items.length === 4, 'eigener Zeitraum ersetzt erkannte Reise')
ok(G.tripTitle(tr[0], 'Venetien') === 'Venetien Frühjahr 2026', 'Reisename: ' + G.tripTitle(tr[0], 'Venetien'))
ok(G.isDeleted([G.stone({ mtId: '5', summary: { takeoffTimeMs: 1000 } })], '5', null) && G.isDeleted([{ mt: '', t: 1000 }], null, 1500) && !G.isDeleted([{ mt: '', t: 1000 }], null, 99999), 'gelöscht merken')

// Dünn aufgezeichneter Track (Lücken von 4 bis 60 s, danach lange Standzeit am Landeplatz), wie bei manchen Karten-Apps
{
  const th = []; let k = 0, step = 4
  while (k < fixes.length) { th.push(fixes[k]); step = 4 + ((k * 7) % 57); k += step }
  const last = fixes[fixes.length - 1]; th.push({ ...last, t: last.t + 1200000 }, { ...last, t: last.t + 1230000 })
  const rt = C.analyze(th)
  ok(rt.summary.detectedTakeoff, 'dünner Track: Start erkannt')
  ok(rt.summary.durationS < 600 && rt.summary.durationS > 300, 'dünner Track: Dauer ohne Standzeit: ' + Math.round(rt.summary.durationS))
}
{
  const x = C.parseSiteName('Buchenberg (NW)')
  ok(x && x.site === 'Buchenberg' && x.heading === 'NW', 'Startplatz und Richtung aus Tracknamen')
  ok(C.parseSiteName('Morgenrunde (Test)') === null && C.parseSiteName('') === null, 'Name ohne Himmelsrichtung wird nicht übernommen')
  ok(C.parseGpx('<gpx><trk><name>Wallberg (S)</name><trkseg></trkseg></trk></gpx>').trackName === 'Wallberg (S)', 'GPX-Trackname gelesen')
}
{
  const recs = [{ site: 'A', landing: 'Wiese', summary: { takeoffLat: 47, takeoffLon: 10, landingLat: 47.01, landingLon: 10.01 } }]
  ok(C.nearestSite(recs, 47.0101, 10.0101, 300, 'landing') === 'Wiese', 'Landeplatz in der Nähe gefunden')
  ok(C.nearestSite(recs, 47.02, 10.02, 300, 'landing') === null, 'Landeplatz zu weit entfernt')
}
console.log(fail ? fail + ' FEHLER' : 'alle Tests bestanden')
process.exit(fail ? 1 : 0)
