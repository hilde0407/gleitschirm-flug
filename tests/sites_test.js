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
console.log(ok ? 'OK' : 'FEHLER'); process.exit(ok ? 0 : 1)
