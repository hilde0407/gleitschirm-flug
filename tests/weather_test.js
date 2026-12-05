const W = require(require('path').join(__dirname, '../android/app/src/main/assets/www/js/weather.js'))
const n = 6, mk = (f) => Array.from({ length: n }, (_, i) => f(i))
const t = mk((i) => '2026-12-05T' + String(9 + i).padStart(2, '0') + ':00')
const data = { elevation: 1000, hourly: { time: t, temperature_2m: mk(() => 8), cloud_cover: mk(() => 30), precipitation: mk((i) => (i === 5 ? 1 : 0)),
  wind_speed_10m: mk((i) => [3, 10, 14, 16, 30, 12][i]), wind_direction_10m: mk(() => 230), wind_gusts_10m: mk((i) => [5, 16, 20, 24, 40, 20][i]),
  boundary_layer_height: mk((i) => [300, 900, 1500, 1800, 1800, 1200][i]), cape: mk((i) => [0, 100, 300, 900, 1600, 200][i]),
  wind_speed_925hPa: mk(() => 15), wind_speed_850hPa: mk(() => 20), wind_speed_800hPa: mk(() => 25), wind_speed_700hPa: mk(() => 30) } }
const r = W.assess({ h: 'SW, W', t: 'T' }, data, null)
const ok = r.rows.length === 6 && r.rows[2].all === 'ok' && r.rows[4].all === 'bad' && r.rows[3].flight === 'warn' && r.rows[5].start === 'bad' && r.best && r.best.from <= 11 && r.level === 850
console.log(JSON.stringify(r.best), r.rows.map((x) => x.all).join(','), ok ? 'OK' : 'FEHLER'); process.exit(ok ? 0 : 1)
