// Spur-Ausdünnung der 3D-Ansicht: viele App-Punkte -> wenige gezeichnete Punkte, Dauer und Genauigkeit
global.window = global
global.performance = { now: () => Date.now() }
const cv = { getBoundingClientRect: () => ({ width: 300, height: 300 }), addEventListener() {}, getContext: () => null, setPointerCapture() {} }
require('../android/app/src/main/assets/www/js/terrain3d.js')
const N = 14400 // 4 Stunden im Sekundentakt
const fixes = [], vario = []
for (let i = 0; i < N; i++) { const a = i / 300; fixes.push({ t: i * 1000, lat: 47 + 0.02 * Math.sin(a / 8) + 0.0003 * Math.sin(a * 3), lon: 11 + 0.03 * Math.cos(a / 8), alt: 1500 + 400 * Math.sin(a / 5) }); vario.push(Math.sin(a)) }
const sum = { takeoffIdx: 0, landingIdx: N - 1 }
const t0 = Date.now(); const T = new window.Terrain3D(cv, cv, fixes, vario, sum, { onFail() {} }); const ms = Date.now() - t0
console.log('Punkte', N, '->', T.trackPoints, 'in', ms, 'ms')
const fx2 = fixes.slice(0, 600), v2 = vario.slice(0, 600); const T2 = new window.Terrain3D(cv, cv, fx2, v2, { takeoffIdx: 0, landingIdx: 599 }, { onFail() {} })
console.log('600 Punkte ->', T2.trackPoints)
const ok = T.trackPoints <= 1400 && T.trackPoints > 50 && ms < 3000 && T2.trackPoints <= 600
console.log(ok ? 'terrain_test ok' : 'terrain_test FEHLER'); process.exit(ok ? 0 : 1)
