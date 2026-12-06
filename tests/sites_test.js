const S = require(require('path').join(__dirname, '../android/app/src/main/assets/www/js/sites.js'))
const xml = `<?xml version="1.0"?><search><results>3</results>
<takeoff><name><![CDATA[Wank Südhang & Co]]></name><countryCode>DE</countryCode><takeoff_altitude>300</takeoff_altitude><lat>47.5115</lat><lng>11.1560</lng>
<orientations><N>0</N><NE>0</NE><E>1</E><SE>2</SE><S>2</S><SW>2</SW><W>1</W><NW>0</NW></orientations><pge_site_id>123</pge_site_id>
<takeoff_parking><lat>47.0</lat><lng>11.0</lng></takeoff_parking>
<alternate_takeoffs><alternate_takeoff><name>Wank West</name><lat>47.512</lat><lng>11.15</lng></alternate_takeoff></alternate_takeoffs></takeoff>
<landing><site>Wank</site><landing_name>Garmisch Landeplatz</landing_name><landing_lat>47.49</landing_lat><landing_lng>11.11</landing_lng><landing_pge_site_id>123</landing_pge_site_id>
<alternate_landings><alternate_landing><name>Notlandung</name><lat>47.495</lat><lng>11.12</lng></alternate_landing></alternate_landings></landing></search>`
const r = S.parse(xml, 'DE'); console.log(JSON.stringify(r, null, 1))
const ok = r.length === 4 && r[0].n === 'Wank Südhang & Co' && r[0].h === 'SO, S, SW' && r.some((s) => s.t === 'L' && s.n === 'Garmisch Landeplatz') && r.some((s) => s.n === 'Notlandung' && s.t === 'L') && r.some((s) => s.n === 'Wank West')
// Velivole-/GeoJSON-Format: unterschiedliche Schreibweisen der Ausrichtung, Ländergrenzen
{
  const g = JSON.stringify({ type: 'FeatureCollection', features: [
    { type: 'Feature', geometry: { type: 'Point', coordinates: [11.15, 47.51] }, properties: { name: 'Wank', orientation: 'S, SW, SE' } },
    { type: 'Feature', geometry: { type: 'Point', coordinates: [11.0, 47.4] }, properties: { name: 'Arr', orientations: ['N', 'NE'] } },
    { type: 'Feature', geometry: { type: 'Point', coordinates: [6.0, 45.0] }, properties: { name: 'Frankreich' } },
    { type: 'Feature', geometry: { type: 'Point', coordinates: [13.0, 47.5] }, properties: { name: 'Salzburg', country: 'AT', E: 2, SE: 1 } } ] })
  const r = S.parseGeo(g, 'DE', { box: [47.2, 55.1, 5.8, 15.1], strict: true })
  const ok2 = r.length === 2 && r[0].h === 'S, SW, SO' && r[1].h === 'N, NO'
  console.log(ok2 ? 'Geo OK' : 'Geo FEHLER ' + JSON.stringify(r)); if (!ok2) process.exit(1)
}

console.log(ok ? 'OK' : 'FEHLER'); process.exit(ok ? 0 : 1)
