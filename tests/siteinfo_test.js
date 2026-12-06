const S = require('../android/app/src/main/assets/www/js/siteinfo.js')
const xml = `<search><results>2</results>
<takeoff><name>Wank</name><lat>47.5115</lat><lng>11.156</lng><takeoff_altitude>1700</takeoff_altitude><takeoff_description><![CDATA[Take off from the <b>south</b> slope.<br>Watch the cables.]]></takeoff_description><going_there>Cable car from Garmisch.</going_there><flight_rules>Club members only.</flight_rules><pge_site_id>123</pge_site_id><takeoff_parking><lat>1</lat><lng>2</lng></takeoff_parking></takeoff>
<takeoff><name>Anderer</name><lat>47.9</lat><lng>11.9</lng><takeoff_description>far away</takeoff_description><pge_site_id>9</pge_site_id></takeoff>
<landing><landing_name>Garmisch</landing_name><landing_lat>47.49</landing_lat><landing_lng>11.11</landing_lng><landing_description>Big meadow, avoid the cows.</landing_description><landing_pge_site_id>123</landing_pge_site_id></landing></search>`
let f = 0; const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) { f++; console.log('FAIL', m, JSON.stringify(a)) } }
const t = S.pick(xml, { t: 'T', la: 47.5116, lo: 11.1561, id: '123', n: 'Wank' })
eq(t.fields.map((x) => x[0]), ['Starthöhe (m)', 'Beschreibung', 'Anreise', 'Regeln'], 'Felder'); eq(t.fields[1][1], 'Take off from the south slope.\nWatch the cables.', 'HTML entfernt'); eq(t.url, 'https://www.paragliding.earth/site/123', 'Link')
const l = S.pick(xml, { t: 'L', la: 47.4901, lo: 11.1101, id: 'osm5', n: 'x' }); eq(l.fields[0][1], 'Big meadow, avoid the cows.', 'Landung nach Nähe')
eq(S.pick(xml, { t: 'T', la: 10, lo: 10, id: '' }), null, 'nichts in der Nähe')
eq(S.looksGerman('Der Startplatz ist nicht für Anfänger und die Zufahrt ist mit dem Auto möglich'), true, 'deutsch'); eq(S.looksGerman('Take off from the south slope and watch the cables'), false, 'englisch')
eq(S.chunks('A'.repeat(30) + '. ' + 'B'.repeat(30) + '. ' + 'C'.repeat(30) + '.', 70).length, 2, 'Stücke')
console.log(f ? f + ' Fehler' : 'siteinfo_test ok'); process.exit(f ? 1 : 0)
