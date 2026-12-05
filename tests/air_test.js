// Tests für js/airspace.js (Umrechnung, Geometrie, Prüfung, Flugscan)
const A = require('../android/app/src/main/assets/www/js/airspace.js')
let fail = 0
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) { fail++; console.log('FAIL', m, JSON.stringify(a), '!=', JSON.stringify(b)) } }
const sq = { type: 'Polygon', coordinates: [[[11, 47], [11.1, 47], [11.1, 47.1], [11, 47.1], [11, 47]]] }
const mk = (o) => A.norm(Object.assign({ name: 'Test', type: 7, icaoClass: 2, lowerLimit: { value: 1000, unit: 1, referenceDatum: 1 }, upperLimit: { value: 100, unit: 6, referenceDatum: 2 }, geometry: sq }, o))
let l = mk({})
eq(l.length, 1, 'norm n'); eq(l[0].lo, [305, 0], 'ft'); eq(l[0].hi, [3048, 0], 'FL100'); eq(l[0].tn, 'TMA', 'typ')
eq(mk({ type: 7, icaoClass: 4 }).length, 0, 'TMA Klasse E frei')
eq(mk({ type: 4, icaoClass: 4 }).length, 1, 'CTR immer')
eq(mk({ type: 10 }).length, 0, 'FIR raus')
eq(mk({ lowerLimit: { value: 0, unit: 1, referenceDatum: 0 } })[0].lo, [0, 1], 'GND')
eq(mk({ geometry: { type: 'MultiPolygon', coordinates: [sq.coordinates, sq.coordinates] } }).length, 2, 'Multi')
const s = mk({ lowerLimit: { value: 1000, unit: 0, referenceDatum: 1 }, upperLimit: { value: 3000, unit: 0, referenceDatum: 1 }, type: 1 })
const c = (la, lo, alt, g) => A.check(s, la, lo, alt, g == null ? 500 : g).lvl
eq(c(47.05, 11.05, 2000), 2, 'drin'); eq(c(47.05, 11.05, 950), 1, 'knapp unter'); eq(c(47.05, 11.05, 500), 0, 'weit unter')
eq(c(47.05, 10.996, 2000), 1, 'Rand'); eq(c(47.05, 10.98, 2000), 0, 'fern'); eq(c(47.05, 11.05, 3100), 0, 'darüber')
const g = mk({ lowerLimit: { value: 300, unit: 0, referenceDatum: 0 }, upperLimit: { value: 3000, unit: 0, referenceDatum: 1 } })
eq(A.check(g, 47.05, 11.05, 1000, 600).lvl, 2, 'AGL: 600+300=900 <1000'); eq(A.check(g, 47.05, 11.05, 700, 600).lvl, 0, 'AGL unter')
const fx = []; for (let i = 0; i < 100; i++) fx.push({ t: i * 1000, lat: 47.05, lon: 11.05, alt: 500 + i * 30 })
const sc = A.scan(s, fx, 500, 0, 99); eq(sc.length, 1, 'scan n'); eq(sc[0].n > 50, true, 'scan Dauer')
const big = { type: 'Polygon', coordinates: [Array.from({ length: 400 }, (_, i) => [11 + 0.1 * Math.cos(i / 400 * 6.283), 47 + 0.1 * Math.sin(i / 400 * 6.283)])] }; big.coordinates[0].push(big.coordinates[0][0])
eq(mk({ geometry: big })[0].r.length < 200, true, 'vereinfacht')
console.log(fail ? fail + ' Fehler' : 'air_test ok'); process.exit(fail ? 1 : 0)
