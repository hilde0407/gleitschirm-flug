(function () {
  'use strict'
  const $ = (s, r) => (r || document).querySelector(s)
  const el = (h) => { const d = document.createElement('div'); d.innerHTML = h.trim(); return d.firstChild }
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
  const fmtDur = (s) => { s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return h ? h + ' h ' + String(m).padStart(2, '0') + ' min' : m + ' min' }
  const fmtDate = (ms) => new Date(ms).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' })
  const fmtTime = (ms) => new Date(ms).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })
  const km = (m) => (m / 1000).toFixed(1).replace('.', ',') + ' km'
  const num = (v, d) => (+v).toFixed(d == null ? 0 : d).replace('.', ',')
  function toast(m) { const t = $('#toast'); t.textContent = m; t.hidden = false; clearTimeout(toast.h); toast.h = setTimeout(() => (t.hidden = true), 3000) }

  // ---------- Speicher (IndexedDB) ----------
  let db
  const mem = []   // alle Flüge im Speicher
  function open() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('flugbuch', 1)
      r.onupgradeneeded = () => r.result.createObjectStore('flights', { keyPath: 'id' })
      r.onsuccess = () => { db = r.result; res() }
      r.onerror = () => rej(r.error)
    })
  }
  const tx = (mode) => db.transaction('flights', mode).objectStore('flights')
  const reqP = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error) })
  const loadAll = async () => { mem.length = 0; mem.push(...(await reqP(tx('readonly').getAll()))); mem.sort((a, b) => b.summary.takeoffTimeMs - a.summary.takeoffTimeMs) }
  const save = (rec) => reqP(tx('readwrite').put(rec))
  const del = (id) => reqP(tx('readwrite').delete(id))

  // ---------- Import ----------
  function b64ToBytes(b) { const s = atob(b), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u }
  const textOf = (u8) => new TextDecoder('utf-8').decode(u8)

  async function unzip(u8) { // minimaler ZIP-Leser (Deflate über DecompressionStream)
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), out = []
    let eocd = -1
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 70000); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break }
    if (eocd < 0) throw new Error('Kein ZIP')
    let p = dv.getUint32(eocd + 16, true); const cnt = dv.getUint16(eocd + 10, true)
    for (let k = 0; k < cnt; k++) {
      if (dv.getUint32(p, true) !== 0x02014b50) break
      const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true)
      const nl = dv.getUint16(p + 28, true), el2 = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), lh = dv.getUint32(p + 42, true)
      const name = textOf(u8.subarray(p + 46, p + 46 + nl)); p += 46 + nl + el2 + cl
      if (name.endsWith('/')) continue
      const lnl = dv.getUint16(lh + 26, true), lel = dv.getUint16(lh + 28, true), start = lh + 30 + lnl + lel
      const data = u8.subarray(start, start + csize)
      let raw
      if (method === 0) raw = data
      else if (method === 8) raw = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer())
      else continue
      out.push({ name: name.split('/').pop(), bytes: raw })
    }
    return out
  }

  async function expand(files) { // [{name, bytes}] → ohne ZIPs
    const out = []
    for (const f of files) {
      if (/\.zip$/i.test(f.name)) { try { out.push(...(await expand(await unzip(f.bytes)))) } catch (e) { toast('ZIP nicht lesbar: ' + f.name) } }
      else if (/\.(igc|gpx)$/i.test(f.name)) out.push(f)
    }
    return out
  }

  /** Fixes auswerten und speichern. extra: z. B. {mtId, site}. Gibt 'added' | 'dup' | 'bad' zurück. */
  async function addFlight(name, fixes, extra) {
    if (fixes.length < 20) return 'bad'
    const a = FBCore.analyze(fixes), sum = a.summary
    if (mem.some((r) => Math.abs(r.summary.takeoffTimeMs - sum.takeoffTimeMs) < 30000)) return 'dup'
    const rec = Object.assign({
      id: 'f' + sum.takeoffTimeMs, name,
      fixes: fixes.map((f) => [f.t, +f.lat.toFixed(6), +f.lon.toFixed(6), Math.round(f.alt * 10) / 10]),
      summary: sum, thermals: a.thermals, glides: a.glides,
      site: FBCore.nearestSite(mem, sum.takeoffLat, sum.takeoffLon, 300) || '', glider: lastGlider(), note: '',
    }, extra || {})
    await save(rec); mem.push(rec)
    return 'added'
  }

  async function importFiles(files) {
    files = await expand(files)
    if (!files.length) { toast('Keine IGC- oder GPX-Dateien gefunden'); return }
    const groups = new Map() // Teildateien der Uhr (_p01, _p02 …) zusammenführen
    for (const f of files) { const k = f.name.replace(/_p\d+(?=\.[^.]+$)/i, ''); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(f) }
    let added = 0, dup = 0, bad = 0
    for (const [name, list] of groups) {
      try {
        const parsed = list.sort((a, b) => (a.name < b.name ? -1 : 1)).map((f) => FBCore.parseAny(textOf(f.bytes)))
        const r = await addFlight(name.replace(/\.[^.]+$/, ''), FBCore.mergeFixes(parsed), {})
        if (r === 'added') added++; else if (r === 'dup') dup++; else bad++
      } catch (e) { bad++ }
    }
    mem.sort((a, b) => b.summary.takeoffTimeMs - a.summary.takeoffTimeMs)
    toast(added + ' importiert' + (dup ? ', ' + dup + ' schon vorhanden' : '') + (bad ? ', ' + bad + ' nicht lesbar' : ''))
    render()
  }
  const lastGlider = () => (mem.find((r) => r.glider) || {}).glider || ''
  window.nativeFile = (name, b64) => { importFiles([{ name, bytes: b64ToBytes(b64) }]) }

  const toFixes = (r) => r.fixes.map((a) => ({ t: a[0], lat: a[1], lon: a[2], alt: a[3], gpsAlt: a[3] }))


  // ---------- Meine Touren ----------
  const pend = new Map(); let hid = 0
  window.nativeHttp = (id, res) => { const f = pend.get(id); if (f) { pend.delete(id); f(JSON.parse(res)) } }
  const http = (q) => new Promise((resolve, reject) => {
    if (window.Android && Android.http) {
      const id = 'h' + (++hid)
      pend.set(id, (r) => (r.error ? reject(new Error(r.error)) : resolve(r)))
      Android.http(id, JSON.stringify(q))
    } else {
      fetch(q.url, { method: q.method, headers: q.headers, body: q.body, credentials: 'omit' }).then(async (r) => { const h = {}; r.headers.forEach((v, k) => (h[k] = v)); resolve({ status: r.status, headers: h, body: await r.text() }) }, reject)
    }
  })
  const getAcc = () => { try { return JSON.parse(localStorage.getItem('fb_mt') || 'null') } catch (e) { return null } }
  const setAcc = (a) => { try { a ? localStorage.setItem('fb_mt', JSON.stringify(a)) : localStorage.removeItem('fb_mt') } catch (e) { /* egal */ } }
  let syncing = false

  /** Neue Gleitschirm-Flüge von Meine Touren holen. silent: nur melden, wenn etwas kam oder ein Fehler. */
  async function syncMT(silent) {
    const acc = getAcc(); if (!acc || syncing) return
    syncing = true
    try {
      const list = (await FBMT.flights(http, acc)).sort((a, b) => a.start_ts - b.start_ts)
      const known = new Set(mem.map((r) => r.mtId).filter(Boolean))
      let added = 0, dup = 0
      for (const t of list) {
        const id = String(t.id)
        if (known.has(id)) continue
        const text = await FBMT.gpx(http, acc, id)
        if (text == null) continue
        const r = await addFlight(String(t.name || 'Flug').slice(0, 80), FBCore.parseGpx(text).fixes, { mtId: id })
        if (r === 'added') added++; else if (r === 'dup') { dup++; const m = mem.find((x) => Math.abs(x.summary.takeoffTimeMs - t.start_ts * 1000) < 30000); if (m && !m.mtId) { m.mtId = id; await save(m) } }
      }
      mem.sort((a, b) => b.summary.takeoffTimeMs - a.summary.takeoffTimeMs)
      if (added || !silent) toast(added ? added + ' neue' + (added === 1 ? 'r Flug' : ' Flüge') + ' von Meine Touren' : 'Keine neuen Flüge')
      if (added && !cur) render()
    } catch (e) {
      if (e.relogin) { setAcc({ base: acc.base, name: acc.name }) }
      toast(e.message)
    } finally { syncing = false }
  }

  let sheetOpen = false
  function closeSheet() { sheetOpen = false; $('#detail').hidden = true; render() }
  function openMT(msg) {
    const acc = getAcc(), d = $('#detail'); sheetOpen = true; d.hidden = false
    const on = acc && acc.token !== undefined && (acc.token || acc.open)
    d.innerHTML = '<header id="top"><h1>Meine Touren</h1><button class="btn ghost sm" id="sclose">Schließen</button></header><div id="dbody"></div>'
    $('#sclose').onclick = closeSheet
    const b = $('#dbody')
    if (on) {
      b.innerHTML = '<div class="card"><b>Verbunden</b><div class="dim">' + esc(acc.base) + (acc.name ? ' · ' + esc(acc.name) : '') + '</div><p class="dim">Flüge, die deine Uhr mit der Sportart „Gleitschirm“ hochlädt, werden beim Start der App und mit „Jetzt abgleichen“ geholt.</p>' +
        '<div class="row"><button class="btn" id="msync">Jetzt abgleichen</button><button class="btn ghost" id="mout">Trennen</button></div></div>'
      $('#msync').onclick = async () => { await syncMT(false) }
      $('#mout').onclick = async () => { await FBMT.logout(http, acc); setAcc(null); openMT() }
    } else {
      b.innerHTML = '<div class="card">' + (msg ? '<div style="color:var(--down);margin-bottom:8px">' + esc(msg) + '</div>' : '') +
        '<label>Adresse von Meine Touren</label><input id="mbase" placeholder="https://meine-touren.example.ts.net" value="' + esc(acc ? acc.base : '') + '" autocapitalize="off">' +
        '<label>Name</label><input id="mname" value="' + esc(acc ? acc.name : '') + '" autocapitalize="off">' +
        '<label>Passwort</label><input id="mpw" type="password"><div id="m2" hidden><label>Code aus der Authenticator-App</label><input id="mcode" inputmode="numeric"></div>' +
        '<button class="btn" id="mgo">Anmelden</button><p class="dim">Das Passwort wird nicht gespeichert, nur der Sitzungsschlüssel.</p></div>'
      let tk = null
      $('#mgo').onclick = async () => {
        try {
          let r
          if (tk) r = await FBMT.login2fa(http, tk.base, tk.ticket, $('#mcode').value)
          else r = await FBMT.login(http, $('#mbase').value, $('#mname').value, $('#mpw').value)
          if (r.need2fa) { tk = r; $('#m2').hidden = false; toast('Bitte den Code eingeben'); return }
          setAcc(r); openMT(); syncMT(false)
        } catch (e) { toast(e.message) }
      }
    }
  }

  // ---------- Ansichten ----------
  let tab = 'flights', statGroup = 'year', statYear = 'all', placeSel = null, placeMap = null
  const recs = () => mem.map((r) => ({ summary: r.summary, site: r.site, glider: r.glider, id: r.id }))

  function render() {
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab))
    $('#title').textContent = { flights: 'Flüge', stats: 'Statistik', places: 'Orte' }[tab]
    const tb = $('#topbtns'); tb.innerHTML = ''
    const imp = el('<button class="btn sm">+ Import</button>'); imp.onclick = pick
    const cl = el('<button class="btn ghost sm">☁</button>'); cl.onclick = () => openMT(); tb.append(cl, imp)
    const v = $('#view'); v.innerHTML = ''
    if (placeMap) placeMap = null
    ;({ flights: viewFlights, stats: viewStats, places: viewPlaces })[tab](v)
  }
  function pick() {
    const i = document.createElement('input'); i.type = 'file'; i.multiple = true
    i.onchange = async () => { const fs = []; for (const f of i.files) fs.push({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) }); if (fs.length) importFiles(fs) }
    i.click()
  }

  function viewFlights(v) {
    if (!mem.length) { v.innerHTML = '<div class="empty"><div class="big">Noch keine Flüge</div><p>Mit „+ Import“ IGC- oder GPX-Dateien (auch ZIP) laden – oder eine Datei aus dem Dateimanager mit Flugbuch öffnen.</p></div>'; return }
    for (const r of mem) {
      const s = r.summary
      const c = el('<div class="card fl"><div class="row sp"><span class="t">' + esc(r.site || 'Ohne Ort') + '</span><span class="dim">' + fmtDate(s.takeoffTimeMs) + ' ' + fmtTime(s.takeoffTimeMs) + '</span></div>' +
        '<div class="row sp dim"><span>' + fmtDur(s.durationS) + ' · ' + km(s.trackLengthM) + ' · max ' + Math.round(s.maxAlt) + ' m</span><span>' + s.thermalCount + ' Thermik' + (s.thermalCount === 1 ? '' : 'en') + '</span></div>' +
        (r.glider ? '<div class="dim">' + esc(r.glider) + '</div>' : '') + '</div>')
      c.onclick = () => openDetail(r.id); v.appendChild(c)
    }
  }

  const kv = (b, s) => '<div class="kv"><b>' + b + '</b><span>' + s + '</span></div>'
  function totals(list) {
    const P = FBCore.Stats.between(list, 0, 9e15)
    return '<div class="grid">' + kv(P.flights, 'Flüge') + kv(num(P.hours, 1) + ' h', 'Flugzeit') + kv(num(P.trackKm, 0) + ' km', 'Strecke') + kv(Math.round(P.maxAlt) + ' m', 'höchster Punkt') +
      kv(Math.round(P.maxGain) + ' m', 'größter Höhengewinn ab Start') + kv('+' + num(P.bestClimb, 1) + ' m/s', 'bestes Steigen') + kv(num(P.longestMin, 0) + ' min', 'längster Flug') + kv(P.thermals, 'Thermiken') + '</div>'
  }
  function viewStats(v) {
    if (!mem.length) { v.innerHTML = '<div class="empty">Noch keine Daten.</div>'; return }
    const years = [...new Set(mem.map((r) => new Date(r.summary.takeoffTimeMs).getFullYear()))].sort((a, b) => b - a)
    const all = recs()
    const list = statYear === 'all' ? all : all.filter((r) => new Date(r.summary.takeoffTimeMs).getFullYear() === +statYear)
    const chips = (items, cur, cb) => { const d = el('<div class="chips"></div>'); for (const [k, l] of items) { const b = el('<button class="chip' + (String(k) === String(cur) ? ' on' : '') + '">' + l + '</button>'); b.onclick = () => cb(k); d.appendChild(b) } return d }
    v.appendChild(chips([['all', 'Alle'], ...years.map((y) => [y, y])], statYear, (k) => { statYear = k; render() }))
    v.appendChild(el('<div>' + totals(list) + '</div>'))
    v.appendChild(el('<div style="height:12px"></div>'))
    v.appendChild(chips([['year', 'Jahr'], ['month', 'Monat'], ['site', 'Ort'], ['glider', 'Schirm']], statGroup, (k) => { statGroup = k; render() }))
    const rows = { year: FBCore.Stats.byYear, month: (l) => FBCore.Stats.byMonth(l).reverse(), site: FBCore.Stats.bySite, glider: FBCore.Stats.byGlider }[statGroup](list)
    const maxH = Math.max(0.01, ...rows.map((r) => r.hours))
    let h = '<div class="card"><table><tr><th></th><th>Flüge</th><th>Std</th><th>km</th><th>max m</th></tr>'
    for (const r of rows) h += '<tr><td>' + esc(r.key) + '<div class="bar" style="width:' + Math.round(r.hours / maxH * 100) + '%;opacity:.6;margin-top:3px"></div></td><td>' + r.flights + '</td><td>' + num(r.hours, 1) + '</td><td>' + num(r.trackKm, 0) + '</td><td>' + Math.round(r.maxAlt) + '</td></tr>'
    v.appendChild(el(h + '</table></div>'))
    // Bestwerte
    const best = (f, fmt, title) => { const r = [...mem].sort((a, b) => f(b.summary) - f(a.summary))[0]; return r ? '<tr><td>' + title + '</td><td>' + fmt(f(r.summary)) + '</td><td>' + fmtDate(r.summary.takeoffTimeMs) + '</td></tr>' : '' }
    v.appendChild(el('<div class="card"><b>Bestwerte</b><table>' + best((s) => s.durationS, fmtDur, 'Längster Flug') + best((s) => s.maxAlt, (x) => Math.round(x) + ' m', 'Höchster Punkt') + best((s) => s.maxClimb, (x) => '+' + num(x, 1) + ' m/s', 'Bestes Steigen') + best((s) => s.trackLengthM, km, 'Längste Strecke') + best((s) => s.maxDistFromTakeoffM, km, 'Weiteste Entfernung vom Start') + '</table></div>'))
  }

  function viewPlaces(v) {
    if (!mem.length) { v.innerHTML = '<div class="empty">Noch keine Flüge.</div>'; return }
    const sites = new Map()
    for (const r of mem) { const k = r.site || 'Ohne Ort'; if (!sites.has(k)) sites.set(k, { name: k, list: [] }); sites.get(k).list.push(r) }
    const items = [...sites.values()].map((s) => ({ ...s, lat: s.list.reduce((a, r) => a + r.summary.takeoffLat, 0) / s.list.length, lon: s.list.reduce((a, r) => a + r.summary.takeoffLon, 0) / s.list.length }))
    const cv = el('<canvas class="map"></canvas>'); v.appendChild(cv)
    const info = el('<div class="card dim" style="margin-top:10px">Marker antippen für Details.</div>'); v.appendChild(info)
    const maxN = Math.max(...items.map((s) => s.list.length))
    const m = new TileMap(cv, (ctx, map) => {
      for (const s of items) {
        const p = map.project(s.lat, s.lon), r = 7 + 12 * Math.sqrt(s.list.length / maxN), on = placeSel === s.name
        ctx.fillStyle = on ? '#ffb703' : '#3da9fcdd'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 2
        ctx.beginPath(); ctx.arc(p[0], p[1], r, 0, 7); ctx.fill(); ctx.stroke()
        ctx.fillStyle = '#000'; ctx.font = 'bold 11px sans-serif'; ctx.textAlign = 'center'; ctx.fillText(s.list.length, p[0], p[1] + 4)
        ctx.fillStyle = '#fff'; ctx.fillText(s.name, p[0], p[1] - r - 4)
      }
    })
    m.onTap = (x, y) => {
      let hit = null, bd = 30
      for (const s of items) { const p = m.project(s.lat, s.lon), d = Math.hypot(p[0] - x, p[1] - y); if (d < bd) { bd = d; hit = s } }
      placeSel = hit ? hit.name : null; m.draw()
      if (hit) { const P = FBCore.Stats.between(recs().filter((r) => (r.site || 'Ohne Ort') === hit.name), 0, 9e15); info.className = 'card'; info.innerHTML = '<b>' + esc(hit.name) + '</b><div class="dim">' + P.flights + ' Flüge · ' + num(P.hours, 1) + ' h · ' + num(P.trackKm, 0) + ' km · max ' + Math.round(P.maxAlt) + ' m · bestes Steigen +' + num(P.bestClimb, 1) + ' m/s</div>' }
      else { info.className = 'card dim'; info.textContent = 'Marker antippen für Details.' }
    }
    placeMap = m
    const zb = el('<div class="row" style="margin-top:8px"></div>'); const a = el('<button class="btn ghost sm">＋</button>'), b = el('<button class="btn ghost sm">－</button>')
    a.onclick = () => m.zoom(1); b.onclick = () => m.zoom(-1); zb.append(a, b); v.appendChild(zb)
    requestAnimationFrame(() => m.fit(items.map((s) => [s.lat, s.lon]), 80))
  }

  // ---------- Flugdetails ----------
  let cur = null
  function openDetail(id) {
    const r = mem.find((x) => x.id === id); if (!r) return
    const fixes = toFixes(r), a = FBCore.analyze(fixes)
    cur = { r, fixes, a, tab: 'map', v3: null }
    const d = $('#detail'); d.hidden = false
    d.innerHTML = '<header id="top"><h1>' + esc(r.site || 'Flug') + '</h1><button class="btn ghost sm" id="dclose">Schließen</button></header><div id="dtabs" class="chips" style="padding:8px 12px 0;margin:0"></div><div id="dbody"></div>'
    $('#dclose').onclick = closeDetail
    const t = $('#dtabs'); for (const [k, l] of [['map', 'Karte'], ['alt', 'Höhe'], ['d3', '3D'], ['info', 'Details']]) { const b = el('<button class="chip" data-k="' + k + '">' + l + '</button>'); b.onclick = () => showTab(k); t.appendChild(b) }
    showTab('map')
  }
  function closeDetail() { if (cur && cur.v3) cur.v3.destroy(); cur = null; $('#detail').hidden = true; render() }
  window.onBack = () => { if (sheetOpen) { closeSheet(); return true } if (cur) { closeDetail(); return true } return false }

  function showTab(k) {
    if (cur.v3) { cur.v3.destroy(); cur.v3 = null }
    cur.tab = k
    document.querySelectorAll('#dtabs .chip').forEach((b) => b.classList.toggle('on', b.dataset.k === k))
    const body = $('#dbody'); body.innerHTML = ''
    ;({ map: tabMap, alt: tabAlt, d3: tab3d, info: tabInfo })[k](body)
  }
  const vcol = (v) => (v >= 0.5 ? '#3ddc84' : v <= -2 ? '#ff5a5f' : '#ffffff')

  function tabMap(body) {
    const { fixes, a } = cur, s = a.summary
    const cv = el('<canvas class="map"></canvas>'); body.appendChild(cv)
    const m = new TileMap(cv, (ctx, map) => {
      ctx.lineWidth = 3; ctx.lineCap = 'round'
      let p0 = map.project(fixes[s.takeoffIdx].lat, fixes[s.takeoffIdx].lon)
      for (let i = s.takeoffIdx + 1; i <= s.landingIdx; i++) { const p = map.project(fixes[i].lat, fixes[i].lon); ctx.strokeStyle = vcol(a.vario[i]); ctx.beginPath(); ctx.moveTo(p0[0], p0[1]); ctx.lineTo(p[0], p[1]); ctx.stroke(); p0 = p }
      a.thermals.forEach((t, i) => { const p = map.project(t.lat, t.lon); ctx.fillStyle = '#ffb703'; ctx.beginPath(); ctx.arc(p[0], p[1], 9, 0, 7); ctx.fill(); ctx.fillStyle = '#000'; ctx.font = 'bold 11px sans-serif'; ctx.textAlign = 'center'; ctx.fillText(i + 1, p[0], p[1] + 4) })
      const dot = (la, lo, c, l) => { const p = map.project(la, lo); ctx.fillStyle = c; ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(p[0], p[1], 7, 0, 7); ctx.fill(); ctx.stroke(); ctx.fillStyle = '#fff'; ctx.font = '11px sans-serif'; ctx.textAlign = 'center'; ctx.fillText(l, p[0], p[1] - 11) }
      dot(s.takeoffLat, s.takeoffLon, '#3ddc84', 'Start'); dot(s.landingLat, s.landingLon, '#ff5a5f', 'Landung')
    })
    const zb = el('<div class="row" style="margin-top:8px"></div>'); const p = el('<button class="btn ghost sm">＋</button>'), q = el('<button class="btn ghost sm">－</button>')
    p.onclick = () => m.zoom(1); q.onclick = () => m.zoom(-1); zb.append(p, q, el('<span class="dim" style="font-size:12px">grün = Steigen, rot = starkes Sinken, gelb = Thermik</span>')); body.appendChild(zb)
    requestAnimationFrame(() => m.fit(fixes.slice(s.takeoffIdx, s.landingIdx + 1).filter((_, i) => i % 5 === 0).map((f) => [f.lat, f.lon]), 50))
  }

  function tabAlt(body) {
    const { fixes, a } = cur, s = a.summary
    const cv = el('<canvas class="chart"></canvas>'); body.appendChild(cv)
    const info = el('<div class="dim" style="margin:6px 2px;min-height:20px">Diagramm berühren, um Werte zu sehen.</div>'); body.appendChild(info)
    const i0 = s.takeoffIdx, i1 = s.landingIdx, t0 = fixes[i0].t, t1 = fixes[i1].t
    const draw = (mark) => {
      const dpr = window.devicePixelRatio || 1, r = cv.getBoundingClientRect(), W = r.width, H = r.height
      cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr)
      const c = cv.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0)
      const lo = Math.floor(s.minAlt / 100) * 100, hi = Math.ceil(s.maxAlt / 100) * 100 + 50, L = 44, B = 22
      const X = (t) => L + (t - t0) / (t1 - t0) * (W - L - 6), Y = (al) => 8 + (hi - al) / (hi - lo) * (H - B - 8)
      c.fillStyle = '#ffb70333'; for (const t of a.thermals) c.fillRect(X(fixes[t.startIdx].t), 8, X(fixes[t.endIdx].t) - X(fixes[t.startIdx].t), H - B - 8)
      c.strokeStyle = '#ffffff22'; c.fillStyle = '#8fa5c2'; c.font = '11px sans-serif'; c.textAlign = 'right'
      for (let al = lo; al <= hi; al += (hi - lo > 1200 ? 400 : hi - lo > 500 ? 200 : 100)) { c.beginPath(); c.moveTo(L, Y(al)); c.lineTo(W - 6, Y(al)); c.stroke(); c.fillText(al, L - 4, Y(al) + 4) }
      c.textAlign = 'center'; const tot = (t1 - t0) / 60000, stp = tot > 120 ? 30 : tot > 60 ? 15 : 10
      for (let m = 0; m <= tot; m += stp) c.fillText(m + ' min', X(t0 + m * 60000), H - 6)
      c.lineWidth = 2.5; c.lineJoin = 'round'
      for (let i = i0 + 1; i <= i1; i++) { c.strokeStyle = vcol(a.vario[i]); c.beginPath(); c.moveTo(X(fixes[i - 1].t), Y(fixes[i - 1].alt)); c.lineTo(X(fixes[i].t), Y(fixes[i].alt)); c.stroke() }
      if (mark != null) { c.strokeStyle = '#ffb703'; c.lineWidth = 1.5; c.beginPath(); c.moveTo(X(fixes[mark].t), 8); c.lineTo(X(fixes[mark].t), H - B); c.stroke() }
    }
    const at = (e) => { const r = cv.getBoundingClientRect(), f = Math.max(0, Math.min(1, (e.clientX - r.left - 44) / (r.width - 50))), t = t0 + f * (t1 - t0); let k = i0; while (k < i1 && fixes[k].t < t) k++; draw(k); const m = Math.round((fixes[k].t - t0) / 1000); info.textContent = Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0') + ' min · ' + Math.round(fixes[k].alt) + ' m · ' + (a.vario[k] >= 0 ? '+' : '') + num(a.vario[k], 1) + ' m/s · ' + num(a.speed[k] * 3.6, 0) + ' km/h' }
    cv.addEventListener('pointerdown', (e) => { cv.setPointerCapture(e.pointerId); at(e) }); cv.addEventListener('pointermove', (e) => { if (e.buttons || e.pressure) at(e) })
    requestAnimationFrame(() => draw())
  }

  function tab3d(body) {
    const { fixes, a } = cur, s = a.summary
    const wrap = el('<div style="position:relative"><canvas class="v3" id="v3g"></canvas><canvas class="v3" id="v3o" style="position:absolute;left:0;top:0;background:none"></canvas><div id="v3msg" class="dim" style="position:absolute;left:12px;top:30px;font-size:13px">Gelände wird geladen …</div></div>')
    body.appendChild(wrap)
    const cg = $('#v3g', wrap), co = $('#v3o', wrap), msg = $('#v3msg', wrap)
    const row = el('<div class="row" style="margin-top:8px;flex-wrap:wrap"></div>')
    const play = el('<button class="btn sm">▶ Abspielen</button>'), reset = el('<button class="btn ghost sm">Ansicht</button>'), zi = el('<button class="btn ghost sm">＋</button>'), zo = el('<button class="btn ghost sm">－</button>'), hi = el('<button class="btn ghost sm">Höhe ↑</button>'), lo = el('<button class="btn ghost sm">Höhe ↓</button>')
    row.append(play, reset, zi, zo, hi, lo); body.appendChild(row)
    const sl = el('<input type="range" min="' + s.takeoffIdx + '" max="' + s.landingIdx + '" value="' + s.takeoffIdx + '">'); body.appendChild(sl)
    const help = el('<div class="dim" style="font-size:12px">Ziehen = drehen und neigen · zwei Finger = zoomen · Regler = Zeitpunkt · grün steigt, rot sinkt stark</div>'); body.appendChild(help)
    let v = null, token = cur
    const wire = (view, terrain) => {
      cur.v3 = view
      hi.style.display = lo.style.display = terrain ? '' : 'none'
      view.onStop = () => (play.textContent = '▶ Abspielen')
      view.onPos = (p) => { sl.value = p }
      v = view
    }
    function simple() { // ohne Netz oder ohne WebGL: einfache 3D-Ansicht
      if (cur !== token || cur.tab !== 'd3') return
      co.style.display = 'none'
      const ng = document.createElement('canvas'); ng.className = 'v3'; cg.replaceWith(ng)
      const sv = new View3D(ng, fixes, a.vario, s); wire(sv, false); sv.resize(); msg.textContent = 'Kein Gelände verfügbar – einfache Ansicht'
      setTimeout(() => (msg.hidden = true), 2500)
    }
    let tv = null
    try {
      tv = new Terrain3D(cg, co, fixes, a.vario, s, { onReady: () => { msg.hidden = true }, onFail: (e) => { console.log('Gelände:', e && e.message); if (tv) tv.destroy(); simple() } })
      wire(tv, true)
    } catch (e) { simple() }
    play.onclick = () => { const on = !v.isPlaying(); v.play(on); play.textContent = on ? '❚❚ Pause' : '▶ Abspielen' }
    sl.oninput = () => { v.play(false); play.textContent = '▶ Abspielen'; v.setPos(+sl.value) }
    reset.onclick = () => v.resetView(); zi.onclick = () => v.zoomBy(1.25); zo.onclick = () => v.zoomBy(0.8)
    hi.onclick = () => v.exaggerate && v.exaggerate(1.3); lo.onclick = () => v.exaggerate && v.exaggerate(1 / 1.3)
    requestAnimationFrame(() => v && v.resize())
  }

  function tabInfo(body) {
    const { r, fixes, a } = cur, s = a.summary
    body.appendChild(el('<div class="card"><div class="big">' + fmtDate(s.takeoffTimeMs) + '</div><div class="dim">' + fmtTime(s.takeoffTimeMs) + ' – ' + fmtTime(s.landingTimeMs) + ' · ' + fmtDur(s.durationS) + '</div></div>'))
    body.appendChild(el('<div class="grid">' + kv(km(s.trackLengthM), 'Strecke') + kv(km(s.straightDistM), 'Luftlinie Start–Landung') + kv(Math.round(s.takeoffAlt) + ' → ' + Math.round(s.landingAlt) + ' m', 'Start → Landung') + kv(Math.round(s.maxAlt) + ' m', 'höchster Punkt') +
      kv('+' + num(s.maxClimb, 1) + ' m/s', 'bestes Steigen') + kv(num(s.maxSink, 1) + ' m/s', 'stärkstes Sinken') + kv(Math.round(s.totalClimb) + ' m', 'Höhengewinn gesamt') + kv(num(s.circlingShare * 100, 0) + ' %', 'Kreisanteil') + kv(num(s.avgSpeedKmh, 0) + ' km/h', 'Ø Geschwindigkeit') + kv(km(s.maxDistFromTakeoffM), 'weiteste Entfernung vom Start') + '</div>'))
    if (!s.detectedTakeoff) body.appendChild(el('<div class="card dim">Hinweis: Start/Landung konnten nicht sicher erkannt werden; es wird der ganze Track ausgewertet.</div>'))
    let h = '<div class="card"><b>Thermiken (' + a.thermals.length + ')</b><table><tr><th>#</th><th>Uhr</th><th>Gewinn</th><th>Ø m/s</th><th>Dreh.</th><th>Richt.</th></tr>'
    a.thermals.forEach((t, i) => { h += '<tr><td>' + (i + 1) + '</td><td>' + fmtTime(fixes[t.startIdx].t) + '</td><td>+' + Math.round(t.gain) + ' m</td><td>' + num(t.avgClimb, 1) + '</td><td>' + num(t.turns, 1) + '</td><td>' + ({ LEFT: 'links', RIGHT: 'rechts', MIXED: 'gemischt' }[t.direction]) + '</td></tr>' })
    body.appendChild(el(h + '</table></div>'))
    h = '<div class="card"><b>Gleitflüge (' + a.glides.length + ')</b><table><tr><th>#</th><th>Dauer</th><th>Strecke</th><th>Verlust</th><th>GZ</th><th>km/h</th></tr>'
    a.glides.forEach((g, i) => { h += '<tr><td>' + (i + 1) + '</td><td>' + fmtDur(g.durationS) + '</td><td>' + km(g.distanceM) + '</td><td>' + Math.round(g.heightLoss) + ' m</td><td>' + (g.ratio ? num(g.ratio, 1) : '–') + '</td><td>' + num(g.avgSpeedKmh, 0) + '</td></tr>' })
    body.appendChild(el(h + '</table></div>'))
    const sites = [...new Set(mem.map((x) => x.site).filter(Boolean))], gl = [...new Set(mem.map((x) => x.glider).filter(Boolean))]
    const f = el('<div class="card"><label>Startplatz / Gelände</label><input id="fsite" list="dlsite" value="' + esc(r.site) + '"><datalist id="dlsite">' + sites.map((x) => '<option value="' + esc(x) + '">').join('') + '</datalist>' +
      '<label>Schirm</label><input id="fgl" list="dlgl" value="' + esc(r.glider) + '"><datalist id="dlgl">' + gl.map((x) => '<option value="' + esc(x) + '">').join('') + '</datalist>' +
      '<label>Notiz</label><textarea id="fnote" rows="3">' + esc(r.note) + '</textarea><div class="row"><button class="btn" id="fsave">Speichern</button></div></div>')
    body.appendChild(f)
    $('#fsave').onclick = async () => { r.site = $('#fsite').value.trim(); r.glider = $('#fgl').value.trim(); r.note = $('#fnote').value; await save(r); toast('Gespeichert'); $('#detail h1').textContent = r.site || 'Flug' }
    const ex = el('<div class="card"><div class="row"><button class="btn ghost" id="eigc">IGC speichern</button><button class="btn ghost" id="egpx">GPX speichern</button></div><div class="row" style="margin-top:8px"><button class="btn ghost" id="edel" style="color:#ff5a5f">Flug löschen</button></div></div>')
    body.appendChild(ex)
    const out = (name, mime, txt) => { const b64 = btoa(unescape(encodeURIComponent(txt))); if (window.Android && Android.saveFile) Android.saveFile(name, mime, b64); else { const a2 = document.createElement('a'); a2.href = 'data:' + mime + ';base64,' + b64; a2.download = name; a2.click() } }
    const base = new Date(s.takeoffTimeMs).toISOString().slice(0, 10) + (r.site ? '-' + r.site.replace(/[^A-Za-z0-9ÄÖÜäöüß]+/g, '_') : '')
    $('#eigc').onclick = () => out(base + '.igc', 'application/octet-stream', FBCore.writeIgc(fixes, '', r.glider))
    $('#egpx').onclick = () => out(base + '.gpx', 'application/gpx+xml', FBCore.writeGpx(fixes, r.site || 'Flug'))
    $('#edel').onclick = async () => { if (!confirm('Diesen Flug löschen?')) return; await del(r.id); mem.splice(mem.indexOf(r), 1); closeDetail() }
  }

  // ---------- Start ----------
  document.querySelectorAll('#tabs button').forEach((b) => (b.onclick = () => { tab = b.dataset.tab; render() }))
  open().then(loadAll).then(() => { render(); syncMT(true) }).catch((e) => { $('#view').textContent = 'Speicherfehler: ' + e })
})()
