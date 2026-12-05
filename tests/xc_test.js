const X = require('../android/app/src/main/assets/www/js/xc.js'), assert = require('assert')
// Strecke: 40 km nach Osten, dann 20 km Nord, Zickzack dazwischen
const fx = []; let t = 0
const leg = (la0, lo0, la1, lo1, n) => { for (let i = 0; i < n; i++) { fx.push({ t: (t += 5000), lat: la0 + (la1 - la0) * i / n, lon: lo0 + (lo1 - lo0) * i / n, alt: 2000 }) } }
leg(47, 11, 47, 11.53, 100); leg(47, 11.53, 47.18, 11.53, 50)
fx.push({ t: (t += 5000), lat: 47.18, lon: 11.53, alt: 1800 })
const f = X.freeDistance(fx, 0, fx.length - 1)
assert(f.km > 58 && f.km < 62, 'frei ' + f.km)
const s = X.score(fx, 0, fx.length - 1); assert(s[0].points > 55)
// Dreieck ~ gleichseitig
const tri = []; const P = [[47, 11], [47, 11.3], [47.2, 11.15], [47, 11]]
for (let k = 0; k < 3; k++) for (let i = 0; i < 40; i++) tri.push({ t: tri.length * 5000, lat: P[k][0] + (P[k + 1][0] - P[k][0]) * i / 40, lon: P[k][1] + (P[k + 1][1] - P[k][1]) * i / 40, alt: 2000 })
const tr = X.triangle(tri, 0, tri.length - 1); assert(tr.fai && tr.fai.km > 60, 'fai')
// Wind: Kreise mit Drift 5 m/s nach Osten
const cf = []; for (let i = 0; i < 240; i++) { const a = i / 20 * Math.PI * 2 / 1; const e = i * 5 * 5; cf.push({ t: i * 1000 * 1, lat: 47 + 50 * Math.cos(a) / 111000, lon: 11 + (50 * Math.sin(a) + 5 * i) / (111000 * Math.cos(47 * Math.PI / 180)), alt: 1500 + i }) }
const w = X.wind(cf, [{ startIdx: 0, endIdx: 239, turns: 12, durationS: 240 }])
assert(w && Math.abs(w.kmh - 18) < 4 && Math.abs(w.from - 270) < 15, JSON.stringify(w))
console.log('xc OK', f.km.toFixed(1), tr.fai.km.toFixed(1), JSON.stringify(w))
