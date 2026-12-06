const W = require('../android/app/src/main/assets/www/js/wind.js')
let f = 0; const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) { f++; console.log('FAIL', m, JSON.stringify(a), JSON.stringify(b)) } }
const near = (a, b, m, e) => { if (Math.abs(a - b) > (e || 1e-6)) { f++; console.log('FAIL', m, a, b) } }
// Wind aus Westen (270°) weht nach Osten: u>0, v≈0; aus Norden (0°) weht nach Süden: v<0
let c = W.uv(10, 270); near(c[0], 10, 'u West'); near(c[1], 0, 'v West')
c = W.uv(10, 0); near(c[0], 0, 'u Nord'); near(c[1], -10, 'v Nord')
near(W.dirOf(...W.uv(7, 135)), 135, 'Richtung zurück'); near(W.dirOf(...W.uv(7, 315)), 315, 'Richtung zurück 2')
eq(W.bucket(2), 0, 'Stufe 0'); eq(W.bucket(12), 2, 'Stufe 2'); eq(W.bucket(55), 6, 'Stufe 6')
const g = W.gridFor([46, 48, 10, 12], 5); eq(g.la.length, 25, 'Rasterpunkte'); near(g.la0, 45.7, 'Rand Süd'); near(g.lo1, 12.3, 'Rand Ost')
const url = W.urlFor(g, '850'); eq(url.includes('wind_speed_850hPa') && url.includes('forecast_days=2'), true, 'URL Höhenwind')
// Antwort: überall Wind aus Süd 20 km/h, Ostteil 40
const K = 25, times = ['2026-12-06T09:00', '2026-12-06T10:00', '2026-12-06T11:00']
const resp = []; for (let k = 0; k < K; k++) { const east = k % 5 >= 3; resp.push({ hourly: { time: times, wind_speed_10m: [east ? 40 : 20, 20, 20], wind_direction_10m: [180, 180, 180] } }) }
const d = W.parse(resp, g, '10m')
let w = W.at(d, 0, 47, 10.2); near(w[0], 0, 'u Süd', 1e-4); near(w[1], 20, 'v Süd = nach Norden', 1e-3)
w = W.at(d, 0, 47, 12.3); near(w[1], 40, 'Ostrand 40', 1e-3)
w = W.at(d, 0, 90, -50); near(w[1], 20, 'außerhalb: Randwert', 1e-3)
eq(W.startIdx(times, new Date(2026, 11, 6, 10, 20)), 1, 'Startstunde'); eq(W.startIdx(times, new Date(2026, 11, 7, 3, 0)), 2, 'Startstunde nach Ende')
eq(W.label('2026-12-06T10:00'), 'So 10:00', 'Beschriftung')
// einzelnes Objekt statt Array
eq(W.parse({ hourly: resp[0].hourly }, W.gridFor([46, 47, 10, 11], 1 + 0 || 2), '10m').times.length, 3, 'Einzelobjekt')
console.log(f ? f + ' Fehler' : 'wind_test ok'); process.exit(f ? 1 : 0)
