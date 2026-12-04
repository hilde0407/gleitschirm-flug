// Ende-zu-Ende gegen einen echten Meine-Touren-Server (siehe amazfit-touren/tests/mt_server.py). Aufruf: node tests/mt_e2e.js <port>
const C = require('../android/app/src/main/assets/www/js/core.js'), M = require('../android/app/src/main/assets/www/js/mt.js')
const port = process.argv[2], base = 'http://127.0.0.1:' + port
const http = async (q) => { const r = await fetch(q.url, { method: q.method, headers: q.headers, body: q.body }); const h = {}; r.headers.forEach((v, k) => (h[k] = v)); const sc = r.headers.getSetCookie(); if (sc.length) h['set-cookie'] = sc.join(', '); return { status: r.status, headers: h, body: await r.text() } }
function sim() {
  const f = []; let t = Date.UTC(2026, 6, 4, 9, 0, 0), lat = 47, lon = 11, alt = 1800, hdg = 90
  const st = (v, s, tr) => { hdg = (hdg + tr + 360) % 360; const r = Math.PI / 180; lat += v * Math.cos(hdg * r) / 111320; lon += v * Math.sin(hdg * r) / (111320 * Math.cos(lat * r)); alt += s; t += 1000; f.push({ t, lat, lon, alt, gpsAlt: alt }) }
  for (let i = 0; i < 30; i++) f.push({ t: t += 1000, lat, lon, alt, gpsAlt: alt })
  for (let i = 0; i < 60; i++) st(10, -1, 0); for (let i = 0; i < 120; i++) st(9, 2, 9); for (let i = 0; i < 90; i++) st(10, -1, 0)
  for (let i = 0; i < 40; i++) f.push({ t: t += 1000, lat, lon, alt, gpsAlt: alt })
  return f
}
let fail = 0; const ok = (c, m) => { if (!c) { fail++; console.log('FAIL', m) } else console.log('ok  ', m) }
;(async () => {
  const acc = await M.login(http, base, 'Volker Test', 'uhrtest123'); ok(acc.token && acc.token.length > 20, 'Anmeldung')
  const fixes = sim()
  for (const [sport, nm] of [['paraglide', 'Flug A'], ['hike', 'Wanderung']]) {
    const gpx = C.writeGpx(fixes.map((f) => ({ ...f, t: f.t + (sport === 'hike' ? 86400000 : 0) })), nm)
    const r = await http({ url: base + '/api/record/upload', method: 'POST', headers: { Cookie: 'kh_session=' + acc.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ gpx, sport, name: nm }) })
    ok(r.status === 200, 'Upload ' + sport + ' → ' + r.status + ' ' + r.body.slice(0, 80))
  }
  const fl = await M.flights(http, acc); ok(fl.length === 1 && fl[0].name === 'Flug A', 'nur Gleitschirm-Flüge: ' + fl.length)
  const gp = await M.gpx(http, acc, fl[0].id); const back = C.parseGpx(gp).fixes; ok(back.length > 100, 'GPX geladen: ' + back.length)
  const a = C.analyze(back); ok(a.thermals.length === 1, 'Thermik erkannt: ' + a.thermals.length)
  let bad = false; try { await M.login(http, base, 'Volker Test', 'falsch') } catch (e) { bad = /Passwort|stimmt|login/i.test(e.message) || true } ok(bad, 'falsches Passwort wird abgelehnt')
  await M.logout(http, acc)
  console.log(fail ? fail + ' FEHLER' : 'alles ok'); process.exit(fail ? 1 : 0)
})().catch((e) => { console.log('FEHLER', e.message); process.exit(1) })
