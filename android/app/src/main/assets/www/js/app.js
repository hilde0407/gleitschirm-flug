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
      else if (/\.json$/i.test(f.name)) out.push(f)
      else { // Dateien mit ungewöhnlicher Endung (z. B. „….gpx_1“ von Messengern) am Inhalt erkennen
        const head = textOf(f.bytes.subarray ? f.bytes.subarray(0, 4000) : f.bytes)
        if (/<gpx[\s>]/i.test(head)) out.push({ name: f.name.replace(/\.[^.]*$/, '') + '.gpx', bytes: f.bytes })
        else if (/^A[A-Z0-9]{3}/.test(head) && /\nB\d{6}|^HFDTE/m.test(head)) out.push({ name: f.name.replace(/\.[^.]*$/, '') + '.igc', bytes: f.bytes })
      }
    }
    return out
  }

  /** Name aus der Platzdatenbank (leer, wenn keiner nah genug ist). */
  const dbName = (lat, lon, kind, maxM) => { try { const x = window.FBSites && FBSites.nearest(lat, lon, kind, maxM); return x ? x.n : '' } catch (e) { return '' } }

  /** Fixes auswerten und speichern. extra: z. B. {mtId, site}. Gibt 'added' | 'dup' | 'bad' zurück. */
  async function addFlight(name, fixes, extra) {
    if (fixes.length < 20) return 'bad'
    const a = FBCore.analyze(fixes), sum = a.summary
    if (mem.some((r) => Math.abs(r.summary.takeoffTimeMs - sum.takeoffTimeMs) < 30000)) return 'dup'
    const rec = Object.assign({
      id: 'f' + sum.takeoffTimeMs, name,
      fixes: fixes.map((f) => [f.t, +f.lat.toFixed(6), +f.lon.toFixed(6), Math.round(f.alt * 10) / 10]),
      summary: sum, thermals: a.thermals, glides: a.glides, soaring: a.soaring,
      site: FBCore.nearestSite(mem, sum.takeoffLat, sum.takeoffLon, 300) || dbName(sum.takeoffLat, sum.takeoffLon, 'T', 350), landing: FBCore.nearestSite(mem, sum.landingLat, sum.landingLon, 300, 'landing') || dbName(sum.landingLat, sum.landingLon, 'L', 500), glider: lastGlider(), note: '',
    }, extra || {})
    if (!rec.heading) { try { const x = window.FBSites && FBSites.nearest(sum.takeoffLat, sum.takeoffLon, 'T', 350); if (x && x.h) rec.heading = x.h } catch (e) { /* egal */ } }
    await save(rec); mem.push(rec)
    return 'added'
  }

  async function importFiles(files) {
    files = await expand(files)
    const js = files.filter((f) => /\.json$/i.test(f.name)); files = files.filter((f) => !/\.json$/i.test(f.name))
    for (const f of js) await restoreBackup(textOf(f.bytes))
    if (js.length && !files.length) return
    if (!files.length) { toast('Keine IGC- oder GPX-Dateien gefunden'); return }
    const groups = new Map() // Teildateien der Uhr (_p01, _p02 …) zusammenführen
    for (const f of files) { const k = f.name.replace(/_p\d+(?=\.[^.]+$)/i, ''); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(f) }
    let added = 0, dup = 0, bad = 0
    for (const [name, list] of groups) {
      try {
        const parsed = list.sort((a, b) => (a.name < b.name ? -1 : 1)).map((f) => FBCore.parseAny(textOf(f.bytes)))
        const tn = FBCore.parseSiteName((parsed.find((x) => x.trackName) || {}).trackName), ex = {}
        if (tn) { ex.site = tn.site; ex.heading = tn.heading }
        const r = await addFlight(name.replace(/\.[^.]+$/, ''), FBCore.mergeFixes(parsed), ex)
        if (r === 'added') added++; else if (r === 'dup') dup++; else bad++
      } catch (e) { bad++ }
    }
    mem.sort((a, b) => b.summary.takeoffTimeMs - a.summary.takeoffTimeMs)
    toast(added + ' importiert' + (dup ? ', ' + dup + ' schon vorhanden' : '') + (bad ? ', ' + bad + ' nicht lesbar' : ''))
    render()
  }
  /** Landeplatz benennen; unbenannte Flüge, die in 300 m Umkreis landeten, bekommen ihn gleich mit. */
  async function nameLanding(r, name) {
    r.landing = name; await save(r); let k = 1
    if (name) for (const o of mem) {
      if (o === r || o.landing) continue
      if (FBCore.distanceM(r.summary.landingLat, r.summary.landingLon, o.summary.landingLat, o.summary.landingLon) <= 300) { o.landing = name; await save(o); k++ }
    }
    return k
  }
  const lastGlider = () => (mem.find((r) => r.glider) || {}).glider || ''
  window.nativeFile = (name, b64) => { importFiles([{ name, bytes: b64ToBytes(b64) }]) }

  const hasPos = (r) => isFinite(r.summary.takeoffLat) && isFinite(r.summary.takeoffLon) && isFinite(r.summary.landingLat)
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
      const known = new Set(mem.map((r) => r.mtId).filter(Boolean)), st = stones()
      let added = 0, dup = 0
      for (const t of list) {
        const id = String(t.id)
        if (known.has(id) || FBGroups.isDeleted(st, id, t.start_ts * 1000)) continue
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
    const backup = el('<div class="card"><b>Sicherung</b><p class="dim">Alle Flüge und Einstellungen (Reisen, Gebiete, Heimat) in eine Datei sichern oder aus einer Sicherung wiederherstellen.</p><div class="row"><button class="btn ghost" id="bex">Sicherung speichern</button><button class="btn ghost" id="bim">Wiederherstellen</button></div></div>')
    setTimeout(() => { b.appendChild(backup); $('#bex').onclick = exportBackup; $('#bim').onclick = pick }, 0)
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


  // ---------- Sicherung ----------
  const out = (name, mime, txt) => { const b64 = btoa(unescape(encodeURIComponent(txt))); if (window.Android && Android.saveFile) Android.saveFile(name, mime, b64); else { const a2 = document.createElement('a'); a2.href = 'data:' + mime + ';base64,' + b64; a2.download = name; a2.click() } }
  function exportBackup() {
    const data = { format: 'flugbuch-sicherung', version: 1, created: new Date().toISOString(), flights: mem, settings: SET(), cells: cells(), deleted: stones() }
    out('Flugbuch-Sicherung-' + new Date().toISOString().slice(0, 10) + '.json', 'application/json', JSON.stringify(data))
    toast('Sicherung mit ' + mem.length + ' Flügen erstellt')
  }
  /** Sicherung einlesen: fehlende Flüge werden ergänzt, vorhandene bleiben; Einstellungen nur, wenn hier noch keine vorhanden sind. */
  async function restoreBackup(text) {
    let d; try { d = JSON.parse(text) } catch (e) { d = null }
    if (!d || d.format !== 'flugbuch-sicherung' || !Array.isArray(d.flights)) { toast('Das ist keine Flugbuch-Sicherung'); return }
    let added = 0
    for (const r of d.flights) {
      if (!r || !r.summary || !Array.isArray(r.fixes) || mem.some((m) => m.id === r.id || Math.abs(m.summary.takeoffTimeMs - r.summary.takeoffTimeMs) < 30000)) continue
      await save(r); mem.push(r); added++
    }
    mem.sort((a, b) => b.summary.takeoffTimeMs - a.summary.takeoffTimeMs)
    if (d.settings && !Object.keys(SET()).length) jset('fb_set', d.settings)
    else if (d.settings) setSet((s) => { if (!s.gear && d.settings.gear) s.gear = d.settings.gear; s.areas = Object.assign({}, d.settings.areas || {}, s.areas || {}); s.trips = (s.trips || []).concat((d.settings.trips || []).filter((t) => !(s.trips || []).some((x) => x.id === t.id))); s.tripNames = Object.assign({}, d.settings.tripNames || {}, s.tripNames || {}); s.hidden = Object.assign({}, d.settings.hidden || {}, s.hidden || {}); if (!s.home && d.settings.home) s.home = d.settings.home })
    jset('fb_cells', Object.assign({}, d.cells || {}, cells()))
    jset('fb_del', stones().concat((d.deleted || []).filter((s) => !stones().some((x) => x.mt === s.mt && x.t === s.t))).slice(-3000))
    toast(added + ' Flüge aus der Sicherung übernommen'); render()
  }

  // ---------- Einstellungen, Gruppen, Löschen ----------
  const jget = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v } catch (e) { return d } }
  const jset = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)) } catch (e) { /* egal */ } }
  const SET = () => jget('fb_set', {})
  const setSet = (f) => { const s = SET(); f(s); jset('fb_set', s) }
  const cells = () => jget('fb_cells', {})
  const stones = () => jget('fb_del', [])
  function ctx() { const s = SET(); return { home: s.home || null, trips: s.trips || [], hidden: s.hidden || {}, tripNames: s.tripNames || {}, areas: s.areas || {}, cells: cells() } }
  const areaName = (r) => FBGroups.areaOf(r, SET().areas || {}, cells())

  /** Eigene Rückfrage statt confirm() (die WebView zeigt dessen Fenster nicht). */
  function ask(msg, okLabel, danger) {
    return new Promise((res) => {
      const m = el('<div class="modal"><div class="card"><p style="margin:0 0 14px">' + esc(msg) + '</p><div class="row sp"><button class="btn ghost" id="mno">Abbrechen</button><button class="btn" id="myes"' + (danger ? ' style="background:var(--down);color:#fff"' : '') + '>' + esc(okLabel || 'OK') + '</button></div></div></div>')
      document.body.appendChild(m)
      const done = (v) => { m.remove(); res(v) }
      $('#mno', m).onclick = () => done(false); $('#myes', m).onclick = () => done(true)
    })
  }
  /** Kleines Formular: fields = [{id,label,value,list,type}] → Promise {id: Wert} oder null. */
  function form(title, fields, okLabel) {
    return new Promise((res) => {
      const m = el('<div class="modal"><div class="card"><b>' + esc(title) + '</b><div style="margin-top:8px">' + fields.map((f) => '<label>' + esc(f.label) + '</label><input id="ff_' + f.id + '" type="' + (f.type || 'text') + '" value="' + esc(f.value || '') + '"' + (f.list ? ' list="dl_' + f.id + '"' : '') + ' autocapitalize="sentences">' + (f.list ? '<datalist id="dl_' + f.id + '">' + f.list.map((x) => '<option value="' + esc(x) + '">').join('') + '</datalist>' : '')).join('') + '</div><div class="row sp"><button class="btn ghost" id="mno">Abbrechen</button><button class="btn" id="myes">' + esc(okLabel || 'OK') + '</button></div></div></div>')
      document.body.appendChild(m)
      $('#mno', m).onclick = () => { m.remove(); res(null) }
      $('#myes', m).onclick = () => { const o = {}; for (const f of fields) o[f.id] = $('#ff_' + f.id, m).value.trim(); m.remove(); res(o) }
    })
  }
  async function deleteFlights(list) {
    const st = stones()
    for (const r of list) { st.push(FBGroups.stone(r)); await del(r.id); const i = mem.indexOf(r); if (i >= 0) mem.splice(i, 1) }
    jset('fb_del', st.slice(-3000))
  }
  const setAreaForSite = (site, area) => setSet((s) => { s.areas = s.areas || {}; if (area) s.areas[site] = area; else delete s.areas[site] })

  /** Regionen (Bundesland/Land) per Ortssuche nachtragen – je Zelle von ca. 50 km, höchstens eine Anfrage pro Sekunde (wie im Tagebuch). */
  let resolving = false
  async function resolveCells() {
    if (resolving || !mem.length) return
    resolving = true
    try {
      const c = cells(), todo = new Map()
      for (const r of mem) { const k = FBGroups.cell(r); if (!(k in c) && !todo.has(k)) todo.set(k, r) }
      let n = 0
      for (const [k, r] of todo) {
        if (n++ >= 25) break
        const x = await http({ url: 'https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=8&addressdetails=1&accept-language=de&lat=' + r.summary.takeoffLat + '&lon=' + r.summary.takeoffLon, method: 'GET', headers: { 'User-Agent': 'Flugbuch/1.0' } })
        if (x.status !== 200) break
        const ad = (JSON.parse(x.body).address) || {}
        c[k] = ad.island || (['de', 'at', 'ch', 'it', 'fr', 'si'].includes(ad.country_code) && ad.state) || ad.country || ad.state || ''
        jset('fb_cells', c)
        await new Promise((r2) => setTimeout(r2, 1100))
      }
      if (n > 1 && (tab === 'trips' || (tab === 'flights' && listGroup === 'area') || (tab === 'stats') || tab === 'places') && !cur && !sheetOpen) render()
    } catch (e) { /* offline: später weiter */ } finally { resolving = false }
  }

  // ---------- Ansichten ----------
  let tab = 'start', statGroup = 'year', statFilter = 'all', placeSel = null, placeMap = null, placeMode = 'db'
  let listGroup = 'log', search = '', selMode = false; const sel = new Set(); let openTrip = null
  const TABS = { start: 'Cockpit', flights: 'Flugbuch', trips: 'Reisen', sitedb: 'Platzdatenbank', gear: 'Ausrüstung', pilot: 'Pilot', stats: 'Statistik', places: 'Plätze', more: 'Mehr' }

  function render() {
    const sub = tab === 'more' || tab === 'trips' || tab === 'sitedb' || tab === 'gear' || tab === 'pilot'
    const hl = sub ? 'start' : tab
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === hl))
    $('#title').textContent = TABS[tab]
    $('#sub').textContent = tab === 'start' ? dateLine() : ''
    const bk = $('#back'); bk.hidden = !sub; bk.onclick = () => { tab = tab === 'trips' || tab === 'sitedb' || tab === 'gear' || tab === 'pilot' ? 'more' : 'start'; render() }
    const tb = $('#topbtns'); tb.innerHTML = ''
    if (tab === 'start') { const g = el('<button class="ibtn" aria-label="Mehr">' + ICO.gear + '</button>'); g.onclick = () => { tab = 'more'; render() }; tb.appendChild(g) }
    if (tab === 'flights') {
      if (mem.length) { const s = el('<button class="ibtn' + (selMode ? ' on' : '') + '" aria-label="Auswählen">' + ICO.check + '</button>'); s.onclick = () => { selMode = !selMode; sel.clear(); render() }; tb.appendChild(s) }
      const imp = el('<button class="ibtn" aria-label="Importieren">' + ICO.plus + '</button>'); imp.onclick = pick; tb.appendChild(imp)
    }
    const v = $('#view'); v.innerHTML = ''; v.scrollTop = 0
    document.querySelectorAll('.selbar').forEach((x) => x.remove())
    if (placeMap) placeMap = null
    ;({ start: viewStart, flights: viewFlights, trips: viewTrips, sitedb: viewSiteDb, gear: viewGear, pilot: viewPilot, stats: viewStats, places: viewPlaces, more: viewMore })[tab](v)
    resolveCells()
  }
  const ICO = {
    gear: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"/></svg>',
    check: '<svg viewBox="0 0 24 24"><path d="M4 12l5 5L20 6"/></svg>',
    plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  }
  const dateLine = () => new Date().toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' })
  /** Höhenprofil als kleine Linie für Karten und Listen. */
  function spark(r, w, h) {
    const f = r.fixes; if (!f || f.length < 3) return ''
    const n = Math.min(40, f.length), pts = []
    let lo = 1e9, hi = -1e9
    for (let i = 0; i < n; i++) { const a = f[Math.floor(i * (f.length - 1) / (n - 1))][3]; pts.push(a); if (a < lo) lo = a; if (a > hi) hi = a }
    const d = pts.map((a, i) => (i ? 'L' : 'M') + (i * w / (n - 1)).toFixed(1) + ' ' + (h - 3 - (a - lo) / Math.max(1, hi - lo) * (h - 6)).toFixed(1)).join('')
    return '<svg class="spark" viewBox="0 0 ' + w + ' ' + h + '" width="' + w + '" height="' + h + '"><path d="' + d + 'L' + w + ' ' + h + 'L0 ' + h + 'Z" class="sa"/><path d="' + d + '" class="sl"/></svg>'
  }
  const recLive = () => { try { return !!(window.Android && Android.recStatus && JSON.parse(Android.recStatus()).on) } catch (e) { return false } }
  setInterval(() => { const on = recLive(); const d = $('#recdisc'); if (d) d.classList.toggle('live', on); document.querySelectorAll('.sign').forEach((x) => x.classList.toggle('live', on)) }, 2000)

  function viewSiteDb(v) {
    const M = FBSites.meta(); let cancelled = false, busy = false
    const say = (t, f) => { try { if (window.Android && Android.dlProgress && f != null) Android.dlProgress(t, Math.round(f * 100)) } catch (e) { /* egal */ } const x = $('#sdmsg', v); if (x) x.textContent = t; if (f != null) { const bar = $('#sdbar', v); if (bar) { bar.parentNode.hidden = false; bar.style.width = Math.round(Math.max(0, Math.min(1, f)) * 100) + '%' } const pc = $('#sdpct', v); if (pc) pc.textContent = Math.round(f * 100) + ' %' } }
    const lock = (on) => { busy = on; cancelled = false; const w = $('#sdprog', v); if (w) w.hidden = !on; v.querySelectorAll('.mrow,.btn').forEach((b) => { if (b.id !== 'sdcancel') b.style.opacity = on ? '.45' : ''; if (b.id !== 'sdcancel') b.style.pointerEvents = on ? 'none' : '' }) }
    const run = async (list, label) => {
      if (busy) return
      try { window.Android && Android.dlStart && Android.dlStart() } catch (e) { /* egal */ }
      lock(true); let ok = 0; const bad = []; let why = ''
      for (let i = 0; i < list.length; i++) {
        const c = list[i]
        try { await FBSites.load(c[0], http, (t, f) => say(t + (list.length > 1 ? '  (Land ' + (i + 1) + ' von ' + list.length + ')' : ''), (i + (f || 0)) / list.length), () => cancelled); ok++ } catch (e) { if (cancelled) break; bad.push(c[1]); if (!why) why = e.message }
      }
      try { window.Android && Android.dlStop && Android.dlStop() } catch (e) { /* egal */ }
      const was = cancelled; lock(false)
      const res = (t) => { const x = $('#sdres', v); if (x) x.textContent = t }
      if (was) { if (ok) { render(); toast('Abgebrochen – geladene Länder bleiben gespeichert') } else res('Abgebrochen.'); return }
      if (!bad.length) { toast(ok + (ok === 1 ? ' Land' : ' Länder') + ' geladen'); render(); const nt = Object.values(FBSites.notes).filter(Boolean); if (nt.length) setTimeout(() => { const x = $('#sdres'); if (x) x.textContent = nt[0] }, 50) } else { res(ok + ' geladen. Fehler bei ' + bad.join(', ') + ': ' + why); if (ok) toast(ok + ' geladen') }
    }
    v.appendChild(el('<p class="dim" style="margin:4px 0 12px">Start- und Landeplätze aus der freien Datenbank von ParaglidingEarth. Sie werden einmal geladen und liegen dann auf dem Handy. Neue Flüge bekommen daraus automatisch Start- und Landeplatz, wenn du keinen eigenen Namen vergeben hast.</p>'))
    v.appendChild(el('<div id="sdprog" class="card" hidden><div class="row sp"><b>Plätze werden geladen</b><span id="sdpct" class="dim">0 %</span></div><div class="pgbar"><div id="sdbar"></div></div><div id="sdmsg" class="dim" style="font-size:13px;margin:8px 0;word-break:break-word">…</div><button class="btn ghost sm" id="sdcancel">Abbrechen</button></div>'))
    $('#sdcancel', v).onclick = () => { cancelled = true; say('Breche ab …') }
    const list = [...FBSites.COUNTRIES]
    for (const k of Object.keys(M)) if (!list.some((c) => c[0] === k)) list.push([k, k])
    const rowFor = (c) => {
      const m = M[c[0]], b = el('<div class="mrow"><i>' + (m ? '✓' : '⇩') + '</i><b>' + esc(c[1]) + '</b><span>' + (m ? m.n + ' Plätze · ' + new Date(m.at).toLocaleDateString('de-DE') : 'nicht geladen') + '</span></div>')
      b.onclick = () => run([c])
      return b
    }
    for (const c of list) v.appendChild(rowFor(c))
    const bAll = el('<button class="btn" style="width:100%;margin:6px 0">Alle fünf Länder laden</button>')
    bAll.onclick = () => run(FBSites.COUNTRIES)
    v.appendChild(bAll)
    const bAdd = el('<button class="btn ghost" style="width:100%;margin:6px 0">Weiteres Land hinzufügen …</button>')
    bAdd.onclick = async () => {
      const o = await form('Land hinzufügen', [{ id: 'c', label: 'Länderkürzel (z. B. SI, ES, SK, PL, NO)', value: '' }]); if (!o || !o.c) return
      const iso = String(o.c).trim().toUpperCase().slice(0, 2); if (iso.length !== 2) return toast('Bitte zwei Buchstaben')
      run([[iso, iso]])
    }
    v.appendChild(bAdd)
    v.appendChild(el('<div id="sdres" class="dim" style="font-size:12px;word-break:break-word"></div>'))
    const un = mem.filter((r) => !r.site || !r.landing)
    const bn = el('<button class="btn ghost" style="width:100%;margin:6px 0">' + (un.length ? un.length + ' Flüge ohne Platz benennen' : 'Alle Flüge haben Start und Landeplatz') + '</button>')
    bn.onclick = async () => {
      let k = 0
      for (const r of mem) {
        let ch = false; const s2 = r.summary
        if (!r.site) { const x = FBSites.nearest(s2.takeoffLat, s2.takeoffLon, 'T', 350); if (x) { r.site = x.n; if (!r.heading && x.h) r.heading = x.h; ch = true } }
        if (!r.landing) { const x = FBSites.nearest(s2.landingLat, s2.landingLon, 'L', 500); if (x) { r.landing = x.n; ch = true } }
        if (ch) { await save(r); k++ }
      }
      toast(k + ' Flüge benannt'); render()
    }
    v.appendChild(bn)
    v.appendChild(el('<p class="dim" style="font-size:12px;margin-top:18px">Quelle: ParaglidingEarth (paragliding.earth), Lizenz Creative Commons BY-SA 3.0. Angaben ohne Gewähr – vor Ort gelten Hinweisschilder, Gelände-Infos des Vereins und die örtlichen Regeln.</p>'))
  }

  // ----- Ausrüstung und Wartung -----
  const GEAR_TYPES = { wing: 'Gleitschirm', harness: 'Gurtzeug', reserve: 'Rettungsgerät', helmet: 'Helm', vario: 'Vario / GPS', other: 'Sonstiges' }
  const GEAR_TASKS = { wing: [['Nachprüfung (Check)', 24, 100]], harness: [['Gurtzeug-Check', 24, 0]], reserve: [['Rettung neu packen', 12, 0]], helmet: [['Helm ersetzen', 60, 0]], vario: [['Akku/Funktion prüfen', 12, 0]], other: [['Kontrolle', 12, 0]] }
  const GEAR = () => SET().gear || []
  const isoDay = (d) => new Date(d).toISOString().slice(0, 10)
  const addMonths = (iso, m) => { const d = new Date(iso + 'T12:00:00'); d.setMonth(d.getMonth() + m); return d.getTime() }
  const gearHours = (it, sinceIso) => { const n = norm(it.name), t0 = sinceIso ? new Date(sinceIso + 'T00:00:00').getTime() : 0; return mem.filter((r) => r.glider && norm(r.glider) === n && r.summary.takeoffTimeMs >= t0).reduce((x, r) => x + r.summary.durationS, 0) / 3600 }
  /** Stand einer Aufgabe: fällig am (ms) und/oder verbleibende Stunden; state: over | soon | ok */
  function taskState(it, t) {
    const base = t.last || it.bought, o = { dueMs: null, hoursLeft: null, state: 'ok' }
    if (t.months && base) { o.dueMs = addMonths(base, t.months); const d = (o.dueMs - Date.now()) / 864e5; if (d < 0) o.state = 'over'; else if (d <= 30) o.state = 'soon' }
    if (t.hours && it.type === 'wing') { o.hoursLeft = t.hours - gearHours(it, base); if (o.hoursLeft <= 0) o.state = 'over'; else if (o.hoursLeft <= 10 && o.state === 'ok') o.state = 'soon' }
    return o
  }
  const stateOf = (it) => { let s = 'ok'; for (const t of it.tasks || []) { const x = taskState(it, t).state; if (x === 'over') return 'over'; if (x === 'soon') s = 'soon' } return s }
  const dueTxt = (it, t) => { const o = taskState(it, t), p = []; if (o.dueMs) p.push((o.state === 'over' && o.dueMs < Date.now() ? 'überfällig seit ' : 'fällig ') + fmtDate(o.dueMs)); if (o.hoursLeft != null) p.push(o.hoursLeft > 0 ? 'noch ' + num(o.hoursLeft, 0) + ' h' : (num(-o.hoursLeft, 0) + ' h drüber')); return p.join(' · ') || 'ohne Frist' }
  const gearAlerts = () => { const out = pilotAlerts(); for (const it of GEAR()) for (const t of it.tasks || []) { const x = taskState(it, t); if (x.state !== 'ok') out.push({ it, t, state: x.state, txt: dueTxt(it, t) }) } return out.sort((a, b) => (a.state === 'over' ? 0 : 1) - (b.state === 'over' ? 0 : 1)) }
  const gearSub = () => { const al = gearAlerts().length, n = GEAR().length; return n ? n + ' Teile' + (al ? ' · ' + al + ' fällig' : '') : 'Schirm, Gurtzeug, Rettung …' }
  // ----- Pilot -----
  const PILOT = () => SET().pilot || {}
  /** Notfallkarte für die Aufzeichnung (Sperrbildschirm); null = nicht freigegeben */
  const cardData = () => {
    const ro = jget('fb_rec', {}); if (ro.lock === false) return null
    const p = PILOT(), L = [], calls = []
    if (p.n) L.push('Pilot: ' + p.n + (p.b ? ' (geb. ' + fmtDate(dayMs(p.b)) + ')' : ''))
    if (p.l || p.lt) L.push('Lizenz: ' + [p.lt, p.l].filter(Boolean).join(' ') + (p.v ? ' · ' + p.v : ''))
    if (ro.lkMed !== false && p.ei) L.push('Notfallinfo: ' + p.ei)
    for (const [n, t] of [[p.en, p.ep], [p.en2, p.ep2]]) { if (t) { L.push('Notfallkontakt: ' + (n || '') + ' ' + t); calls.push({ n: n || 'Kontakt', p: t }) } else if (n) L.push('Notfallkontakt: ' + n) }
    if (p.ins) L.push('Haftpflicht: ' + p.ins + (p.ip ? ' · ' + p.ip : ''))
    if (p.pn) L.push(p.pn)
    return L.length ? { lines: L, calls } : null
  }
  const pushCard = () => { try { window.Android && Android.recOpts && Android.recOpts(JSON.stringify({ card: cardData() })) } catch (e) { /* egal */ } }
  const pilotSub = () => { const p = PILOT(); return p.n ? p.n + (p.l ? ' · Lizenz ' + p.l : '') : 'Name, Lizenz, Versicherung, Notfall' }
  const dayMs = (iso) => new Date(iso + 'T12:00:00').getTime()
  const PDATES = [['mv', 'Vereins-/DHV-Mitgliedschaft'], ['iv', 'Haftpflichtversicherung'], ['lv', 'Lizenz / Gesundheit']]
  function pilotAlerts() {
    const p = PILOT(), out = []
    for (const [k, name] of PDATES) { if (!p[k]) continue; const d = (dayMs(p[k]) - Date.now()) / 864e5; if (d <= 30) out.push({ it: { name: 'Pilot' }, t: { name }, state: d < 0 ? 'over' : 'soon', txt: (d < 0 ? 'abgelaufen am ' : 'läuft ab am ') + fmtDate(dayMs(p[k])) }) }
    return out
  }
  async function pilotEdit(part) {
    const p = PILOT(), f = part === 1
      ? [{ id: 'n', label: 'Name', value: p.n || '' }, { id: 'b', label: 'Geburtsdatum', type: 'date', value: p.b || '' }, { id: 'l', label: 'Lizenznummer', value: p.l || '' }, { id: 'lt', label: 'Lizenzart (z. B. A-Schein, B-Schein, Tandem)', value: p.lt || '' }, { id: 'ld', label: 'Lizenz ausgestellt am', type: 'date', value: p.ld || '' }, { id: 'lv', label: 'Lizenz/Gesundheit gültig bis (Erinnerung)', type: 'date', value: p.lv || '' }, { id: 'v', label: 'Verein / Verband', value: p.v || '' }, { id: 'mv', label: 'Mitgliedschaft gültig bis (Erinnerung)', type: 'date', value: p.mv || '' }, { id: 's', label: 'Flugschule', value: p.s || '' }]
      : [{ id: 'ins', label: 'Haftpflichtversicherung (Gesellschaft)', value: p.ins || '' }, { id: 'ip', label: 'Policen-Nr.', value: p.ip || '' }, { id: 'iv', label: 'Versicherung gültig bis (Erinnerung)', type: 'date', value: p.iv || '' }, { id: 'en', label: 'Notfallkontakt (Name)', value: p.en || '' }, { id: 'ep', label: 'Notfallkontakt (Telefon)', type: 'tel', value: p.ep || '' }, { id: 'en2', label: 'Zweiter Notfallkontakt (Name)', value: p.en2 || '' }, { id: 'ep2', label: 'Zweiter Notfallkontakt (Telefon)', type: 'tel', value: p.ep2 || '' }, { id: 'ei', label: 'Notfallinfo (z. B. Blutgruppe, Allergien)', value: p.ei || '' }, { id: 'pn', label: 'Weitere Notiz', value: p.pn || '' }]
    const o = await form(part === 1 ? 'Pilot: Person und Lizenz' : 'Pilot: Versicherung und Notfall', f, 'Speichern')
    if (!o) return
    setSet((s) => { s.pilot = Object.assign({}, s.pilot || {}, o) }); gearRemind(); pushCard(); render()
  }
  function viewPilot(v) {
    const p = PILOT(), row = (l, t) => (t ? '<div class="row sp" style="padding:6px 0;border-bottom:1px solid #ffffff14"><span class="dim">' + l + '</span><b style="text-align:right">' + esc(t) + '</b></div>' : '')
    const dt = (i) => (i ? fmtDate(dayMs(i)) : '')
    const al = pilotAlerts(); if (al.length) v.appendChild(el('<div class="card" style="border:1px solid #ffb70388"><b>Fällig</b>' + al.map((x) => '<div class="dim" style="margin-top:4px"><span style="color:' + (x.state === 'over' ? 'var(--down)' : '#ffb703') + '">▲</span> ' + esc(x.t.name) + ' – ' + x.txt + '</div>').join('') + '</div>'))
    const hrs = mem.reduce((x, r) => x + r.summary.durationS, 0) / 3600
    const c1 = el('<div class="card"><div class="row sp"><b>Person und Lizenz</b><button class="btn ghost sm" id="pe1">Bearbeiten</button></div>' + (row('Name', p.n) + row('Geburtsdatum', dt(p.b)) + row('Lizenznummer', p.l) + row('Lizenzart', p.lt) + row('Ausgestellt', dt(p.ld)) + row('Gültig bis', dt(p.lv)) + row('Verein / Verband', p.v) + row('Mitglied bis', dt(p.mv)) + row('Flugschule', p.s) || '<div class="dim" style="margin-top:8px">Noch nichts eingetragen.</div>') + '<div class="dim" style="margin-top:8px;font-size:13px">' + mem.length + ' Flüge · ' + num(hrs, 1) + ' Flugstunden im Flugbuch</div></div>')
    const c2 = el('<div class="card"><div class="row sp"><b>Versicherung und Notfall</b><button class="btn ghost sm" id="pe2">Bearbeiten</button></div>' + (row('Versicherung', p.ins) + row('Policen-Nr.', p.ip) + row('Gültig bis', dt(p.iv)) + row('Notfallkontakt', p.en) + row('Telefon', p.ep) + row('2. Kontakt', p.en2) + row('2. Telefon', p.ep2) + row('Notfallinfo', p.ei) + row('Notiz', p.pn) || '<div class="dim" style="margin-top:8px">Noch nichts eingetragen.</div>') + '</div>')
    v.append(c1, c2)
    $('#pe1', c1).onclick = () => pilotEdit(1); $('#pe2', c2).onclick = () => pilotEdit(2)
    v.appendChild(el('<p class="dim" style="font-size:13px">Die Daten bleiben auf deinem Handy, sind in der Sicherung enthalten und erscheinen im Flugbuch-PDF. Läuft Mitgliedschaft, Versicherung oder Lizenz in 30 Tagen ab, erinnert dich die App.</p>'))
  }
  const hash = (s) => { let h = 7; for (const c of s) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h) % 100000 }
  /** Erinnerungen als Systembenachrichtigung ansetzen: 14 Tage vorher und am Fälligkeitstag, jeweils 9 Uhr */
  function gearRemind() {
    if (!(window.Android && Android.remind)) return
    for (const [k, name] of PDATES) { const iso = PILOT()[k], id = hash('pilot' + k) * 2, at = (ms) => { const d = new Date(ms); d.setHours(9, 0, 0, 0); return d.getTime() }; try { Android.remind(id, 'Pilot: ' + name, iso ? 'läuft ab am ' + fmtDate(dayMs(iso)) : '', iso ? at(dayMs(iso) - 30 * 864e5) : 0); Android.remind(id + 1, 'Pilot: ' + name, 'läuft heute ab', iso ? at(dayMs(iso)) : 0) } catch (e) { /* egal */ } }
    for (const it of GEAR()) for (const t of it.tasks || []) {
      const id = hash(it.id + t.id) * 2, x = t.months ? taskState(it, t).dueMs : null
      const at = (ms) => { const d = new Date(ms); d.setHours(9, 0, 0, 0); return d.getTime() }
      try { Android.remind(id, it.name + ': ' + t.name, x ? 'fällig am ' + fmtDate(x) : '', x ? at(x - 14 * 864e5) : 0); Android.remind(id + 1, it.name + ': ' + t.name, 'heute fällig', x ? at(x) : 0) } catch (e) { /* egal */ }
    }
  }
  function gearSave() { setSet(() => {}); gearRemind() }
  async function gearAdd() {
    const o = await form('Ausrüstung hinzufügen', [{ id: 'type', label: 'Art (Gleitschirm, Gurtzeug, Rettung, Helm, Vario, Sonstiges)', value: 'Gleitschirm', list: Object.values(GEAR_TYPES) }, { id: 'name', label: 'Bezeichnung (bei Schirmen wie im Feld „Schirm“ der Flüge)', list: [...new Set(mem.map((x) => x.glider).filter(Boolean))] }, { id: 'bought', label: 'Angeschafft am', type: 'date', value: isoDay(Date.now()) }, { id: 'note', label: 'Notiz (Hersteller, Größe, Seriennr.)' }], 'Hinzufügen')
    if (!o || !o.name) return
    const type = Object.keys(GEAR_TYPES).find((k) => norm(GEAR_TYPES[k]).startsWith(norm(o.type).slice(0, 4))) || 'other'
    const it = { id: 'g' + Date.now(), type, name: o.name, bought: o.bought, note: o.note, tasks: GEAR_TASKS[type].map(([n, m, h], i) => ({ id: 't' + i, name: n, months: m, hours: h, last: '' })) }
    setSet((s) => { s.gear = (s.gear || []).concat([it]) }); gearRemind(); render(); gearDetail(it.id)
  }
  function gearDetail(id) {
    const it = GEAR().find((x) => x.id === id); if (!it) return
    const m = el('<div class="modal" style="align-items:flex-start;overflow:auto"><div class="card" id="gcard"></div></div>'); document.body.appendChild(m)
    const draw = () => {
      const c = $('#gcard', m); const it2 = GEAR().find((x) => x.id === id); if (!it2) { m.remove(); return }
      let h = '<div class="row sp"><b style="font-size:1.15rem">' + esc(it2.name) + '</b><button class="btn ghost sm" id="gx">Schließen</button></div><div class="dim">' + GEAR_TYPES[it2.type] + (it2.bought ? ' · angeschafft ' + fmtDate(new Date(it2.bought + 'T12:00:00').getTime()) : '') + '</div>'
      if (it2.note) h += '<div style="margin:6px 0">' + esc(it2.note) + '</div>'
      if (it2.type === 'wing') h += '<div class="dim" style="margin:6px 0">' + num(gearHours(it2), 1) + ' Flugstunden und ' + mem.filter((r) => r.glider && norm(r.glider) === norm(it2.name)).length + ' Flüge mit diesem Schirm (Zuordnung über den Namen im Feld „Schirm“)</div>'
      h += '<b style="display:block;margin-top:10px">Wartung und Kontrolle</b>'
      for (const t of it2.tasks || []) { const st = taskState(it2, t).state; h += '<div class="mrow" style="flex-wrap:wrap"><div style="flex:1;min-width:60%"><b style="color:' + (st === 'over' ? 'var(--down)' : st === 'soon' ? '#ffb703' : 'inherit') + '">' + (st === 'ok' ? '● ' : '▲ ') + esc(t.name) + '</b><div class="dim" style="font-size:13px">alle ' + (t.months ? t.months + ' Monate' : '–') + (t.hours && it2.type === 'wing' ? ' oder ' + t.hours + ' h' : '') + ' · zuletzt ' + (t.last ? fmtDate(new Date(t.last + 'T12:00:00').getTime()) : 'nie') + '<br>' + dueTxt(it2, t) + '</div></div><button class="btn sm" data-done="' + t.id + '">Erledigt</button><button class="btn ghost sm" data-edit="' + t.id + '">✎</button></div>' }
      h += '<div class="row" style="margin-top:10px;flex-wrap:wrap;gap:8px"><button class="btn ghost sm" id="gadd">＋ Aufgabe</button><button class="btn ghost sm" id="ged">Bearbeiten</button><button class="btn ghost sm" id="gdl" style="color:#ff5a5f">Löschen</button></div>'
      c.innerHTML = h
      $('#gx', c).onclick = () => { m.remove(); render() }
      c.querySelectorAll('[data-done]').forEach((b) => (b.onclick = async () => { const o = await form('Erledigt am', [{ id: 'd', label: 'Datum', type: 'date', value: isoDay(Date.now()) }], 'Speichern'); if (!o || !o.d) return; setSet(() => { it2.tasks.find((t) => t.id === b.dataset.done).last = o.d }); gearRemind(); draw() }))
      c.querySelectorAll('[data-edit]').forEach((b) => (b.onclick = async () => { const t = it2.tasks.find((x) => x.id === b.dataset.edit); const o = await form('Aufgabe bearbeiten', [{ id: 'n', label: 'Name', value: t.name }, { id: 'm', label: 'Intervall in Monaten (0 = keins)', type: 'number', value: String(t.months || 0) }, { id: 'h', label: 'Intervall in Flugstunden (nur Schirm, 0 = keins)', type: 'number', value: String(t.hours || 0) }, { id: 'l', label: 'Zuletzt erledigt', type: 'date', value: t.last || '' }, { id: 'rm', label: 'Zum Löschen hier „löschen“ eintragen' }], 'Speichern'); if (!o) return; setSet(() => { if (norm(o.rm) === 'loschen') it2.tasks = it2.tasks.filter((x) => x !== t); else { t.name = o.n || t.name; t.months = Math.max(0, Math.round(+o.m) || 0); t.hours = Math.max(0, +o.h || 0); t.last = o.l } }); gearRemind(); draw() }))
      $('#gadd', c).onclick = async () => { const o = await form('Neue Aufgabe', [{ id: 'n', label: 'Name (z. B. Leinen vermessen)' }, { id: 'm', label: 'Intervall in Monaten', type: 'number', value: '12' }, { id: 'l', label: 'Zuletzt erledigt', type: 'date', value: isoDay(Date.now()) }], 'Hinzufügen'); if (!o || !o.n) return; setSet(() => { it2.tasks.push({ id: 't' + Date.now(), name: o.n, months: Math.max(0, Math.round(+o.m) || 0), hours: 0, last: o.l }) }); gearRemind(); draw() }
      $('#ged', c).onclick = async () => { const o = await form('Ausrüstung bearbeiten', [{ id: 'name', label: 'Bezeichnung', value: it2.name }, { id: 'bought', label: 'Angeschafft am', type: 'date', value: it2.bought || '' }, { id: 'note', label: 'Notiz', value: it2.note || '' }], 'Speichern'); if (!o || !o.name) return; setSet(() => { it2.name = o.name; it2.bought = o.bought; it2.note = o.note }); gearRemind(); draw() }
      $('#gdl', c).onclick = async () => { if (!(await ask('„' + it2.name + '“ samt Wartungsplan löschen?', 'Löschen', true))) return; setSet((s) => { s.gear = (s.gear || []).filter((x) => x.id !== id) }); gearRemind(); m.remove(); render() }
    }
    draw()
  }
  function viewGear(v) {
    v.appendChild(el('<p class="dim" style="margin:4px 0 12px">Deine Ausrüstung mit Anschaffungsdatum und Wartungsplan. Die App erinnert dich 14 Tage vor und am Tag der Fälligkeit, auch wenn sie geschlossen ist. Fristen sind Voreinstellungen – bitte nach den Vorgaben des Herstellers anpassen.</p>'))
    const b = el('<button class="btn" style="width:100%;margin-bottom:12px">＋ Ausrüstung hinzufügen</button>'); b.onclick = gearAdd; v.appendChild(b)
    const al = gearAlerts()
    if (al.length) v.appendChild(el('<div class="card"><b>Fällig</b>' + al.map((x) => '<div class="dim" style="margin-top:4px"><span style="color:' + (x.state === 'over' ? 'var(--down)' : '#ffb703') + '">▲</span> ' + esc(x.it.name) + ': ' + esc(x.t.name) + ' – ' + x.txt + '</div>').join('') + '</div>'))
    if (!GEAR().length) { v.appendChild(el('<div class="empty">Noch nichts eingetragen.</div>')); return }
    for (const it of GEAR()) {
      const st = stateOf(it), nxt = (it.tasks || []).map((t) => ({ t, o: taskState(it, t) })).filter((x) => x.o.dueMs).sort((x, y) => x.o.dueMs - y.o.dueMs)[0]
      const r = el('<button class="mrow" style="width:100%;text-align:left"><i style="color:' + (st === 'over' ? 'var(--down)' : st === 'soon' ? '#ffb703' : 'var(--up)') + '">●</i><div style="flex:1"><b>' + esc(it.name) + '</b><div class="dim" style="font-size:13px">' + GEAR_TYPES[it.type] + (it.bought ? ' · seit ' + new Date(it.bought + 'T12:00:00').toLocaleDateString('de-DE', { month: '2-digit', year: 'numeric' }) : '') + (it.type === 'wing' ? ' · ' + num(gearHours(it), 0) + ' h' : '') + (nxt ? '<br>' + esc(nxt.t.name) + ' ' + dueTxt(it, nxt.t) : '') + '</div></div></button>')
      r.onclick = () => gearDetail(it.id); v.appendChild(r)
    }
  }

  const b64 = (txt) => btoa(unescape(encodeURIComponent(txt)))
  const share = (name, mime, b64s) => { if (window.Android && Android.shareFile) Android.shareFile(name, mime, b64s); else toast('Teilen geht nur in der Android-App') }
  const hmm = (ms) => new Date(ms).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })

  /** Flugbuch als PDF: alle Flüge chronologisch, je Jahr Summe und Übertrag, Unterschriftszeile */
  /** Flugprotokoll (eine Seite, PDF) für einen Flug */
  function flightPdf(r, fixes, a) {
    const s = a.summary, pl = PILOT(), i0 = s.takeoffIdx, i1 = s.landingIdx, n = i1 - i0 + 1, k = Math.max(1, Math.ceil(n / 400))
    const tr = [], vz = [], prof = []
    for (let i = i0; i <= i1; i += k) { tr.push([fixes[i].lat, fixes[i].lon]); vz.push(a.vario[i] || 0); prof.push([(fixes[i].t - fixes[i0].t) / 60000, fixes[i].alt]) }
    const we = (() => { try { return FBXC.wind(fixes, a.thermals) } catch (e) { return null } })()
    const facts = [['Datum', fmtDate(s.takeoffTimeMs)], ['Start', (r.site || 'Startplatz') + ' ' + hmm(s.takeoffTimeMs)], ['Landung', (r.landing || 'Landeplatz') + ' ' + hmm(s.landingTimeMs)], ['Dauer', hm(s.durationS) + ' h'], ['Schirm', r.glider || '–'], ['Starthöhe', Math.round(s.takeoffAlt) + ' m'], ['Max. Höhe', Math.round(s.maxAlt) + ' m'], ['Steigen gesamt', Math.round(s.totalClimb) + ' m'], ['Max. Steigen', '+' + num(s.maxClimb, 1) + ' m/s'], ['Max. Sinken', num(s.maxSink, 1) + ' m/s'], ['Strecke', num(s.trackLengthM / 1000, 1) + ' km'], ['Luftlinie', num(s.straightDistM / 1000, 1) + ' km'], ['Thermiken', s.thermalCount + ' (bestes +' + num(s.bestThermalClimb, 1) + ' m/s)'], ['Ø Geschwindigkeit', num(s.avgSpeedKmh, 0) + ' km/h'], ['Wind (geschätzt)', we ? FBXC.dirTxt(we.from) + ' ' + Math.round(we.kmh) + ' km/h' : '–'], ['Wetter am Start', r.wx ? FBXC.dirTxt(r.wx.wd) + ' ' + Math.round(r.wx.ws) + ' km/h, ' + Math.round(r.wx.t) + ' °C' : '–']]
    const pilot = []; if (pl.n) pilot.push(pl.n + (pl.l ? ' · Lizenz ' + [pl.lt, pl.l].filter(Boolean).join(' ') : '') + (pl.v ? ' · ' + pl.v : ''))
    if (pl.ins) pilot.push('Haftpflicht: ' + pl.ins + (pl.ip ? ' · Policen-Nr. ' + pl.ip : ''))
    return FBPDF.flight({ title: 'Flugprotokoll', sub: (r.site || 'Flug') + ' · ' + fmtDate(s.takeoffTimeMs) + (pl.n ? ' · ' + pl.n : ''), facts, track: tr, vario: vz, thermals: a.thermals.map((t) => [t.lat, t.lon]), start: tr[0], landing: tr[tr.length - 1], prof, pilot, notes: String(r.note || '').split(/\n/).filter(Boolean), foot: 'Erstellt mit Flugbuch ' + appVer() + ' · Auswertung aus GPS-Daten, ohne Gewähr' })
  }
  async function exportPdf(sharing) {
    if (!mem.length) return toast('Noch keine Flüge')
    const sets = SET(), pl = sets.pilot || {}
    let o = { n: pl.n || '', l: pl.l || '' }
    if (!o.n) { const q = await form('Flugbuch als PDF', [{ id: 'n', label: 'Name des Piloten (wird im Pilotenprofil gespeichert)', value: '' }, { id: 'l', label: 'Lizenz-Nr. (optional)', value: pl.l || '' }], 'Erzeugen'); if (!q) return; o = q; setSet((s) => { s.pilot = Object.assign({}, s.pilot || {}, q) }) }
    const asc = [...mem].sort((x, y) => x.summary.takeoffTimeMs - y.summary.takeoffTimeMs), rows = []
    let nr = 0, carry = 0, yr = null, ysum = 0
    const flush = () => { if (yr == null) return; rows.push({ cells: ['', 'Summe ' + yr, '', '', '', '', '', hm(ysum) + ' h', ''], bold: true, fill: true }); rows.push({ cells: ['', 'Übertrag gesamt', '', '', '', '', '', hm(carry) + ' h', ''], bold: true, fill: true }) }
    for (const r of asc) {
      const s = r.summary, y = new Date(s.takeoffTimeMs).getFullYear()
      if (y !== yr) { flush(); yr = y; ysum = 0 }
      nr++; ysum += s.durationS; carry += s.durationS
      rows.push({ cells: [String(nr), fmtDate(s.takeoffTimeMs), hmm(s.takeoffTimeMs), hmm(s.landingTimeMs), r.site || '', r.landing || '', r.glider || '', hm(s.durationS) + ' h', r.note || ''] })
    }
    flush()
    const pdf = FBPDF.table({ title: 'Flugbuch', sub: (o.n ? o.n + (o.l ? ' · Lizenz ' + o.l : '') + (pl.v ? ' · ' + pl.v : '') + ' · ' : '') + nr + ' Flüge · ' + hm(carry) + ' h · Stand ' + fmtDate(Date.now()), foot: 'Erstellt mit Flugbuch', sign: 'Unterschrift', rows,
      cols: [{ h: 'Nr.', w: 36, align: 'r' }, { h: 'Datum', w: 62 }, { h: 'Start', w: 38 }, { h: 'Landung', w: 44 }, { h: 'Startplatz', w: 150 }, { h: 'Landeplatz', w: 130 }, { h: 'Schirm', w: 110 }, { h: 'Dauer', w: 50, align: 'r' }, { h: 'Bemerkung', w: 162 }] })
    const name = 'Flugbuch-' + new Date().toISOString().slice(0, 10) + '.pdf', data = btoa(pdf)
    if (sharing) share(name, 'application/pdf', data)
    else if (window.Android && Android.saveFile) Android.saveFile(name, 'application/pdf', data)
    else { const a2 = document.createElement('a'); a2.href = 'data:application/pdf;base64,' + data; a2.download = name; a2.click() }
  }

  /** Flug ohne GPS von Hand eintragen oder bearbeiten */
  async function manualFlight() {
    const sites = [...new Set(mem.map((x) => x.site).filter(Boolean))], now = new Date()
    const o = await form('Flug von Hand eintragen', [
      { id: 'd', label: 'Datum', type: 'date', value: now.toISOString().slice(0, 10) }, { id: 't', label: 'Startzeit', type: 'time', value: '12:00' }, { id: 'm', label: 'Dauer in Minuten', type: 'number', value: '30' },
      { id: 'site', label: 'Startplatz', list: sites }, { id: 'landing', label: 'Landeplatz', list: [...new Set(mem.map((x) => x.landing).filter(Boolean))] }, { id: 'glider', label: 'Schirm', list: [...new Set(mem.map((x) => x.glider).filter(Boolean))] }, { id: 'note', label: 'Notiz' }], 'Eintragen')
    if (!o) return
    const t0 = new Date(o.d + 'T' + (o.t || '12:00')).getTime(), min = Math.round(+o.m)
    if (!isFinite(t0) || !(min > 0)) return toast('Datum, Zeit und Dauer angeben')
    const find = (n, key) => { if (!n) return null; const r = mem.find((x) => !x.manual && x[key === 'T' ? 'site' : 'landing'] === n); if (r) return key === 'T' ? [r.summary.takeoffLat, r.summary.takeoffLon] : [r.summary.landingLat, r.summary.landingLon]; const s = window.FBSites && FBSites.all().find((x) => x.t === key && x.n === n); return s ? [s.la, s.lo] : null }
    const ps = find(o.site, 'T') || [NaN, NaN], pl = find(o.landing, 'L') || ps
    const rec = { id: 'm' + t0, name: 'Handeintrag ' + o.d, manual: true, fixes: [], thermals: [], glides: [], soaring: [], site: o.site, landing: o.landing, glider: o.glider, note: o.note,
      summary: { takeoffTimeMs: t0, landingTimeMs: t0 + min * 60000, durationS: min * 60, trackLengthM: 0, straightDistM: 0, takeoffAlt: 0, landingAlt: 0, maxAlt: 0, minAlt: 0, maxClimb: 0, maxSink: 0, totalClimb: 0, thermalCount: 0, circlingShare: 0, soaringS: 0, avgSpeedKmh: 0, maxDistFromTakeoffM: 0, takeoffLat: ps[0], takeoffLon: ps[1], landingLat: pl[0], landingLon: pl[1], detectedTakeoff: false } }
    if (mem.some((r) => r.id === rec.id)) return toast('Zu dieser Zeit gibt es schon einen Flug')
    await save(rec); mem.push(rec); render(); toast('Flug eingetragen')
  }
  async function manualEdit(r) {
    const s = r.summary
    const o = await form('Handeintrag bearbeiten', [{ id: 'site', label: 'Startplatz', value: r.site || '' }, { id: 'landing', label: 'Landeplatz', value: r.landing || '' }, { id: 'glider', label: 'Schirm', value: r.glider || '' }, { id: 'm', label: 'Dauer in Minuten', type: 'number', value: String(Math.round(s.durationS / 60)) }, { id: 'note', label: 'Notiz', value: r.note || '' }], 'Speichern')
    if (!o) return
    r.site = o.site; r.landing = o.landing; r.glider = o.glider; r.note = o.note
    const min = Math.round(+o.m); if (min > 0) { s.durationS = min * 60; s.landingTimeMs = s.takeoffTimeMs + min * 60000 }
    await save(r); render(); toast('Gespeichert')
  }

  // ----- Vorflug-Check -----
  // Offizielle Checklisten der Gleitschirmschule (Kärtchen): Vorflugcheck beim Herrichten, 5-Punkte-Startcheck vor dem Start
  const CHECKS = [
    { k: 'vor', n: 'Vorflugcheck', sub: 'Während der Pilot den Schirm zum Start herrichtet', g: [
      ['1. Wetter', ['Wetterlage ok', 'Wind ok']],
      ['2. Leinen', ['entwirrt und laufen über der Kappe', 'Stabilisatoren frei', 'Steuerleinen frei']],
      ['3. Kappe', ['bogenförmig ausgelegt', 'Eintrittskante offen']],
      ['4. Rettungsgerät', ['Splinte gecheckt', 'Auslösegriff fest']]] },
    { k: 'start', n: '5-Punkte-Startcheck', sub: 'Direkt vor dem Start', g: [
      ['1. Pilot', ['Beingurte geschlossen', 'Frontgurt geschlossen', 'Karabiner geschlossen', 'Helm geschlossen']],
      ['2. Leinen', ['Tragegurte richtig aufgenommen', 'Beschleuniger eingehängt und freigängig', 'Steuerleinen frei', 'Fangleinen frei']],
      ['3. Kappe', ['bogenförmig ausgelegt', 'Eintrittskante offen']],
      ['4. Start- und Luftraum', ['frei']],
      ['5. Wind', ['ok']]] }
  ]
  const customCheck = () => (Array.isArray(SET().check) && SET().check.length ? SET().check : null)
  /** Kurze Systemprüfung nach dem Startcheck: zeigt, was für den Flug bereit ist, dann Start */
  function sysCheck(go) {
    const RO = jget('fb_rec', {}), rows = []
    const add = (ok, t, sub) => rows.push('<div class="row" style="gap:12px;padding:10px 0;border-bottom:1px solid #ffffff14;align-items:flex-start"><span style="font-size:1.3rem;color:' + (ok ? 'var(--up)' : '#ffb703') + '">' + (ok ? '✔' : '▲') + '</span><span><b>' + esc(t) + '</b><div class="dim" style="font-size:13px">' + esc(sub) + '</div></span></div>')
    const cd = cardData()
    add(!!cd, cd ? 'Notfallkarte bereit' : 'Keine Notfallkarte', cd ? cd.lines[0] + (cd.calls.length ? ' · ' + cd.calls.length + ' Kontakt' + (cd.calls.length > 1 ? 'e' : '') : ' · kein Notfallkontakt mit Telefon') : 'Unter Mehr › Pilot Notfallkontakt eintragen und in den Einstellungen die Notfallkarte einschalten')
    let an = 0; try { an = FBAir.status().n } catch (e) { /* egal */ }
    add(RO.airOn !== false && an > 0, RO.airOn === false ? 'Luftraumwarnung aus' : an > 0 ? 'Luftraumdaten geladen' : 'Keine Luftraumdaten', RO.airOn === false ? 'In den Einstellungen der Aufzeichnung einschalten' : an > 0 ? an + ' Lufträume im Speicher' : 'Unter Mehr › Lufträume Schlüssel eintragen und Gebiet laden')
    add(RO.snd !== false, RO.snd === false ? 'Vario-Töne aus' : 'Vario-Töne an', 'Lautstärke ' + (RO.vol || 80) + ' %')
    add(navigator.onLine !== false, navigator.onLine === false ? 'Kein Internet' : 'Internet vorhanden', 'Für Karten und fehlende Luftraumkacheln. Aufgezeichnet wird auch ohne.')
    rows.push('<div class="dim" style="font-size:13px;margin-top:10px">GPS wird nach dem Start gesucht: erst losfliegen, wenn oben „GPS ±“ steht.</div>')
    const m = el('<div class="modal" style="align-items:flex-start"><div class="card"><b style="font-size:1.15rem">Bereit zum Start?</b>' + rows.join('') + '<div class="row sp" style="margin-top:14px"><button class="btn ghost" id="scb">Zurück</button><button class="btn rstart" id="scg">● Starten</button></div></div></div>')
    document.body.appendChild(m)
    $('#scb', m).onclick = () => m.remove(); $('#scg', m).onclick = () => { m.remove(); go() }
  }
  function openCheck(then) {
    const lists = CHECKS.map((c) => ({ k: c.k, n: c.n, sub: c.sub, g: c.g }))
    if (customCheck()) lists.push({ k: 'own', n: 'Eigene Liste', sub: 'Von dir festgelegt', g: [['', customCheck()]] })
    let li = then ? 1 : 0; const dones = {}
    const m = el('<div class="modal" style="align-items:flex-start"><div class="card" id="ccard"></div></div>'); document.body.appendChild(m)
    const draw = () => {
      const c = $('#ccard', m), L = lists[li], done = dones[L.k] || (dones[L.k] = new Set())
      let n = 0, total = 0; for (const [, it] of L.g) total += it.length
      let h = ''
      for (const [t, it] of L.g) {
        if (t) h += '<div style="margin:14px 0 2px;font-weight:700;color:var(--amber,#ffb703)">' + esc(t) + '</div>'
        h += it.map((x) => { const id = n++; return '<label class="row" style="gap:12px;padding:9px 0;border-bottom:1px solid #ffffff14"><input type="checkbox" data-i="' + id + '"' + (done.has(id) ? ' checked' : '') + ' style="width:24px;height:24px;flex:none"><span style="' + (done.has(id) ? 'opacity:.5;text-decoration:line-through' : '') + '">' + esc(x) + '</span></label>' }).join('')
      }
      c.innerHTML = '<div class="row sp"><b style="font-size:1.15rem">' + esc(L.n) + '</b><span class="dim">' + done.size + ' / ' + total + '</span></div><div class="dim" style="font-size:13px;margin:2px 0 8px">' + esc(L.sub) + '</div><div class="chips" id="clt" style="margin:0 0 4px;padding:0;flex-wrap:wrap;overflow:visible"></div>' + h +
        '<div class="row sp" style="margin-top:12px"><button class="btn ghost" id="cedit">Eigene Liste</button><button class="btn" id="cok">' + (then ? (done.size === total ? 'Fertig – weiter' : 'Weiter ohne Haken') : 'Schließen') + '</button></div>'
      const ch = $('#clt', c); lists.forEach((x, i) => { const b = el('<button class="chip' + (i === li ? ' on' : '') + '">' + esc(x.n) + '</button>'); b.onclick = () => { li = i; draw() }; ch.appendChild(b) })
      c.querySelectorAll('input[type=checkbox]').forEach((x) => (x.onchange = () => { x.checked ? done.add(+x.dataset.i) : done.delete(+x.dataset.i); draw() }))
      $('#cok', c).onclick = () => { m.remove(); if (then) then() }
      $('#cedit', c).onclick = async () => { const o = await form('Eigene Check-Liste (Punkte mit ; trennen, leer = Liste entfernen)', [{ id: 'l', label: 'Punkte', value: (customCheck() || []).join('; ') }], 'Speichern'); if (!o) return; const l = o.l.split(';').map((x) => x.trim()).filter(Boolean); setSet((s) => { s.check = l }); m.remove(); openCheck(then) }
    }
    draw()
  }

  const appVer = () => { try { return (window.Android && Android.appVersion && Android.appVersion()) || (window.FB_CHANGES && FB_CHANGES[0].v) || '' } catch (e) { return '' } }
  function openChanges() {
    const m = el('<div class="modal" style="align-items:flex-start"><div class="card" id="chcard"></div></div>'); document.body.appendChild(m)
    const c = $('#chcard', m)
    c.innerHTML = '<div class="row sp"><b style="font-size:1.15rem">Flugbuch ' + esc(appVer()) + '</b><span class="dim">Was ist neu</span></div>' + (window.FB_CHANGES || []).map((x) => '<div style="margin-top:14px"><b>Version ' + esc(x.v) + '</b> <span class="dim">· ' + fmtDate(dayMs(x.d)) + '</span><ul style="margin:6px 0 0 18px;padding:0">' + x.t.map((t) => '<li style="margin:4px 0">' + esc(t) + '</li>').join('') + '</ul></div>').join('') + '<div class="row" style="margin-top:14px;justify-content:flex-end"><button class="btn" id="chok">Schließen</button></div>'
    $('#chok', c).onclick = () => m.remove()
  }
  function viewMore(v) {
    const sec = (t) => v.appendChild(el('<div class="dim" style="margin:18px 4px 8px;font-size:12px;letter-spacing:.06em;text-transform:uppercase">' + t + '</div>'))
    const row = (ic, t, sub, fn) => { const b = el('<button class="mrow"><i>' + ic + '</i><b>' + t + '</b><span>' + sub + '</span></button>'); b.onclick = fn; v.appendChild(b) }
    // Pilot ganz oben: Name, Lizenz und was bald fällig ist
    const P = PILOT(), pa = (() => { try { return pilotAlerts() } catch (e) { return [] } })()
    const pc = el('<button class="mrow" style="min-height:76px;border-color:#3da9fc66"><i style="width:48px;height:48px;font-size:1.5rem">👤</i><div style="flex:1;min-width:0"><b style="display:block;font-size:1.1rem">' + esc(P.n || 'Pilot anlegen') + '</b><div class="dim" style="font-size:.82rem;margin-top:2px">' + esc(P.n ? (P.l ? 'Lizenz ' + P.l : 'Pilotenprofil') + (pa.length ? ' · ' + pa.length + ' Termin' + (pa.length === 1 ? '' : 'e') + ' bald fällig' : '') : 'Name, Lizenz, Versicherung, Notfall') + '</div></div><span>›</span></button>')
    pc.onclick = () => { tab = 'pilot'; render() }; v.appendChild(pc)
    row('🛠', 'Ausrüstung und Wartung', gearSub(), () => { tab = 'gear'; render() })
    row('✔', 'Vorflug-Check', 'Checkliste vor dem Start', () => openCheck())
    sec('Flugbuch')
    row('✎', 'Flug von Hand eintragen', 'ohne GPS, z. B. ältere Flüge', manualFlight)
    row('⇩', 'Flüge importieren', 'IGC, GPX, ZIP oder Sicherung', pick)
    row('✈', 'Reisen', 'Flüge nach Reise sortiert', () => { tab = 'trips'; render() })
    row('▤', 'Flugbuch als PDF', 'speichern oder teilen', pdfChoice)
    sec('Plätze und Luftraum')
    row('⛰', 'Platzdatenbank', (window.FBSites && FBSites.count() ? FBSites.count() + ' Plätze' : 'Start- und Landeplätze laden'), () => { tab = 'sitedb'; render() })
    row('⚠', 'Lufträume', airSub(), openAir)
    sec('Sicherung')
    row('☁', 'Meine Touren und Sicherung', 'abgleichen, sichern, einlesen', () => openMT())
    sec('Über')
    row('ℹ', 'Version ' + appVer(), 'Was ist neu', openChanges)
    v.appendChild(el('<p class="dim" style="margin-top:22px;font-size:13px">Alle Flüge und Orte bleiben auf deinem Handy. Das Internet braucht die App nur für Karten, Gelände, Wetter, Platzdaten und – wenn du es startest – Meine Touren.</p>'))
  }
  function pdfChoice() {
    const m = el('<div class="modal"><div class="card"><b>Flugbuch als PDF</b><p class="dim" style="font-size:13px">Alle Flüge als Tabelle (DIN A4 quer) mit Unterschriftszeile.</p><div class="col" style="gap:8px;display:flex;flex-direction:column"><button class="btn" id="p1">Speichern oder drucken</button><button class="btn ghost" id="p2">Teilen (Mail, WhatsApp, Cloud …)</button><button class="btn ghost" id="p0">Abbrechen</button></div></div></div>')
    document.body.appendChild(m)
    $('#p1', m).onclick = () => { m.remove(); exportPdf(false) }; $('#p2', m).onclick = () => { m.remove(); exportPdf(true) }; $('#p0', m).onclick = () => m.remove()
  }

  // ---------- Lufträume (OpenAIP) ----------
  const airSub = () => { try { const st = FBAir.status(); return st.n ? st.n + ' Lufträume geladen' : FBAir.getKey() ? 'Daten laden' : 'Schlüssel eintragen' } catch (e) { return '' } }
  function openAir() {
    const m = el('<div class="modal"><div class="card"><b>Lufträume (OpenAIP)</b>' +
      '<div class="dim" style="font-size:13px;margin:6px 0">Die Daten kommen von openaip.net und brauchen einen kostenlosen Schlüssel: dort registrieren, anmelden, im Konto unter „API Clients“ einen Schlüssel erzeugen und hier eintragen.</div>' +
      '<label>OpenAIP-Schlüssel</label><input id="akey" type="text" autocapitalize="off" autocomplete="off" spellcheck="false" placeholder="(32 Zeichen)">' +
      '<div class="row" style="margin-top:8px"><button class="btn ghost sm" id="aksv">Schlüssel speichern</button></div>' +
      '<div id="ast" class="dim" style="margin:10px 0;font-size:13px"></div>' +
      '<label>Länder laden</label><div class="chips" id="ac"></div>' +
      '<div class="row" style="margin-top:8px"><button class="btn ghost sm" id="apos">Rund um meinen Standort laden</button></div>' +
      '<div id="aprog" class="dim" style="margin-top:8px;font-size:13px"></div>' +
      '<div class="dim" style="font-size:12px;margin-top:10px">Daten: OpenAIP, CC BY-NC 4.0, ohne Gewähr. Die Warnung ersetzt keine Flugvorbereitung und kein Luftraumgerät: Grenzen können veraltet oder ungenau sein, Höhen beruhen auf GPS (bei „AGL“-Grenzen auf der Höhe des ersten Aufzeichnungspunkts).</div>' +
      '<div class="row sp" style="margin-top:12px"><button class="btn ghost" id="adel" style="color:#ff5a5f">Daten löschen</button><button class="btn" id="aok">Fertig</button></div></div></div>')
    document.body.appendChild(m)
    $('#akey', m).value = FBAir.getKey()
    const stat = () => { const st = FBAir.status(), k = Object.keys(st.keys).map((x) => x.startsWith('c:') ? x.slice(2) : x.startsWith('t:') ? 'Kachel' : x); $('#ast', m).textContent = st.n ? st.n + ' Lufträume gespeichert (' + [...new Set(k)].join(', ') + ').' : 'Noch keine Lufträume gespeichert.'; $('#aprog', m).textContent = '' }
    stat()
    const ch = $('#ac', m)
    for (const [iso, nm] of FBAir.COUNTRIES) { const b = el('<button class="chip">' + nm + (FBAir.status().keys['c:' + iso] ? ' ✓' : '') + '</button>'); b.onclick = () => run(iso, b, nm); ch.appendChild(b) }
    let busy = false
    const run = async (iso, b, nm) => {
      if (busy) return; if (!FBAir.getKey()) { toast('Erst den Schlüssel eintragen'); return }
      busy = true
      try { const n = await FBAir.loadCountry(http, iso, (p, t) => ($('#aprog', m).textContent = nm + ': Seite ' + p + ' von ' + t + ' …')); toast(n + ' Lufträume geladen'); b.textContent = nm + ' ✓' } catch (e) { $('#aprog', m).textContent = 'Fehler: ' + e.message; busy = false; return }
      busy = false; stat()
    }
    $('#aksv', m).onclick = () => { FBAir.setKey($('#akey', m).value); toast(FBAir.getKey() ? 'Schlüssel gespeichert' : 'Schlüssel entfernt') }
    $('#apos', m).onclick = async () => {
      if (busy) return; FBAir.setKey($('#akey', m).value); if (!FBAir.getKey()) { toast('Erst den Schlüssel eintragen'); return }
      const h = SET().home, pos = myPos ? [myPos.la, myPos.lo] : h ? [h.lat, h.lon] : null
      if (!pos) { toast('Kein Standort bekannt – in der Platzdatenbank „Standort“ tippen oder ein Land laden'); return }
      busy = true
      try { const n = await FBAir.ensureAround(http, pos[0], pos[1], (p, t) => ($('#aprog', m).textContent = 'Seite ' + p + ' von ' + t + ' …')); toast(n + ' Lufträume geladen') } catch (e) { $('#aprog', m).textContent = 'Fehler: ' + e.message; busy = false; return }
      busy = false; stat()
    }
    $('#adel', m).onclick = async () => { if (!(await ask('Alle gespeicherten Lufträume löschen?', 'Löschen', true))) return; await FBAir.clear(); await FBAir.init(); stat() }
    $('#aok', m).onclick = () => { m.remove(); render() }
  }

  function viewStart(v) {
    const gal = gearAlerts()
    const live = recLive(), now = new Date(), yr = now.getFullYear()
    const can = window.Android && Android.recStart
    const hero = el('<div class="cockpit' + (live ? ' live' : '') + '"><div class="ck-t">' + (live ? 'Aufzeichnung läuft' : 'Bereit zum Fliegen') + '</div><div class="ck-s">' + (live ? 'Tippen für das Cockpit' : can ? 'GPS, Höhe und Vario – auch bei gesperrtem Bildschirm.' : 'Aufzeichnen geht in der Android-App.') + '</div>' +
      (can ? '<button class="go"><i></i>' + (live ? 'Zum Cockpit' : 'Flug aufzeichnen') + '</button>' : '') + '</div>')
    if (can) $('.go', hero).onclick = openRec
    v.appendChild(hero)
    if (gal.length) { const gc = el('<div class="card" style="border:1px solid #ffb70388"><b>🛠 Wartung fällig</b>' + gal.slice(0, 4).map((x) => '<div class="dim" style="margin-top:4px"><span style="color:' + (x.state === "over" ? "var(--down)" : "#ffb703") + '">▲</span> ' + esc(x.it.name) + ': ' + esc(x.t.name) + ' – ' + x.txt + '</div>').join('') + '</div>'); gc.onclick = () => { tab = 'gear'; render() }; v.appendChild(gc) }
    if (!mem.length) { v.appendChild(el('<div class="empty"><div class="big">Noch keine Flüge</div><p>Zeichne deinen ersten Flug auf oder importiere IGC- und GPX-Dateien über ⚙.</p></div>')); return }
    const ly = mem.filter((r) => new Date(r.summary.takeoffTimeMs).getFullYear() === yr)
    const P = FBCore.Stats.between(ly, 0, 9e15), A = FBCore.Stats.between(mem, 0, 9e15)
    v.appendChild(el('<div class="sec"><b>Saison ' + yr + '</b><a id="smore">Statistik ›</a></div>'))
    v.appendChild(el('<div class="tiles"><div class="tile"><b>' + P.flights + '</b><span>Flüge</span></div><div class="tile"><b>' + num(P.hours, 1) + '<small> h</small></b><span>Flugzeit</span></div><div class="tile"><b>' + num(P.trackKm, 0) + '<small> km</small></b><span>Strecke</span></div><div class="tile"><b>' + Math.round(P.maxAlt) + '<small> m</small></b><span>höchster Punkt</span></div></div>'))
    $('#smore', v).onclick = () => { tab = 'stats'; render() }
    const r0 = mem[0]
    v.appendChild(el('<div class="sec"><b>Letzter Flug</b><a id="fall">Flugbuch ›</a></div>'))
    $('#fall', v).onclick = () => { tab = 'flights'; render() }
    const big = el('<div class="lastf"><div class="lf-top"><div><div class="lf-t">' + esc(r0.site || 'Ohne Ort') + '</div><div class="dim">' + fmtDate(r0.summary.takeoffTimeMs) + ' · ' + fmtTime(r0.summary.takeoffTimeMs) + '</div></div><div class="lf-d">' + fmtDur(r0.summary.durationS) + '</div></div>' + spark(r0, 320, 70) + '<div class="lf-n"><span><b>' + num(r0.summary.trackLengthM / 1000, 1) + '</b> km</span><span><b>' + Math.round(r0.summary.maxAlt) + '</b> m max</span><span><b>+' + num(r0.summary.maxClimb, 1) + '</b> m/s</span><span><b>' + r0.summary.thermalCount + '</b> Thermiken</span></div></div>')
    big.onclick = () => openDetail(r0.id); v.appendChild(big)
    if (mem.length > 1) { v.appendChild(el('<div class="sec"><b>Davor</b></div>')); for (const r of mem.slice(1, 4)) v.appendChild(flightCard(r, false)) }
    const od = mem.filter((r) => { const d = new Date(r.summary.takeoffTimeMs); return d.getFullYear() < yr && d.getMonth() === now.getMonth() && Math.abs(d.getDate() - now.getDate()) <= 3 })
    if (od.length) { v.appendChild(el('<div class="sec"><b>An diesem Tag</b></div>')); for (const r of od.slice(0, 3)) v.appendChild(flightCard(r, false)) }
  }
  function pick() {
    const i = document.createElement('input'); i.type = 'file'; i.multiple = true
    i.onchange = async () => { const fs = []; for (const f of i.files) fs.push({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) }); if (fs.length) importFiles(fs) }
    i.click()
  }
  const chipRow = (items, cur2, cb) => { const d = el('<div class="chips"></div>'); for (const [k, l] of items) { const b = el('<button class="chip' + (String(k) === String(cur2) ? ' on' : '') + '">' + esc(l) + '</button>'); b.onclick = () => cb(k); d.appendChild(b) } return d }
  const sumLine = (s) => s.flights + ' Flug' + (s.flights === 1 ? '' : 'e') + ' · ' + num(s.hours, 1) + ' h · ' + num(s.km, 0) + ' km'

  function flightCard(r, swipe) {
    const s = r.summary, ar = areaName(r)
    const sub = [ar, r.glider, r.landing ? '→ ' + r.landing : ''].filter(Boolean).join(' · ')
    const c = el('<div class="card fl">' + (selMode ? '<span class="ck">' + (sel.has(r.id) ? '☑' : '☐') + '</span>' : '') + '<div class="fl-sp">' + spark(r, 64, 44) + '</div><div class="fl-m"><div class="fl-t">' + esc(r.site || 'Ohne Ort') + '</div><div class="dim sm2">' + fmtDate(s.takeoffTimeMs) + ' · ' + fmtTime(s.takeoffTimeMs) + '</div>' +
      '<div class="fl-n"><span><b>' + num(s.trackLengthM / 1000, 1) + '</b> km</span><span><b>' + Math.round(s.maxAlt) + '</b> m</span>' + (s.thermalCount ? '<span><b>' + s.thermalCount + '</b> Thermik' + (s.thermalCount === 1 ? '' : 'en') + '</span>' : '') + '</div>' + (sub ? '<div class="dim sm2 fl-x">' + esc(sub) + '</div>' : '') + '</div><div class="fl-d">' + fmtDur(s.durationS) + '</div></div>')
    c.onclick = () => { if (c._sw) { c._sw = false; return } if (selMode) { sel.has(r.id) ? sel.delete(r.id) : sel.add(r.id); render() } else openDetail(r.id) }
    if (!swipe || selMode) return c
    // Nach links wischen = löschen (mit Rückfrage)
    const w = el('<div class="swrap"><div class="swbg">Löschen</div></div>'); w.appendChild(c)
    let sx = 0, sy = 0, dx = 0, down = false, moved = false
    c.addEventListener('pointerdown', (e) => { sx = e.clientX; sy = e.clientY; dx = 0; down = true; moved = false; c.style.transition = 'none' })
    c.addEventListener('pointermove', (e) => {
      if (!down) return
      const x = e.clientX - sx, y = e.clientY - sy
      if (!moved && Math.abs(x) > 12 && Math.abs(x) > Math.abs(y) * 1.5) { moved = true; try { c.setPointerCapture(e.pointerId) } catch (er) { /* egal */ } }
      if (moved) { dx = Math.min(0, x); c.style.transform = 'translateX(' + dx + 'px)' }
    })
    const end = async () => {
      if (!down) return
      down = false; c.style.transition = ''
      if (moved) { c._sw = true; setTimeout(() => { c._sw = false }, 80) }
      if (moved && dx < -110) {
        c.style.transform = 'translateX(-100%)'
        if (await ask('Diesen Flug löschen? Beim Abgleich mit Meine Touren kommt er nicht zurück.', 'Löschen', true)) { await deleteFlights([r]); toast('Gelöscht'); render() } else c.style.transform = ''
      } else c.style.transform = ''
    }
    c.addEventListener('pointerup', end); c.addEventListener('pointercancel', end)
    return w
  }

  const hm = (sec) => { sec = Math.round(sec); return Math.floor(sec / 3600) + ':' + String(Math.floor(sec % 3600 / 60)).padStart(2, '0') }
  /** Logbuch wie im Papier-Flugbuch: laufende Nummer, Datum, Start, Landung, Schirm, Dauer – je Jahr mit Summe und Übertrag. */
  function logbook(v, list) {
    const asc = [...mem].sort((a, b) => a.summary.takeoffTimeMs - b.summary.takeoffTimeMs), nr = new Map(asc.map((r, i) => [r.id, i + 1]))
    const all = FBCore.Stats.between(mem, 0, 9e15), tot = mem.reduce((x, r) => x + r.summary.durationS, 0)
    v.appendChild(el('<div class="logtot"><div><b>' + all.flights + '</b><small>Flüge</small></div><div><b>' + hm(tot) + '</b><small>Stunden gesamt</small></div><div><b>' + num(all.trackKm, 0) + '</b><small>km</small></div></div>'))
    const years = [...new Set(list.map((r) => new Date(r.summary.takeoffTimeMs).getFullYear()))].sort((a, b) => b - a)
    for (const y of years) {
      const L = list.filter((r) => new Date(r.summary.takeoffTimeMs).getFullYear() === y).sort((a, b) => b.summary.takeoffTimeMs - a.summary.takeoffTimeMs)
      const sec = L.reduce((x, r) => x + r.summary.durationS, 0), upto = mem.filter((r) => new Date(r.summary.takeoffTimeMs).getFullYear() <= y)
      v.appendChild(el('<div class="gh"><b>' + y + '</b><span class="dim">' + L.length + ' Flüge · ' + hm(sec) + ' h</span></div>'))
      v.appendChild(el('<div class="lrow lhead"><span>Nr.</span><span>Datum</span><span>Dauer</span></div>'))
      for (const r of L) {
        const s = r.summary, d = new Date(s.takeoffTimeMs)
        const row = el('<div class="lrow' + (selMode && sel.has(r.id) ? ' sel' : '') + '"><span class="ln">' + (selMode ? (sel.has(r.id) ? '☑ ' : '☐ ') : '') + nr.get(r.id) + '</span><span class="ld">' + fmtDate(s.takeoffTimeMs) + ' ' + fmtTime(s.takeoffTimeMs) + '</span><span class="lt">' + hm(s.durationS) + '</span>' +
          '<span class="lp">' + esc(r.site || 'Start ?') + ' → ' + esc(r.landing || 'Landung ?') + '</span><span class="lg">' + esc(r.glider || '') + '</span></div>')
        row.onclick = () => { if (selMode) { sel.has(r.id) ? sel.delete(r.id) : sel.add(r.id); render() } else openDetail(r.id) }
        v.appendChild(row)
      }
      v.appendChild(el('<div class="lsum"><span>Summe ' + y + '</span><b>' + hm(sec) + ' h</b></div><div class="lsum"><span>Übertrag gesamt bis ' + y + '</span><b>' + hm(upto.reduce((x, r) => x + r.summary.durationS, 0)) + ' h · ' + upto.length + ' Flüge</b></div>'))
    }
  }
  function viewFlights(v) {
    if (!mem.length) { v.innerHTML = '<div class="empty"><div class="big">Noch keine Flüge</div><p>Mit „＋ Import“ IGC- oder GPX-Dateien (auch ZIP) laden, mit ☁ von Meine Touren holen – oder eine Datei aus dem Dateimanager mit Flugbuch öffnen.</p></div>'; return }
    const inp = el('<input type="search" placeholder="Suchen: Ort, Gebiet, Schirm, Notiz" value="' + esc(search) + '">')
    inp.oninput = () => { search = inp.value; const pos = inp.selectionStart; render(); const n = $('#view input'); if (n) { n.focus(); n.setSelectionRange(pos, pos) } }
    v.appendChild(inp)
    v.appendChild(chipRow([['log', 'Logbuch'], ['none', 'Liste'], ['day', 'Tag'], ['site', 'Ort'], ['area', 'Gebiet'], ['trip', 'Reise']], listGroup, (k) => { listGroup = k; render() }))
    const q = search.trim().toLowerCase()
    const list = q ? mem.filter((r) => (r.site + ' ' + areaName(r) + ' ' + r.glider + ' ' + r.note + ' ' + r.name).toLowerCase().includes(q)) : mem
    if (!list.length) { v.appendChild(el('<div class="empty">Nichts gefunden.</div>')); return }
    if (listGroup === 'log') logbook(v, list)
    else for (const g of FBGroups.group(list, listGroup, ctx())) {
      if (g.title) v.appendChild(el('<div class="gh"><b>' + esc(g.title) + '</b><span class="dim">' + sumLine(g.sum) + '</span></div>'))
      for (const r of g.items) v.appendChild(flightCard(r, true))
    }
    if (selMode) {
      const bar = el('<div class="selbar"><span>' + sel.size + ' gewählt</span><button class="btn ghost sm" id="sall">Alle</button><button class="btn ghost sm" id="sset">Ort/Gebiet</button><button class="btn sm" id="sdel" style="background:var(--down);color:#fff">Löschen</button></div>')
      $('#app').insertBefore(bar, $('#tabs'))
      $('#sall').onclick = () => { list.forEach((r) => sel.add(r.id)); render() }
      $('#sset').onclick = async () => {
        if (!sel.size) return toast('Erst Flüge auswählen')
        const sites = [...new Set(mem.map((x) => x.site).filter(Boolean))]
        const o = await form(sel.size + ' Flüge ändern', [{ id: 'site', label: 'Startplatz (leer = nicht ändern)', list: sites }, { id: 'landing', label: 'Landeplatz (leer = nicht ändern)', list: [...new Set(mem.map((x) => x.landing).filter(Boolean))] }, { id: 'glider', label: 'Schirm (leer = nicht ändern)', list: [...new Set(mem.map((x) => x.glider).filter(Boolean))] }, { id: 'area', label: 'Fluggebiet des Startplatzes (leer = nicht ändern)', list: [...new Set(Object.values(SET().areas || {}))] }], 'Übernehmen')
        if (!o) return
        for (const r of mem.filter((x) => sel.has(x.id))) { if (o.site) r.site = o.site; if (o.glider) r.glider = o.glider; if (o.landing) r.landing = o.landing; if (o.area && (r.site || o.site)) setAreaForSite(r.site, o.area); await save(r) }
        toast('Geändert'); sel.clear(); render()
      }
      $('#sdel').onclick = async () => {
        if (!sel.size) return toast('Erst Flüge auswählen')
        if (!(await ask(sel.size + ' Flug' + (sel.size === 1 ? '' : 'e') + ' löschen? Beim Abgleich mit Meine Touren kommen sie nicht zurück.', 'Löschen', true))) return
        await deleteFlights(mem.filter((r) => sel.has(r.id))); sel.clear(); selMode = false; toast('Gelöscht'); render()
      }
    }
  }

  // ----- Reisen -----
  function viewTrips(v) {
    if (!mem.length) { v.innerHTML = '<div class="empty">Noch keine Flüge.</div>'; return }
    const c = ctx(), homes = FBGroups.home(mem, c.home)
    const hb = el('<div class="card"><b>Heimat</b><div class="dim" style="margin:4px 0 8px">' + (c.home ? 'Startplatz ' + esc(c.home.name) : homes.length ? 'automatisch erkannt (Gebiet mit den meisten Flügen)' : 'noch nicht erkannt – Reisen werden erst erkannt, wenn die Heimat bekannt ist') + '. Flüge mehr als 60 km davon entfernt bilden eine Reise.</div><div class="row"><button class="btn ghost sm" id="hset">Heimat wählen</button><button class="btn sm" id="tadd">+ Zeitraum anlegen</button></div></div>')
    v.appendChild(hb)
    $('#hset', hb).onclick = async () => {
      const sites = [...new Set(mem.map((x) => x.site).filter(Boolean))]
      const o = await form('Heimat-Startplatz', [{ id: 'n', label: 'Startplatz (leer = automatisch erkennen)', value: c.home ? c.home.name : '', list: sites }])
      if (!o) return
      const l = mem.filter((x) => x.site === o.n)
      setSet((s) => { if (o.n && l.length) s.home = { name: o.n, lat: l.reduce((a, x) => a + x.summary.takeoffLat, 0) / l.length, lon: l.reduce((a, x) => a + x.summary.takeoffLon, 0) / l.length }; else delete s.home })
      if (o.n && !l.length) toast('Diesen Startplatz gibt es bei keinem Flug'); render()
    }
    $('#tadd', hb).onclick = async () => {
      const today = new Date().toISOString().slice(0, 10)
      const o = await form('Zeitraum / Urlaub', [{ id: 'name', label: 'Name (z. B. Urlaub Bassano 2026)' }, { id: 'from', label: 'Von', type: 'date', value: today }, { id: 'to', label: 'Bis', type: 'date', value: today }], 'Anlegen')
      if (!o || !o.name || !o.from || !o.to) return
      const f = new Date(o.from + 'T00:00:00').getTime(), t = new Date(o.to + 'T00:00:00').getTime()
      if (!(t >= f)) return toast('„Bis“ liegt vor „Von“')
      setSet((s) => { s.trips = (s.trips || []).concat({ id: 'm' + Date.now(), name: o.name, from: f, to: t }) }); render()
    }
    const tl = FBGroups.trips(mem, c)
    if (!tl.length) v.appendChild(el('<div class="empty">Keine Reisen erkannt. Mit „+ Zeitraum anlegen“ kannst du einen Urlaub selbst festlegen.</div>'))
    for (const t of tl) {
      const ar = FBGroups.tripArea(t, c.areas, c.cells), title = FBGroups.tripTitle(t, ar), open = openTrip === t.id
      const card = el('<div class="card"><div class="row sp"><b>' + esc(title) + '</b><span class="dim">' + (t.auto ? 'erkannt' : 'eigen') + '</span></div><div class="dim">' + FBGroups.range(t.first, t.last) + (t.auto ? '' : '') + '</div><div class="dim">' + sumLine(t.sum) + (t.days ? ' · ' + t.days + ' Flugtage' : '') + '</div></div>')
      card.onclick = () => { openTrip = open ? null : t.id; render() }
      if (open) {
        const acts = el('<div class="row" style="margin:8px 0"><button class="btn ghost sm" id="trn">Umbenennen</button><button class="btn ghost sm" id="trd" style="color:#ff5a5f">' + (t.auto ? 'Ausblenden' : 'Entfernen') + '</button></div>')
        acts.onclick = (e) => e.stopPropagation()
        card.appendChild(acts)
        $('#trn', acts).onclick = async () => { const o = await form('Reise umbenennen', [{ id: 'n', label: 'Name (leer = automatisch)', value: t.name }]); if (!o) return; setSet((s) => { if (t.auto) { s.tripNames = s.tripNames || {}; o.n ? (s.tripNames[t.id] = o.n) : delete s.tripNames[t.id] } else { const d = (s.trips || []).find((x) => x.id === t.id); if (d && o.n) d.name = o.n } }); render() }
        $('#trd', acts).onclick = async () => { if (!(await ask(t.auto ? 'Diese erkannte Reise ausblenden? Die Flüge bleiben erhalten.' : 'Diesen Zeitraum entfernen? Die Flüge bleiben erhalten.', t.auto ? 'Ausblenden' : 'Entfernen', true))) return; setSet((s) => { if (t.auto) { s.hidden = s.hidden || {}; s.hidden[t.id] = 1 } else s.trips = (s.trips || []).filter((x) => x.id !== t.id) }); render() }
        for (const r of t.items) { const f = flightCard(r); f.style.background = 'var(--card2)'; f.onclick = (e) => { e.stopPropagation(); openDetail(r.id) }; card.appendChild(f) }
      }
      v.appendChild(card)
    }
  }

  // ----- Statistik -----
  const kv = (b, s) => '<div class="kv"><b>' + b + '</b><span>' + s + '</span></div>'
  function totals(list) {
    const P = FBCore.Stats.between(list, 0, 9e15)
    return '<div class="grid">' + kv(P.flights, 'Flüge') + kv(num(P.hours, 1) + ' h', 'Flugzeit') + kv(num(P.trackKm, 0) + ' km', 'Strecke') + kv(Math.round(P.maxAlt) + ' m', 'höchster Punkt') +
      kv(Math.round(P.maxGain) + ' m', 'größter Höhengewinn ab Start') + kv('+' + num(P.bestClimb, 1) + ' m/s', 'bestes Steigen') + kv(num(P.longestMin, 0) + ' min', 'längster Flug') + kv(P.thermals, 'Thermiken') + '</div>'
  }
  function viewStats(v) {
    if (!mem.length) { v.innerHTML = '<div class="empty">Noch keine Daten.</div>'; return }
    const c = ctx(), tl = FBGroups.trips(mem, c)
    const years = [...new Set(mem.map((r) => new Date(r.summary.takeoffTimeMs).getFullYear()))].sort((a, b) => b - a)
    let list = mem
    if (statFilter.startsWith('y:')) list = mem.filter((r) => new Date(r.summary.takeoffTimeMs).getFullYear() === +statFilter.slice(2))
    else if (statFilter.startsWith('t:')) { const t = tl.find((x) => x.id === statFilter.slice(2)); list = t ? t.items : [] ; if (!t) statFilter = 'all' }
    v.appendChild(chipRow([['all', 'Alle'], ...years.map((y) => ['y:' + y, y])], statFilter, (k) => { statFilter = k; render() }))
    if (tl.length) v.appendChild(chipRow(tl.slice(0, 8).map((t) => ['t:' + t.id, FBGroups.tripTitle(t, FBGroups.tripArea(t, c.areas, c.cells))]), statFilter, (k) => { statFilter = k; render() }))
    v.appendChild(el('<div>' + totals(list) + '</div>'))
    {
      const mo = FBCore.Stats.byMonth(list); const now0 = new Date(), ms = []
      for (let i = 11; i >= 0; i--) { const d = new Date(now0.getFullYear(), now0.getMonth() - i, 1), k = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'), f = mo.find((x) => x.key === k); ms.push({ k, l: d.toLocaleDateString('de-DE', { month: 'short' }), h: f ? f.hours : 0, n: f ? f.flights : 0 }) }
      const mx = Math.max(0.1, ...ms.map((x) => x.h))
      if (ms.some((x) => x.h > 0)) v.appendChild(el('<div class="card"><b>Flugstunden pro Monat</b><div style="display:flex;align-items:flex-end;gap:4px;height:110px;margin-top:10px">' + ms.map((x) => '<div style="flex:1;text-align:center"><div style="height:' + Math.round(x.h / mx * 80) + 'px;min-height:' + (x.h > 0 ? 3 : 0) + 'px;background:var(--acc);border-radius:4px 4px 0 0"></div><div class="dim" style="font-size:10px;margin-top:3px">' + x.l + '</div><div style="font-size:10px">' + (x.h > 0 ? num(x.h, 1) : '') + '</div></div>').join('') + '</div><div class="dim" style="font-size:12px;margin-top:6px">letzte 12 Monate, Stunden</div></div>'))
    }
    v.appendChild(el('<div style="height:12px"></div>'))
    v.appendChild(chipRow([['year', 'Jahr'], ['month', 'Monat'], ['day', 'Tag'], ['site', 'Ort'], ['area', 'Gebiet'], ['trip', 'Reise'], ['glider', 'Schirm']], statGroup, (k) => { statGroup = k; render() }))
    let rows
    if (['day', 'site', 'area', 'trip'].includes(statGroup)) rows = FBGroups.group(list, statGroup, c).map((g) => ({ key: g.title, flights: g.sum.flights, hours: g.sum.hours, trackKm: g.sum.km, maxAlt: g.sum.maxAlt }))
    else rows = { year: FBCore.Stats.byYear, month: (l) => FBCore.Stats.byMonth(l).reverse(), glider: FBCore.Stats.byGlider }[statGroup](list)
    const maxH = Math.max(0.01, ...rows.map((r) => r.hours))
    let h = '<div class="card"><table><tr><th></th><th>Flüge</th><th>Std</th><th>km</th><th>max m</th></tr>'
    for (const r of rows) h += '<tr><td>' + esc(r.key) + '<div class="bar" style="width:' + Math.round(r.hours / maxH * 100) + '%;opacity:.6;margin-top:3px"></div></td><td>' + r.flights + '</td><td>' + num(r.hours, 1) + '</td><td>' + num(r.trackKm, 0) + '</td><td>' + Math.round(r.maxAlt) + '</td></tr>'
    v.appendChild(el(h + '</table></div>'))
    const best = (f, fmt, title) => { const r = [...list].sort((a, b) => f(b.summary) - f(a.summary))[0]; return r ? '<tr><td>' + title + '</td><td>' + fmt(f(r.summary)) + '</td><td>' + fmtDate(r.summary.takeoffTimeMs) + '</td></tr>' : '' }
    v.appendChild(el('<div class="card"><b>Bestwerte</b><table>' + best((s) => s.durationS, fmtDur, 'Längster Flug') + best((s) => s.maxAlt, (x) => Math.round(x) + ' m', 'Höchster Punkt') + best((s) => s.maxClimb, (x) => '+' + num(x, 1) + ' m/s', 'Bestes Steigen') + best((s) => s.trackLengthM, km, 'Längste Strecke') + best((s) => s.maxDistFromTakeoffM, km, 'Weiteste Entfernung vom Start') + '</table></div>'))
  }


  // ----- Karte der Start- und Landeplätze (Platzdatenbank) -----
  let myPos = null, dbShow = 'both', dbView = null, windL = null
  const DEG = { N: 0, NO: 45, O: 90, SO: 135, S: 180, SW: 225, W: 270, NW: 315, NE: 45, E: 90, SE: 135 }
  const angD = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d }
  const dirTxt = (deg) => ['N', 'NO', 'O', 'SO', 'S', 'SW', 'W', 'NW'][Math.round(deg / 45) % 8]
  window.nativeLoc = (la, lo, acc) => {
    if (la == null) { toast('Standort nicht verfügbar – GPS an und Freigabe erteilt?'); return }
    myPos = { la, lo, acc }
    if (placeMode === 'find' && tab === 'places') { render(); return }
    if (dbView && dbView.map) { dbView.map.setView(la, lo, Math.max(dbView.map.getZoom(), 11)); dbView.refresh() }
  }
  /** Aktuelle Bedingungen (Open-Meteo) für einen Platz holen und beurteilen. */
  async function conditions(site) {
    const url = 'https://api.open-meteo.com/v1/forecast?latitude=' + site.la + '&longitude=' + site.lo + '&current=temperature_2m,cloud_cover,precipitation,wind_speed_10m,wind_direction_10m,wind_gusts_10m&wind_speed_unit=kmh&timezone=auto'
    const r = await http({ url, method: 'GET', headers: { Accept: 'application/json' } })
    if (r.status !== 200) throw new Error('Wetterdienst: HTTP ' + r.status)
    const c = JSON.parse(r.body).current; if (!c) throw new Error('keine Wetterdaten')
    const w = c.wind_speed_10m, g = c.wind_gusts_10m, dir = c.wind_direction_10m
    let tone = 'ok', hints = []
    if (g >= 35 || w >= 28) { tone = 'bad'; hints.push('Wind/Böen zu stark') } else if (g >= 28 || w >= 22) { tone = 'warn'; hints.push('Wind frisch, Böen beachten') }
    if (c.precipitation > 0.1) { tone = 'bad'; hints.push('Niederschlag') }
    if (site.t === 'T' && site.h && w >= 4) {
      const best = Math.min(...site.h.split(/[,\s]+/).filter((x) => x in DEG).map((x) => angD(DEG[x], dir)))
      if (isFinite(best)) { if (best > 90) { tone = 'bad'; hints.push('Wind kommt aus ' + dirTxt(dir) + ' – nicht aus der Startrichtung') } else if (best > 45) { if (tone === 'ok') tone = 'warn'; hints.push('Wind schräg zur Startrichtung') } else hints.push('Wind passt zur Startrichtung') }
    }
    if (w < 4 && site.t === 'T') hints.push('kaum Wind')
    return { c, tone, hints }
  }

  /** Tagesverlauf für Start, Flug und Landung (nächste Stunden). */
  async function forecastPanel(site, box) {
    box.innerHTML = '<div class="dim">Prognose wird geladen …</div>'
    try {
      const get1 = async (la, lo, plain) => { const r = await http({ url: FBWeather.url(la, lo, plain), method: 'GET', headers: { Accept: 'application/json' } }); if (r.status !== 200) throw new Error('Wetterdienst: HTTP ' + r.status); return JSON.parse(r.body) }
      const usable = (j) => j && j.hourly && j.hourly.wind_speed_10m && j.hourly.wind_speed_10m.some((x) => x != null)
      const get = async (la, lo) => { if (FBWeather.inD2(la, lo)) { try { const j = await get1(la, lo, false); if (usable(j)) { j._d2 = true; return j } } catch (e) { /* dann Standardmodell */ } } return get1(la, lo, true) }
      let landing = null, ldata = null
      if (site.t === 'T') {
        let bd = 8000
        for (const x of FBSites.all()) { if (x.t !== 'L' || Math.abs(x.la - site.la) > 0.1) continue; const d = FBSites.dist(site.la, site.lo, x.la, x.lo); if (d < bd) { bd = d; landing = x } }
      }
      const data = await get(site.la, site.lo)
      if (landing) { try { ldata = await get(landing.la, landing.lo) } catch (e) { ldata = null } }
      const A = FBWeather.assess(site, data, ldata), dot = (t) => '<i class="dt ' + t + '"></i>'
      let h = '<div class="cond-h" style="border-color:var(--acc)"><span>Tagesverlauf</span><span class="dim">' + (A.best ? 'Beste Zeit ' + A.best.from + '–' + A.best.to + ' Uhr' + (A.best.ok ? '' : ' (mit Vorsicht)') : 'kein gutes Fenster') + '</span></div>'
      h += '<table class="fc"><tr><th>Uhr</th><th>Himmel</th><th>Start</th><th>Flug (' + A.level + ' hPa)</th><th>Landung</th></tr>'
      for (const r of A.rows) {
        h += '<tr><td><b>' + r.hour + '</b></td><td style="white-space:nowrap">' + FBWeather.sky(r.cloud, r.rain) + ' ' + Math.round(r.temp) + '°' + (r.rain > 0.2 ? '<br><small>' + num(r.rain, 1) + ' mm</small>' : '') + '</td><td>' + dot(r.start) + Math.round(r.w) + '/' + Math.round(r.g) + ' ' + FBWeather.dirTxt(r.dir) + '</td><td>' + dot(r.flight) + Math.round(r.ws) + ' km/h' + (r.blh != null ? ' · ' + Math.round(r.blh / 100) * 100 + ' m' : '') + '</td><td>' + dot(r.land) + Math.round(r.lw) + '/' + Math.round(r.lg) + '</td></tr>'
      }
      h += '</table><div class="dim" style="font-size:11px;margin-top:6px">Start: Bodenwind/Böen km/h und Richtung · Flug: Wind in etwa 400 m über dem Start, Grenzschichthöhe als Thermik-Anhalt · Landung: ' + (landing ? 'Wind am Landeplatz „' + esc(landing.n) + '“' : 'Wind am Platz') + '. Modell: ' + (data._d2 ? 'ICON-D2 (Deutscher Wetterdienst, 2-km-Raster, stündlich aktualisiert)' : 'Standardmodell von Open-Meteo (gröber, ca. 10 km)') + '. Prognosen sind unsicher; Höhenwind, Thermik und Lage vor Ort immer selbst prüfen.</div>'
      box.innerHTML = h
    } catch (e) { box.innerHTML = '<div class="dim">Prognose nicht verfügbar: ' + esc(e.message) + '</div>' }
  }

  function viewDbMap(v) {
    if (!FBSites.count()) {
      v.appendChild(el('<div class="empty"><div class="big">Keine Platzdatenbank geladen</div><p>Lade die Start- und Landeplätze einmalig herunter, dann erscheinen sie hier auf der Karte.</p></div>'))
      const b = el('<button class="btn" style="width:100%">Platzdatenbank laden</button>'); b.onclick = () => { tab = 'sitedb'; render() }; v.appendChild(b); return
    }
    v.appendChild(chipRow([['both', 'Start und Landung'], ['T', 'Nur Starts'], ['L', 'Nur Landungen']], dbShow, (k) => { dbShow = k; render() }))
    const fl0 = favs().filter((f) => f.la != null)
    const favRow = fl0.length ? el('<div class="chips"></div>') : null
    if (favRow) v.appendChild(favRow)
    const wrap = el('<div class="mapwrap"></div>'), cv = el('<canvas class="map"></canvas>'); wrap.appendChild(cv)
    const loc = el('<button class="locbtn" aria-label="Mein Standort"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/></svg></button>'); wrap.appendChild(loc)
    v.appendChild(wrap)
    const info = el('<div class="card dim" style="margin-top:10px">Platz antippen für Richtung und aktuelle Bedingungen.</div>'); v.appendChild(info)
    let sel = null
    const vis = () => {
      const bd = m.bounds(), out = []
      for (const x of FBSites.all()) {
        if (dbShow !== 'both' && x.t !== dbShow) continue
        if (x.la < bd[0] || x.la > bd[1] || x.lo < bd[2] || x.lo > bd[3]) continue
        out.push(x); if (out.length > 2500) break
      }
      return out
    }
    const m = new TileMap(cv, (c2, map) => {
      const list = vis(), z = map.getZoom(), big = z >= 10
      for (const x of list) {
        const p = map.project(x.la, x.lo), on = sel === x
        c2.lineWidth = on ? 3 : 1.5; c2.strokeStyle = on ? '#ffb703' : '#fff'; c2.fillStyle = x.t === 'T' ? '#ff7a45' : '#46d39a'
        const r = big ? 7 : 3.5
        c2.beginPath()
        if (x.t === 'T') { c2.moveTo(p[0], p[1] - r); c2.lineTo(p[0] + r, p[1] + r * .8); c2.lineTo(p[0] - r, p[1] + r * .8); c2.closePath() } else c2.rect(p[0] - r * .8, p[1] - r * .8, r * 1.6, r * 1.6)
        c2.fill(); if (big || on) c2.stroke()
      }
      if (z >= 11 && list.length <= 60) { c2.fillStyle = '#e6eef8'; c2.font = '11px sans-serif'; c2.textAlign = 'center'; for (const x of list) { const p = map.project(x.la, x.lo); c2.fillText(x.n, p[0], p[1] - 11) } }
      if (myPos) {
        const p = map.project(myPos.la, myPos.lo)
        c2.fillStyle = '#3da9fc33'; c2.beginPath(); c2.arc(p[0], p[1], 16, 0, 7); c2.fill()
        c2.fillStyle = '#3da9fc'; c2.strokeStyle = '#fff'; c2.lineWidth = 3; c2.beginPath(); c2.arc(p[0], p[1], 7, 0, 7); c2.fill(); c2.stroke()
      }
    })
    dbView = { map: m, refresh: () => m.draw() }
    if (favRow) for (const f of fl0) {
      const b = el('<button class="chip">★ ' + esc(f.n) + '</button>')
      b.onclick = () => { if (dbShow !== 'both') { dbShow = 'both'; sel = null }; m.flyTo(f.la, f.lo, 13, () => { const p = m.project(f.la, f.lo); m.onTap(p[0], p[1]) }) }
      favRow.appendChild(b)
    }
    m.onTap = async (x, y) => {
      let hit = null, bd = 28
      for (const q of vis()) { const p = m.project(q.la, q.lo), d = Math.hypot(p[0] - x, p[1] - y); if (d < bd) { bd = d; hit = q } }
      sel = hit; m.draw()
      if (!hit) {
        info.className = 'card dim'; info.textContent = 'Platz antippen für Richtung und aktuelle Bedingungen.'
        const w = windL && windL.isOn() ? windL.at(x, y) : null
        if (w) info.textContent = 'Wind hier (' + ({ '10m': 'Boden', 850: '1500 m', 700: '3000 m' }[windL.getLevel()] || '') + '): aus ' + dirTxt(w.dir) + ' · ' + Math.round(w.speed) + ' km/h · ' + FBWind.label(w.time) + ' Uhr'
        return
      }
      const dist = myPos ? FBSites.dist(myPos.la, myPos.lo, hit.la, hit.lo) : null
      info.className = 'card'
      info.innerHTML = '<div class="row sp"><b style="font-size:1.1rem">' + esc(hit.n) + '</b><span class="chip on" style="min-height:0;padding:3px 10px">' + (hit.t === 'T' ? 'Startplatz' : 'Landeplatz') + '</span></div><div class="dim" style="margin:4px 0">' + (hit.h ? 'Startrichtung ' + esc(hit.h) : hit.t === 'T' ? 'Startrichtung unbekannt' : '') + (dist != null ? (hit.h || hit.t === 'T' ? ' · ' : '') + (dist < 1000 ? Math.round(dist) + ' m' : num(dist / 1000, 1) + ' km') + ' entfernt' : '') + '</div><div id="cond" class="dim">Bedingungen werden geladen …</div>'
      siteInfoBox(info, hit)
      try {
        const o = await conditions(hit); if (sel !== hit) return
        const c = o.c, cl = { ok: 'var(--up)', warn: '#ffb703', bad: 'var(--down)' }[o.tone]
        $('#cond', info).innerHTML = '<div class="cond-h" style="border-color:' + cl + '"><span style="color:' + cl + '">● ' + ({ ok: 'Bedingungen gut', warn: 'Vorsicht', bad: 'Ungünstig' }[o.tone]) + '</span><span class="dim">jetzt</span></div><div class="tiles" style="grid-template-columns:repeat(3,1fr);margin-top:8px"><div class="tile"><b>' + Math.round(c.wind_speed_10m) + '<small> km/h</small></b><span>Wind aus ' + dirTxt(c.wind_direction_10m) + '</span></div><div class="tile"><b>' + Math.round(c.wind_gusts_10m) + '<small> km/h</small></b><span>Böen</span></div><div class="tile"><b>' + Math.round(c.temperature_2m) + '<small> °C</small></b><span>' + FBWeather.sky(c.cloud_cover, c.precipitation) + ' ' + Math.round(c.cloud_cover) + ' % Wolken' + (c.precipitation > 0.1 ? ' · Regen ' + num(c.precipitation, 1) + ' mm' : '') + '</span></div></div><div style="margin-top:8px">' + o.hints.map(esc).join(' · ') + '</div><div class="dim" style="font-size:11px;margin-top:8px">Bodenwind laut Wettermodell (Open-Meteo) am Platz. Keine Flugfreigabe: Höhenwind, Thermik und die Lage vor Ort selbst beurteilen.</div><button class="btn ghost" id="fcb" style="width:100%;margin-top:10px">Tagesverlauf: Start · Flug · Landung</button><div id="fcbox" style="margin-top:10px"></div>'
        $('#fcb', info).onclick = () => { $('#fcb', info).hidden = true; forecastPanel(hit, $('#fcbox', info)) }
      } catch (e) { const cd = $('#cond', info); if (cd) cd.textContent = 'Bedingungen nicht verfügbar: ' + e.message }
    }
    loc.onclick = () => { if (window.Android && Android.locate) { toast('Standort wird bestimmt …'); Android.locate() } else if (navigator.geolocation) navigator.geolocation.getCurrentPosition((p) => window.nativeLoc(p.coords.latitude, p.coords.longitude, p.coords.accuracy), () => window.nativeLoc(null), { enableHighAccuracy: true, timeout: 15000 }); else toast('Standort nicht verfügbar') }
    const zb = el('<div class="row" style="margin-top:8px"></div>'); const a = el('<button class="btn ghost sm">＋</button>'), b = el('<button class="btn ghost sm">－</button>')
    const sb2 = el('<button class="btn ghost sm">' + (m.getStyle() === 'sat' ? 'Karte' : 'Satellit') + '</button>'); sb2.onclick = () => { m.setStyle(m.getStyle() === 'sat' ? 'map' : 'sat'); sb2.textContent = m.getStyle() === 'sat' ? 'Karte' : 'Satellit' }
    a.onclick = () => m.zoom(1); b.onclick = () => m.zoom(-1)
    // Windkarte (Strömungslinien wie bei Windy)
    const wl = new FBWind.Layer(wrap, m, async (u) => { const r = await http({ url: u, method: 'GET', headers: { Accept: 'application/json' } }); if (r.status !== 200) throw new Error('HTTP ' + r.status); return JSON.parse(r.body) }, { level: jget('fb_windlv', '10m') })
    windL = wl
    const WIC = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 8h11a3 3 0 1 0-3-3M3 12h16a3 3 0 1 1-3 3M3 16h7a3 3 0 1 1-3 3"/></svg>'
    const wb = el('<button class="btn ghost sm windbtn" aria-pressed="false">' + WIC + '<span>Wind</span><i class="wsw"></i></button>'); zb.append(a, b, sb2, wb); v.appendChild(zb)
    const wp = el('<div class="card windp" hidden></div>'); v.appendChild(wp)
    wp.innerHTML = '<div class="row" style="gap:6px;flex-wrap:wrap" id="wlv"></div><div class="row sp" style="margin-top:8px"><b id="wtm">…</b><span class="dim" id="wms"></span></div><input type="range" id="wsl" min="0" max="0" value="0"><div class="wl" style="background:' + FBWind.legendCss() + '"></div><div class="wlt"><span>0</span><span>20</span><span>40</span><span>60</span><span>80+ km/h</span></div><div class="dim" style="font-size:11px;margin-top:8px">Wettermodell (Open-Meteo), Raster über den Kartenausschnitt. Höhenwind gilt für Druckflächen (ca. 1500 m bzw. 3000 m über Meer). Karte antippen: Wind an dieser Stelle. Keine Flugfreigabe.</div>'
    const lv = $('#wlv', wp), wsl = $('#wsl', wp), wtm = $('#wtm', wp), wms = $('#wms', wp)
    const lvBtns = () => { lv.innerHTML = ''; for (const L of FBWind.LEVELS) { const c = el('<button class="chip' + (wl.getLevel() === L[0] ? ' on' : '') + '">' + L[1] + '</button>'); c.onclick = () => { wl.setLevel(L[0]); jset('fb_windlv', L[0]); lvBtns() }; lv.appendChild(c) } }
    lvBtns()
    let wTimes = null
    wl.onState = (st) => {
      wms.textContent = st.msg || ''
      if (st.times) { wTimes = st.times; wsl.min = st.i0; wsl.max = Math.min(st.n - 1, st.i0 + 36); wsl.value = st.hour; wtm.textContent = FBWind.label(wTimes[st.hour]) + ' Uhr' }
    }
    wsl.oninput = () => { wl.setHour(+wsl.value); if (wTimes) wtm.textContent = FBWind.label(wTimes[+wsl.value]) + ' Uhr' }
    const wOn = (b) => { wl.setOn(b); wp.hidden = !b; wb.classList.toggle('on', b); wb.setAttribute('aria-pressed', b); wb.querySelector('span').textContent = b ? 'Wind an' : 'Wind'; jset('fb_wind', b) }
    wb.onclick = () => wOn(!wl.isOn())
    if (jget('fb_wind', false)) requestAnimationFrame(() => wOn(true))
    requestAnimationFrame(() => {
      if (myPos) m.setView(myPos.la, myPos.lo, 12)
      else if (mem.some(hasPos)) { const g0 = mem.find(hasPos); m.setView(g0.summary.takeoffLat, g0.summary.takeoffLon, 10) }
      else { const f = FBSites.all()[0]; m.setView(f ? f.la : 47, f ? f.lo : 10.5, 9) }
      if (dbFocus) { const f = dbFocus; dbFocus = null; dbShow = 'both'; setTimeout(() => m.flyTo(f.la, f.lo, 14, () => { const p = m.project(f.la, f.lo); m.onTap(p[0], p[1]) }), 250) }
      if (!myPos && window.Android && Android.locate && !window.__locAsked) { window.__locAsked = true; Android.locate() }
    })
  }

  // ----- Orte / Gebiete -----
  // ----- Startplatzsuche -----
  let sQ = '', sDir = '', sRad = 0, sCenter = null, dbFocus = null, sDay = 0, sWx = null
  /** Bewertung eines Startplatzes aus Open-Meteo-Stundenwerten für einen Tag (0 heute, 1 morgen), 10–18 Uhr Ortszeit */
  function rateSite(site, hr, day) {
    const dirs = site.h ? site.h.split(',').map((t) => DEG[t.trim()]).filter((x) => x != null) : []
    const d0 = new Date(Date.now() + day * 864e5), key = d0.getFullYear() + '-' + String(d0.getMonth() + 1).padStart(2, '0') + '-' + String(d0.getDate()).padStart(2, '0')
    const ok = []; let best = null
    hr.time.forEach((t, i) => {
      if (t.slice(0, 10) !== key) return
      const h = +t.slice(11, 13); if (h < 10 || h > 18) return
      const ws = hr.wind_speed_10m[i], g = hr.wind_gusts_10m[i], wd = hr.wind_direction_10m[i], p = hr.precipitation[i] || 0
      if (ws == null) return
      const dirOk = !dirs.length || dirs.some((d) => angD(wd, d) <= 45), good = dirOk && ws >= 4 && ws <= 22 && g <= 32 && p < 0.3
      if (good) { ok.push({ h, ws, wd, g }) }
      if (!best || (dirOk && ws <= 25) ) best = best && !(dirOk && ws <= 25) ? best : { h, ws, wd, g }
    })
    if (!ok.length) return { tone: 'bad', txt: best ? 'ungünstig (Wind ' + dirTxt(best.wd) + ' ' + Math.round(best.ws) + ' km/h)' : 'keine Daten', n: 0 }
    const a0 = ok[0], l0 = ok[ok.length - 1], m = ok[Math.floor(ok.length / 2)]
    return { tone: ok.length >= 3 ? 'ok' : 'warn', txt: 'geeignet ca. ' + a0.h + '–' + (l0.h + 1) + ' Uhr · Wind ' + dirTxt(m.wd) + ' ' + Math.round(m.ws) + ' km/h (Böen ' + Math.round(m.g) + ')', n: ok.length }
  }
  async function rateSites(list, day) {
    const out = new Map(), sl = list.slice(0, 40)
    if (!sl.length) return out
    const d2 = sl.every((x) => FBWeather.inD2(x.la, x.lo))
    const q = 'latitude=' + sl.map((x) => x.la).join(',') + '&longitude=' + sl.map((x) => x.lo).join(',') + '&hourly=wind_speed_10m,wind_direction_10m,wind_gusts_10m,precipitation&wind_speed_unit=kmh&timezone=auto&forecast_days=2' + (d2 ? '&models=icon_d2' : '')
    const go = async (u) => { const r = await http({ url: u, method: 'GET', headers: { Accept: 'application/json' } }); if (r.status !== 200) throw new Error('Wetterdienst: HTTP ' + r.status); const j = JSON.parse(r.body); return Array.isArray(j) ? j : [j] }
    let res; try { res = await go('https://api.open-meteo.com/v1/forecast?' + q); if (d2 && !res.every((j) => j.hourly && j.hourly.wind_speed_10m && j.hourly.wind_speed_10m.some((x) => x != null))) throw 0 } catch (e) { res = await go('https://api.open-meteo.com/v1/forecast?' + q.replace('&models=icon_d2', '')) }
    sl.forEach((x, i) => { if (res[i] && res[i].hourly) out.set(x, rateSite(x, res[i].hourly, day)) })
    return out
  }
  const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss')
  /** Platz-Info online (nur auf Tipp): Beschreibung, Anreise, Regeln von ParaglidingEarth, optional auf Deutsch */
  const favKey = (x) => x.n + '|' + x.la.toFixed(4) + '|' + x.lo.toFixed(4)
  const favs = () => SET().favs || []
  const isFav = (x) => favs().some((f) => f.k === favKey(x))
  const toggleFav = (x) => { let on; setSet((st) => { const l = st.favs || []; const i = l.findIndex((f) => f.k === favKey(x)); if (i >= 0) { l.splice(i, 1); on = false } else { l.push({ k: favKey(x), n: x.n, la: x.la, lo: x.lo, t: x.t, h: x.h || '', c: x.c || '', id: x.id || '' }); on = true } st.favs = l }); return on }
  const piGet = (x) => { try { return (JSON.parse(localStorage.getItem('fb_pi') || '{}'))[favKey(x)] || null } catch (e) { return null } }
  const piSet = (x, d) => { try { const o = JSON.parse(localStorage.getItem('fb_pi') || '{}'); o[favKey(x)] = d; const k = Object.keys(o); if (k.length > 60) delete o[k[0]]; localStorage.setItem('fb_pi', JSON.stringify(o)) } catch (e) { /* egal */ } }
  function siteInfoBox(info, x, auto) {
    const box = el('<div style="margin-top:10px"></div>'); info.appendChild(box)
    if (!auto) { const fb = el('<button class="btn ghost sm" style="margin-right:8px">' + (isFav(x) ? '★ Favorit' : '☆ Als Favorit merken') + '</button>'); fb.onclick = () => { const on = toggleFav(x); fb.textContent = on ? '★ Favorit' : '☆ Als Favorit merken'; toast(on ? 'Zu den Favoriten hinzugefügt (Plätze → Favoriten)' : 'Aus den Favoriten entfernt') }; box.appendChild(fb) }
    const b = el('<button class="btn ghost sm">📖 Beschreibung ' + (auto ? 'wird geladen …' : 'abrufen') + '</button>'); box.appendChild(b)
    b.onclick = async () => {
      b.disabled = true; b.textContent = 'lädt …'
      let d
      try { d = await FBSiteInfo.detail(x, http); piSet(x, d) } catch (e) {
        d = piGet(x)
        if (!d) { b.disabled = false; b.textContent = '📖 Beschreibung abrufen'; box.appendChild(el('<div class="dim" style="font-size:12px;margin-top:6px">Nicht erreichbar (' + esc(e.message) + ') – später erneut versuchen.</div>')); return }
        box.appendChild(el('<div class="dim" style="font-size:11px;margin-top:6px">Offline – zuletzt gespeicherte Beschreibung.</div>'))
      }
      b.remove()
      if (!d.fields.length) { box.appendChild(el('<div class="dim" style="font-size:13px">Zu diesem Platz gibt es online keine Beschreibung.</div>')); return }
      const texts = d.fields.map(([l, v]) => { const n = el('<div style="margin-top:8px"><div class="dim" style="font-size:12px">' + esc(l) + '</div><div style="white-space:pre-wrap;word-break:break-word">' + esc(v) + '</div></div>'); box.appendChild(n); return n.lastChild })
      const tb = el('<button class="btn ghost sm" style="margin-top:10px">🇩🇪 Auf Deutsch übersetzen</button>'); box.appendChild(tb)
      let de = false
      tb.onclick = async () => {
        if (de) { texts.forEach((t, i) => (t.textContent = d.fields[i][1])); de = false; tb.textContent = '🇩🇪 Auf Deutsch übersetzen'; return }
        tb.disabled = true; tb.textContent = 'übersetzt …'
        try {
          for (let i = 0; i < texts.length; i++) { if (/^[\d.,\s]+$/.test(d.fields[i][1])) continue; texts[i].textContent = await FBSiteInfo.toDe(d.fields[i][1], http) }
          de = true; tb.textContent = 'Original anzeigen'
        } catch (e) { tb.textContent = '🇩🇪 Auf Deutsch übersetzen'; box.appendChild(el('<div class="dim" style="font-size:12px;margin-top:6px">Übersetzung nicht möglich: ' + esc(e.message) + '</div>')) }
        tb.disabled = false
      }
      box.appendChild(el('<div class="dim" style="font-size:11px;margin-top:8px">Quelle: ParaglidingEarth (CC BY-SA), Texte von Piloten, Übersetzung maschinell (MyMemory) – ohne Gewähr.' + (d.url ? ' ' + esc(d.url) : '') + '</div>'))
    }
    if (auto) { const c0 = piGet(x); if (c0) { /* gespeicherte Fassung sofort, dann aktualisieren */ } b.onclick() }
  }

  function viewSiteSearch(v) {
    if (!FBSites.count()) {
      v.appendChild(el('<div class="empty"><div class="big">Keine Platzdatenbank geladen</div><p>Lade die Start- und Landeplätze einmalig herunter, dann kannst du hier suchen.</p></div>'))
      const b = el('<button class="btn" style="width:100%">Platzdatenbank laden</button>'); b.onclick = () => { tab = 'sitedb'; render() }; v.appendChild(b); return
    }
    const inp = el('<input type="search" placeholder="Startplatz suchen (Name)" value="' + esc(sQ) + '">'); v.appendChild(inp)
    // Gebiet / Ort suchen (z. B. Zillertal) -> Mittelpunkt für Umkreis
    const ab = el('<div></div>'); v.appendChild(ab)
    const drawArea = () => {
      ab.innerHTML = ''
      if (sCenter) { const c = el('<div class="row" style="margin:8px 0;gap:8px;align-items:center"><span class="chip on">📍 ' + esc(sCenter.name) + '</span><button class="btn ghost sm">✕ Gebiet entfernen</button></div>'); c.querySelector('button').onclick = () => { sCenter = null; sRad = myPos ? sRad : 0; render() }; ab.appendChild(c); return }
      const row = el('<div class="row" style="margin:8px 0;gap:8px"><input type="search" id="sar" placeholder="Gebiet oder Ort (z. B. Zillertal)" style="flex:1"><button class="btn sm" id="sag">Suchen</button></div>'); ab.appendChild(row)
      const res = el('<div></div>'); ab.appendChild(res)
      const go = async () => {
        const q = $('#sar', row).value.trim(); if (!q) return
        res.innerHTML = '<span class="dim">sucht …</span>'
        try {
          const r = await http({ url: 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&accept-language=de&q=' + encodeURIComponent(q), method: 'GET', headers: { Accept: 'application/json', 'User-Agent': 'Flugbuch/1.0 (Android)' } })
          if (r.status !== 200) throw new Error('HTTP ' + r.status)
          const j = JSON.parse(r.body); res.innerHTML = ''
          if (!j.length) { res.innerHTML = '<span class="dim">Nichts gefunden – anderen Namen versuchen.</span>'; return }
          for (const x of j) { const b = el('<button class="mrow" style="width:100%;text-align:left"><div style="flex:1"><b>' + esc(String(x.name || x.display_name).split(',')[0]) + '</b><div class="dim" style="font-size:12px">' + esc(x.display_name) + '</div></div></button>'); b.onclick = () => { sCenter = { la: +x.lat, lo: +x.lon, name: String(x.name || x.display_name).split(',')[0] }; if (!sRad) sRad = 25; render() }; res.appendChild(b) }
        } catch (e) { res.innerHTML = '<span class="dim">Ortssuche nicht verfügbar (' + esc(e.message) + ')</span>' }
      }
      $('#sag', row).onclick = go; $('#sar', row).onkeydown = (e) => { if (e.key === 'Enter') go() }
    }
    drawArea()
    const dirs = ['N', 'NO', 'O', 'SO', 'S', 'SW', 'W', 'NW']
    const cr = el('<div class="chips"></div>'); const fillChips = () => { cr.innerHTML = ''; for (const [k, l] of [['', 'Jede Richtung'], ...dirs.map((d) => [d, 'Wind ' + d + ' (Hang nach ' + d + ')'])]) { const b = el('<button class="chip' + (sDir === k ? ' on' : '') + '">' + (k ? 'Hang ' + k : l) + '</button>'); b.onclick = () => { sDir = k; fillChips(); list() }; cr.appendChild(b) } }
    fillChips(); v.appendChild(el('<div class="dim" style="font-size:12px;margin:6px 0 0">Wind-Hang: die Richtung, in die der Startplatz schaut (aus der Datenbank, nicht überall vorhanden).</div>')); v.appendChild(cr)
    const rc = el('<div class="chips"></div>'); const fillR = () => { rc.innerHTML = ''; for (const [k, l] of [[0, 'Überall'], [25, '25 km'], [50, '50 km'], [100, '100 km']]) { const b = el('<button class="chip' + (sRad === k ? ' on' : '') + '">' + l + '</button>'); b.onclick = () => { if (k && !myPos && !sCenter) { toast('Erst ein Gebiet suchen oder den Standort bestimmen'); return } sRad = k; fillR(); list() }; rc.appendChild(b) } }
    fillR(); v.appendChild(rc)
    if (!myPos && !sCenter && window.Android && Android.locate) { const lb = el('<button class="btn ghost sm" style="margin-top:8px">📍 Standort für Entfernung bestimmen</button>'); lb.onclick = () => { toast('Standort wird bestimmt …'); Android.locate() }; v.appendChild(lb) }
    const dc = el('<div class="row" style="margin-top:10px;gap:8px;align-items:center"></div>')
    const dayB = [['Heute', 0], ['Morgen', 1]].map(([l, k]) => { const b = el('<button class="chip' + (sDay === k ? ' on' : '') + '">' + l + '</button>'); b.onclick = () => { sDay = k; dayB.forEach((x, i) => x.classList.toggle('on', i === k)); if (sWx) check() }; return b })
    const cb = el('<button class="btn sm">☀ Bedingungen prüfen</button>'); dc.append(...dayB, cb); v.appendChild(dc)
    const stat = el('<div class="dim" style="font-size:12px;margin-top:4px">Prüft die ersten 40 Treffer: passt die Windrichtung zum Hang, Wind 4–22 km/h, Böen ≤ 32 km/h, kein Regen, zwischen 10 und 18 Uhr. Modellvorhersage – ersetzt keinen Wetterbericht vor Ort.</div>'); v.appendChild(stat)
    async function check() { cb.disabled = true; cb.textContent = 'lädt …'; try { sWx = await rateSites(cur40(), sDay); } catch (e) { sWx = null; toast('Wetter nicht verfügbar: ' + e.message) } cb.disabled = false; cb.textContent = '☀ Bedingungen prüfen'; list() }
    cb.onclick = check
    const out = el('<div></div>'); v.appendChild(out)
    const ref0 = () => sCenter || myPos
    let last = []; const cur40 = () => last.slice(0, 40)
    function list() {
      const q = norm(sQ.trim()); let res = FBSites.all().filter((x) => x.t === 'T')
      if (q) res = res.filter((x) => norm(x.n).includes(q))
      if (sDir) res = res.filter((x) => x.h && x.h.split(',').map((t) => t.trim()).includes(sDir))
      const ref = sCenter || myPos
      if (ref) res.forEach((x) => (x._d = FBSites.dist(ref.la, ref.lo, x.la, x.lo)))
      if (sRad && ref) res = res.filter((x) => x._d <= sRad * 1000)
      res.sort((x, y) => (ref ? x._d - y._d : x.n.localeCompare(y.n)))
      last = res
      if (sWx) { const rk = { ok: 0, warn: 1, bad: 2 }; const head = res.slice(0, 40).sort((x, y) => ((sWx.get(x) ? rk[sWx.get(x).tone] : 3) - (sWx.get(y) ? rk[sWx.get(y).tone] : 3)) || (ref0() ? x._d - y._d : 0)); res = head.concat(res.slice(40)) }
      out.innerHTML = '<div class="dim" style="margin:8px 0">' + res.length + ' Startplätze' + (res.length > 60 ? ' – die ersten 60' : '') + (ref ? ' · nach Entfernung' + (sCenter ? ' von ' + esc(sCenter.name) : '') : ' · alphabetisch') + '</div>'
      for (const x of res.slice(0, 60)) {
        const b = el('<button class="mrow" style="width:100%;text-align:left"><div style="flex:1"><b>' + (isFav(x) ? '★ ' : '') + esc(x.n) + '</b><div class="dim" style="font-size:13px">' + (x.h ? 'Hang ' + esc(x.h) : 'Richtung unbekannt') + (x._d != null && (sCenter || myPos) ? ' · ' + (x._d < 10000 ? (x._d / 1000).toFixed(1) : Math.round(x._d / 1000)) + ' km' : '') + (sWx && sWx.get(x) ? '<br><span style="color:' + { ok: 'var(--up)', warn: '#ffb703', bad: 'var(--down)' }[sWx.get(x).tone] + '">● ' + sWx.get(x).txt + '</span>' : '') + '</div></div></button>')
        b.onclick = () => { dbFocus = x; placeMode = 'db'; render() }
        out.appendChild(b)
      }
    }
    inp.oninput = () => { sQ = inp.value; list() }
    list()
  }

  /** Favoriten: Wetter, Tagesverlauf, eigene Flüge und Platz-Info je Startplatz automatisch */
  let favOpen = null
  const TONE = { ok: ['var(--up)', 'gut'], warn: ['#ffb703', 'Vorsicht'], bad: ['var(--down)', 'ungünstig'] }
  /** Favoriten: erst als Liste mit Ampel, Tipp öffnet die ganze Ansicht */
  function viewFavs(v) {
    const L = favs()
    if (!L.length) { v.appendChild(el('<div class="empty"><div class="big">Noch keine Favoriten</div><p>Platz in der Karte antippen und „☆ Als Favorit merken“ wählen. Favoriten zeigen dann hier Wetter mit Ampel, den Tagesverlauf, deine Flüge und die Platz-Info.</p></div>')); return }
    if (myPos) L.forEach((f) => (f._d = FBSites.dist(myPos.la, myPos.lo, f.la, f.lo))); L.sort((a, b) => (myPos ? a._d - b._d : a.n.localeCompare(b.n)))
    const open = favOpen && L.find((f) => f.k === favOpen)
    if (open) { favDetail(v, open); return }
    favOpen = null
    const km = (d) => (d < 10000 ? num(d / 1000, 1) : Math.round(d / 1000)) + ' km'
    for (const f of L) {
      const r = el('<button class="mrow favrow"><i class="fdot" style="background:#6b7a90"></i><div style="flex:1;min-width:0"><b style="display:block;font-size:1.05rem">' + esc(f.n) + '</b><div class="dim fsub" style="font-size:.82rem;margin-top:2px">' + (f.h ? 'Start ' + esc(f.h) : 'Startrichtung unbekannt') + (f._d != null ? ' · ' + km(f._d) : '') + '</div><div class="fw dim" style="font-size:.85rem;margin-top:3px">Wetter lädt …</div></div><span class="farr"></span><span>›</span></button>')
      r.onclick = () => { favOpen = f.k; render() }
      v.appendChild(r)
      conditions(f).then((o) => {
        const k = o.c, t = TONE[o.tone] || TONE.warn
        r.querySelector('.fdot').style.background = t[0]
        r.querySelector('.farr').innerHTML = '<svg viewBox="0 0 24 24" width="26" height="26" style="transform:rotate(' + Math.round(k.wind_direction_10m + 180) + 'deg);color:' + t[0] + '" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20V4M6 10l6-6 6 6"/></svg>'
        const w = r.querySelector('.fw'); w.className = 'fw'; w.innerHTML = '<span style="color:' + t[0] + ';font-weight:700">' + t[1] + '</span> · Wind ' + dirTxt(k.wind_direction_10m) + ' ' + Math.round(k.wind_speed_10m) + ' km/h (Böen ' + Math.round(k.wind_gusts_10m) + ')'
      }).catch(() => { r.querySelector('.fw').textContent = 'Wetter nicht verfügbar' })
    }
    v.appendChild(el('<div class="dim" style="font-size:12px;margin:10px 0"><span style="color:var(--up)">●</span> gut · <span style="color:#ffb703">●</span> Vorsicht · <span style="color:var(--down)">●</span> ungünstig, jeweils jetzt laut Wettermodell (Open-Meteo) und Startrichtung. Keine Flugfreigabe.</div>'))
  }
  function favDetail(v, f) {
    const bk = el('<button class="btn ghost sm" style="margin-bottom:10px">‹ Alle Favoriten</button>'); bk.onclick = () => { favOpen = null; render() }; v.appendChild(bk)
    {
      const mine = mem.filter((r) => hasPos(r) && (r.site === f.n || FBCore.distanceM(r.summary.takeoffLat, r.summary.takeoffLon, f.la, f.lo) <= 350))
      let fl = '<span class="dim">Noch kein eigener Flug von hier.</span>'
      if (mine.length) { const P = FBGroups.sumOf(mine), last = Math.max(...mine.map((r) => r.summary.takeoffTimeMs)), top = mine.reduce((a, r) => (r.summary.maxAlt > a.summary.maxAlt ? r : a)); fl = '<b>Deine Flüge hier:</b> ' + sumLine(P) + ' · höchster Punkt ' + Math.round(P.maxAlt) + ' m · letzter Flug ' + fmtDate(last) + ' · längster ' + fmtDur(Math.max(...mine.map((r) => r.summary.durationS))) }
      const c = el('<div class="card"><div class="row sp"><b style="font-size:1.1rem">★ ' + esc(f.n) + '</b><span class="row" style="gap:6px"><button class="btn ghost sm" data-w="1">Wind</button><button class="btn ghost sm" data-m="1">Karte</button><button class="btn ghost sm" data-x="1">Entfernen</button></span></div><div class="dim" style="margin:4px 0">' + (f.h ? 'Startrichtung ' + esc(f.h) : 'Startrichtung unbekannt') + (f._d != null ? ' · ' + (f._d < 10000 ? num(f._d / 1000, 1) : Math.round(f._d / 1000)) + ' km entfernt' : '') + '</div><div class="fcond dim">Wetter lädt …</div><div class="fday" style="margin-top:10px"></div><div style="margin-top:10px;font-size:14px">' + fl + '</div></div>')
      c.querySelector('[data-m]').onclick = () => { dbFocus = f; placeMode = 'db'; render() }
      c.querySelector('[data-w]').onclick = () => { jset('fb_wind', true); dbFocus = f; placeMode = 'db'; render() }
      c.querySelector('[data-x]').onclick = async () => { if (await ask('„' + f.n + '“ aus den Favoriten entfernen?', 'Entfernen', true)) { toggleFav(f); favOpen = null; render() } }
      v.appendChild(c)
      conditions(f).then((o) => {
        const k = o.c, cl = { ok: 'var(--up)', warn: '#ffb703', bad: 'var(--down)' }[o.tone], w = c.querySelector('.fcond'); w.className = 'fcond'
        w.innerHTML = '<div class="cond-h" style="border-color:' + cl + '"><span style="color:' + cl + '">● ' + ({ ok: 'Bedingungen gut', warn: 'Vorsicht', bad: 'Ungünstig' }[o.tone]) + '</span><span class="dim">jetzt</span></div><div class="tiles" style="grid-template-columns:repeat(3,1fr);margin-top:8px"><div class="tile"><b>' + Math.round(k.wind_speed_10m) + '<small> km/h</small></b><span>Wind aus ' + dirTxt(k.wind_direction_10m) + '</span></div><div class="tile"><b>' + Math.round(k.wind_gusts_10m) + '<small> km/h</small></b><span>Böen</span></div><div class="tile"><b>' + Math.round(k.temperature_2m) + '<small> °C</small></b><span>' + FBWeather.sky(k.cloud_cover, k.precipitation) + ' ' + Math.round(k.cloud_cover) + ' % Wolken' + (k.precipitation > 0.1 ? ' · Regen ' + num(k.precipitation, 1) + ' mm' : '') + '</span></div></div><div style="margin-top:8px">' + o.hints.map(esc).join(' · ') + '</div>'
      }).catch((e) => { c.querySelector('.fcond').textContent = 'Wetter nicht verfügbar: ' + e.message })
      forecastPanel(f, c.querySelector('.fday')).catch(() => { c.querySelector('.fday').textContent = '' })
      siteInfoBox(c, f, true)
    }
    v.appendChild(el('<div class="dim" style="font-size:12px;margin:8px 0">Wetter laut Modell (Open-Meteo), keine Flugfreigabe. Höhenwind, Thermik und Lage vor Ort selbst beurteilen.</div>'))
  }

  function viewPlaces(v) {
    v.appendChild(chipRow([['fav', '★ Favoriten'], ['db', 'Karte'], ['find', 'Suche'], ['site', 'Meine Starts'], ['landing', 'Meine Landungen'], ['area', 'Fluggebiete']], placeMode, (k) => { placeMode = k; placeSel = null; render() }))
    if (placeMode === 'fav') { viewFavs(v); return }
    if (placeMode === 'db') { viewDbMap(v); return }
    if (placeMode === 'find') { viewSiteSearch(v); return }
    if (!mem.length) { v.innerHTML += '<div class="empty">Noch keine Flüge.</div>'; return }
    const land = placeMode === 'landing', sites = new Map(), none = placeMode === 'area' ? 'Ohne Gebiet' : 'Ohne Ort'
    const pl = (r) => (land ? [r.summary.landingLat, r.summary.landingLon] : [r.summary.takeoffLat, r.summary.takeoffLon])
    const unnamed = [] // Landungen ohne Namen: in Gruppen innerhalb von 300 m zusammenfassen
    for (const r of mem.filter(hasPos)) {
      if (land && !r.landing) {
        const g = unnamed.find((u) => FBCore.distanceM(u.lat, u.lon, r.summary.landingLat, r.summary.landingLon) <= 300)
        if (g) g.list.push(r); else unnamed.push({ name: 'Unbenannt ' + (unnamed.length + 1), unnamed: true, list: [r], lat: r.summary.landingLat, lon: r.summary.landingLon })
        continue
      }
      const k = (land ? r.landing : placeMode === 'area' ? areaName(r) : r.site) || none
      if (!sites.has(k)) sites.set(k, { name: k, list: [] }); sites.get(k).list.push(r)
    }
    const items = [...[...sites.values()].map((s) => ({ ...s, lat: s.list.reduce((a, r) => a + pl(r)[0], 0) / s.list.length, lon: s.list.reduce((a, r) => a + pl(r)[1], 0) / s.list.length })), ...unnamed]
    const cv = el('<canvas class="map"></canvas>'); v.appendChild(cv)
    const info = el('<div class="card dim" style="margin-top:10px">Marker antippen für Details.</div>'); v.appendChild(info)
    const maxN = Math.max(...items.map((s) => s.list.length))
    const dbKind = land ? 'L' : 'T'
    const m = new TileMap(cv, (ctx2, map) => {
      if (window.FBSites && FBSites.count() && placeMode !== 'area') {
        const W = cv.clientWidth, H = cv.clientHeight; let n = 0, vis = []
        for (const x of FBSites.all()) {
          if (x.t !== dbKind) continue
          const p = map.project(x.la, x.lo)
          if (p[0] < -10 || p[1] < -10 || p[0] > W + 10 || p[1] > H + 10) continue
          vis.push([x, p]); if (++n > 600) break
        }
        if (n <= 600) {
          ctx2.lineWidth = 1.5; ctx2.strokeStyle = '#fff'
          for (const [x, p] of vis) {
            ctx2.fillStyle = x.t === 'T' ? '#ff7a45' : '#46d39a'
            ctx2.beginPath(); if (x.t === 'T') { ctx2.moveTo(p[0], p[1] - 6); ctx2.lineTo(p[0] + 6, p[1] + 5); ctx2.lineTo(p[0] - 6, p[1] + 5); ctx2.closePath() } else ctx2.rect(p[0] - 5, p[1] - 5, 10, 10)
            ctx2.fill(); ctx2.stroke()
          }
          if (vis.length <= 40) { ctx2.fillStyle = '#e6eef8'; ctx2.font = '11px sans-serif'; ctx2.textAlign = 'center'; for (const [x, p] of vis) ctx2.fillText(x.n, p[0], p[1] - 10) }
        }
      }
      for (const s of items) {
        const p = map.project(s.lat, s.lon), r = 7 + 12 * Math.sqrt(s.list.length / maxN), on = placeSel === s.name
        ctx2.fillStyle = on ? '#ffb703' : '#3da9fcdd'; ctx2.strokeStyle = '#fff'; ctx2.lineWidth = 2
        ctx2.beginPath(); ctx2.arc(p[0], p[1], r, 0, 7); ctx2.fill(); ctx2.stroke()
        ctx2.fillStyle = '#000'; ctx2.font = 'bold 11px sans-serif'; ctx2.textAlign = 'center'; ctx2.fillText(s.list.length, p[0], p[1] + 4)
        ctx2.fillStyle = '#fff'; ctx2.fillText(s.name, p[0], p[1] - r - 4)
      }
    })
    m.onTap = (x, y) => {
      let hit = null, bd = 30
      for (const s of items) { const p = m.project(s.lat, s.lon), d = Math.hypot(p[0] - x, p[1] - y); if (d < bd) { bd = d; hit = s } }
      if (!hit && window.FBSites && FBSites.count() && placeMode !== 'area') {
        let dh = null, db2 = 26
        for (const q of FBSites.all()) { if (q.t !== dbKind) continue; const p = m.project(q.la, q.lo), d = Math.hypot(p[0] - x, p[1] - y); if (d < db2) { db2 = d; dh = q } }
        if (dh) { placeSel = null; m.draw(); info.className = 'card'; info.innerHTML = '<b>' + esc(dh.n) + '</b><div class="dim">' + (dh.t === 'T' ? 'Startplatz' : 'Landeplatz') + (dh.h ? ' · Richtung ' + esc(dh.h) : '') + ' · Platzdatenbank (' + esc(dh.c) + ')</div>'; siteInfoBox(info, dh); return }
      }
      placeSel = hit ? hit.name : null; m.draw()
      if (hit) {
        const P = FBGroups.sumOf(hit.list), bc = Math.max(...hit.list.map((r) => r.summary.maxClimb))
        info.className = 'card'; info.innerHTML = '<b>' + esc(hit.name) + '</b><div class="dim">' + sumLine(P) + ' · max ' + Math.round(P.maxAlt) + ' m · bestes Steigen +' + num(bc, 1) + ' m/s</div>'
        if (hit.unnamed) {
          const b = el('<button class="btn ghost sm" style="margin-top:8px">Landeplatz benennen</button>'); info.appendChild(b)
          b.onclick = async () => { const o = await form('Landeplatz benennen', [{ id: 'n', label: 'Name (' + hit.list.length + ' Flug' + (hit.list.length === 1 ? '' : 'e') + ')', value: '', list: [...new Set(mem.map((x) => x.landing).filter(Boolean))] }]); if (!o || !o.n) return; for (const r of hit.list) { r.landing = o.n.trim(); await save(r) } placeSel = null; render() }
        }
        if (placeMode === 'site' && hit.name !== none) {
          const b = el('<button class="btn ghost sm" style="margin-top:8px">Fluggebiet: ' + esc((SET().areas || {})[hit.name] || 'automatisch') + ' ändern</button>'); info.appendChild(b)
          b.onclick = async () => { const o = await form('Fluggebiet für ' + hit.name, [{ id: 'a', label: 'Name des Fluggebiets (leer = automatisch)', value: (SET().areas || {})[hit.name] || '', list: [...new Set(Object.values(SET().areas || {}))] }]); if (!o) return; setAreaForSite(hit.name, o.a); render() }
        }
      } else { info.className = 'card dim'; info.textContent = 'Marker antippen für Details.' }
    }
    placeMap = m
    const zb = el('<div class="row" style="margin-top:8px"></div>'); const a = el('<button class="btn ghost sm">＋</button>'), b = el('<button class="btn ghost sm">－</button>')
    const sb2 = el('<button class="btn ghost sm">' + (m.getStyle() === 'sat' ? 'Karte' : 'Satellit') + '</button>'); sb2.onclick = () => { m.setStyle(m.getStyle() === 'sat' ? 'map' : 'sat'); sb2.textContent = m.getStyle() === 'sat' ? 'Karte' : 'Satellit' }
    a.onclick = () => m.zoom(1); b.onclick = () => m.zoom(-1); zb.append(a, b, sb2); v.appendChild(zb)
    requestAnimationFrame(() => m.fit(items.map((s) => [s.lat, s.lon]), 80))
  }

  // ---------- Flugdetails ----------
  let cur = null
  function openDetail(id) {
    const r = mem.find((x) => x.id === id); if (!r) return
    if (r.manual) return manualEdit(r)
    const fixes = toFixes(r), a = FBCore.analyze(fixes)
    cur = { r, fixes, a, tab: 'map', v3: null }
    const d = $('#detail'); d.hidden = false
    d.innerHTML = '<header id="top"><h1>' + esc(r.site || 'Flug') + '</h1><button class="btn ghost sm" id="dclose">Schließen</button></header><div id="dtabs" class="chips" style="padding:8px 12px 0;margin:0"></div><div id="dbody"></div>'
    $('#dclose').onclick = closeDetail
    const t = $('#dtabs'); for (const [k, l] of [['map', 'Karte'], ['alt', 'Höhe'], ['d3', '3D'], ['info', 'Details']]) { const b = el('<button class="chip" data-k="' + k + '">' + l + '</button>'); b.onclick = () => showTab(k); t.appendChild(b) }
    showTab('map')
  }
  function closeDetail() { if (cur && cur.v3) cur.v3.destroy(); cur = null; $('#detail').hidden = true; render() }
  window.onBack = () => { if (recOpen) { closeRec(); return true } if (!cur && !sheetOpen && tab === 'places' && placeMode === 'fav' && favOpen) { favOpen = null; render(); return true } if (!cur && !sheetOpen && (tab === 'trips' || tab === 'sitedb' || tab === 'gear' || tab === 'pilot' || tab === 'more')) { tab = tab === 'trips' || tab === 'sitedb' || tab === 'gear' || tab === 'pilot' ? 'more' : 'start'; render(); return true } if (sheetOpen) { closeSheet(); return true } if (cur) { if (cur.exitFs3d && cur.exitFs3d()) return true; closeDetail(); return true } return false }

  function showTab(k) {
    if (cur.v3) { cur.v3.destroy(); cur.v3 = null }
    cur.tab = k
    document.querySelectorAll('#dtabs .chip').forEach((b) => b.classList.toggle('on', b.dataset.k === k))
    const body = $('#dbody'); body.innerHTML = ''
    ;({ map: tabMap, alt: tabAlt, d3: tab3d, info: tabInfo })[k](body)
  }
  const vcol = (v) => (v >= 0.5 ? '#3ddc84' : v <= -2 ? '#ff5a5f' : '#ffffff')

  const xcScore = () => { if (!cur.xcs) { const s = cur.a.summary; try { cur.xcs = FBXC.score(cur.fixes, s.takeoffIdx, s.landingIdx) } catch (e) { cur.xcs = [] } } return cur.xcs }
  const xcBest = () => { const l = xcScore(); return l.length && l[0].km > 0.5 ? l[0] : null }

  function tabMap(body) {
    const { fixes, a } = cur, s = a.summary
    const cv = el('<canvas class="map"></canvas>'); body.appendChild(cv)
    const m = new TileMap(cv, (ctx, map) => {
      if (cur.air) FBAir.draw(ctx, map, FBAir.inBounds(map.bounds()))
      ctx.lineWidth = 3; ctx.lineCap = 'round'
      let p0 = map.project(fixes[s.takeoffIdx].lat, fixes[s.takeoffIdx].lon)
      for (let i = s.takeoffIdx + 1; i <= s.landingIdx; i++) { const p = map.project(fixes[i].lat, fixes[i].lon); ctx.strokeStyle = vcol(a.vario[i]); ctx.beginPath(); ctx.moveTo(p0[0], p0[1]); ctx.lineTo(p[0], p[1]); ctx.stroke(); p0 = p }
      a.thermals.forEach((t, i) => { const p = map.project(t.lat, t.lon); ctx.fillStyle = '#ffb703'; ctx.beginPath(); ctx.arc(p[0], p[1], 9, 0, 7); ctx.fill(); ctx.fillStyle = '#000'; ctx.font = 'bold 11px sans-serif'; ctx.textAlign = 'center'; ctx.fillText(i + 1, p[0], p[1] + 4) })
      const dot = (la, lo, c, l) => { const p = map.project(la, lo); ctx.fillStyle = c; ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(p[0], p[1], 7, 0, 7); ctx.fill(); ctx.stroke(); ctx.fillStyle = '#fff'; ctx.font = '11px sans-serif'; ctx.textAlign = 'center'; ctx.fillText(l, p[0], p[1] - 11) }
      dot(s.takeoffLat, s.takeoffLon, '#3ddc84', 'Start'); dot(s.landingLat, s.landingLon, '#ff5a5f', 'Landung')
      if (cur.xc) { const b = xcBest(); if (b) { const P = b.pts.map((k) => map.project(fixes[k].lat, fixes[k].lon)); ctx.strokeStyle = '#3da9fc'; ctx.lineWidth = 3; ctx.setLineDash([10, 7]); ctx.beginPath(); P.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); if (b.closed) ctx.closePath(); ctx.stroke(); ctx.setLineDash([]); P.forEach((p) => { ctx.fillStyle = '#3da9fc'; ctx.beginPath(); ctx.arc(p[0], p[1], 5, 0, 7); ctx.fill() }) } }
    })
    const zb = el('<div class="row" style="margin-top:8px"></div>'); const p = el('<button class="btn ghost sm">＋</button>'), q = el('<button class="btn ghost sm">－</button>')
    p.onclick = () => m.zoom(1); q.onclick = () => m.zoom(-1); const sb = el('<button class="btn ghost sm">' + (m.getStyle() === 'sat' ? 'Karte' : 'Satellit') + '</button>'); sb.onclick = () => { m.setStyle(m.getStyle() === 'sat' ? 'map' : 'sat'); sb.textContent = m.getStyle() === 'sat' ? 'Karte' : 'Satellit' }
    const xb = el('<button class="btn ghost sm">' + (cur.xc ? 'Strecke aus' : 'Strecke') + '</button>'); xb.onclick = () => { cur.xc = !cur.xc; xb.textContent = cur.xc ? 'Strecke aus' : 'Strecke'; m.draw() }
    const ab = el('<button class="btn ghost sm">' + (cur.air ? 'Luftraum aus' : 'Luftraum') + '</button>'); ab.onclick = () => { if (!FBAir.status().n) { toast('Keine Lufträume geladen – unter ⚙ Lufträume'); return } cur.air = !cur.air; ab.textContent = cur.air ? 'Luftraum aus' : 'Luftraum'; m.draw() }
    zb.append(p, q, sb, xb, ab, el('<span class="dim" style="font-size:12px">grün = Steigen, rot = starkes Sinken, gelb = Thermik</span>')); body.appendChild(zb)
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
      c.fillStyle = '#4cc9f033'; for (const t of (a.soaring || [])) c.fillRect(X(fixes[t.startIdx].t), 8, X(fixes[t.endIdx].t) - X(fixes[t.startIdx].t), H - B - 8)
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

  const styleNow = () => (jget('fb_style3d', 'map') === 'sat' ? 'sat' : 'map')
  const setStyleNow = (s) => jset('fb_style3d', s)
  function tab3d(body) {
    const { fixes, a } = cur, s = a.summary
    const wrap = el('<div style="position:relative"><canvas class="v3" id="v3g"></canvas><canvas class="v3" id="v3o" style="position:absolute;left:0;top:0;background:none"></canvas><div id="v3msg" class="dim" style="position:absolute;left:12px;top:30px;font-size:13px">Gelände wird geladen …</div></div>')
    body.appendChild(wrap)
    const cg = $('#v3g', wrap), co = $('#v3o', wrap), msg = $('#v3msg', wrap); let gc = cg
    // ---- Bedienung: klare Symbole, in Gruppen. Unterhalb des Bilds, im Vollbild darüber und nach kurzer Zeit ausgeblendet ----
    const SV = (d) => '<svg viewBox="0 0 24 24">' + d + '</svg>'
    const IC = {
      play: SV('<path d="M7 4.5v15l13-7.5z" fill="currentColor"/>'), pause: SV('<path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" fill="currentColor"/>'),
      orbit: SV('<circle cx="12" cy="12" r="3.2"/><path d="M4 12a8 4.2 0 0 1 16 0M20 12a8 4.2 0 0 1-16 0" transform="rotate(-25 12 12)"/>'),
      eye: SV('<path d="M2 12s3.7-6.5 10-6.5S22 12 22 12s-3.7 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>'),
      cam: SV('<rect x="2.5" y="6.5" width="12.5" height="11" rx="2.2"/><path d="M15 10.5l6.5-3.5v10l-6.5-3.5"/>'),
      plus: SV('<path d="M12 5v14M5 12h14"/>'), minus: SV('<path d="M5 12h14"/>'),
      reset: SV('<circle cx="12" cy="12" r="6.5"/><path d="M12 2.5v4M12 17.5v4M2.5 12h4M17.5 12h4"/>'),
      up: SV('<path d="M3 19l6.5-10 4 6 2.5-3.5L21 19z"/><path d="M18 3v5M15.5 5.5L18 3l2.5 2.5"/>'),
      down: SV('<path d="M3 19l6.5-10 4 6 2.5-3.5L21 19z"/><path d="M18 8V3M15.5 5.5L18 8l2.5-2.5"/>'),
      sat: SV('<path d="M12 3l9 4.5-9 4.5-9-4.5z"/><path d="M3 12l9 4.5 9-4.5M3 16.5L12 21l9-4.5"/>'),
      more: SV('<circle cx="5" cy="12" r="1.6" fill="currentColor"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><circle cx="19" cy="12" r="1.6" fill="currentColor"/>'), help: SV('<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.4-1 .9-1 1.7M12 17v.2"/>'),
      rec: SV('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3.6" fill="currentColor"/>'), stop: SV('<rect x="6.5" y="6.5" width="11" height="11" rx="1.5" fill="currentColor"/>')
    }
    const tb = (ic, lab, title) => { const b = el('<button class="v3b" title="' + title + '"><span class="ic">' + ic + '</span><small>' + lab + '</small></button>'); return b }
    const setIc = (b, ic, lab) => { b.querySelector('.ic').innerHTML = ic; if (lab != null) b.querySelector('small').textContent = lab }
    const play = el('<button class="v3play" title="Abspielen / Pause"></button>'); play.innerHTML = IC.play
    const sl = el('<input type="range" class="v3sl" min="' + s.takeoffIdx + '" max="' + s.landingIdx + '" value="' + s.takeoffIdx + '">')
    const tempoB = el('<button class="v3tp" title="Abspielgeschwindigkeit"></button>')
    const pv = tb(IC.eye, 'Pilot', 'Pilotensicht'), cm = tb(IC.cam, 'Kamera', 'Kamerafahrt'), ou = tb(IC.orbit, 'Außen', 'Außenansicht')
    const zi = tb(IC.plus, 'Näher', 'Näher'), zo = tb(IC.minus, 'Weiter', 'Weiter weg'), reset = tb(IC.reset, 'Mitte', 'Ansicht zurücksetzen')
    const hi = tb(IC.up, 'Höher', 'Gelände stärker überhöhen'), lo = tb(IC.down, 'Flach', 'Gelände weniger überhöhen')
    const sat = tb(IC.sat, styleNow() === 'sat' ? 'Karte' : 'Satellit', 'Karte oder Satellit')
    const vid = tb(IC.rec, 'Video', 'Flug als Video aufnehmen')
    // Tempo: stufenlos, logarithmisch 1× bis 600×; der Regler erscheint auf Tipp auf die Tempo-Taste
    let tempo = 60; try { const k = +localStorage.getItem('fb_speed'); if (k >= 1 && k <= 600) tempo = k } catch (e) {}
    const tw = el('<div class="tempo" hidden><span class="tl"></span><input type="range" min="0" max="100" step="1"></div>')
    const tr = tw.querySelector('input'), tl = tw.querySelector('.tl')
    const t2p = (t) => Math.round(Math.log(t) / Math.log(600) * 100), p2t = (p) => { const t = Math.pow(600, p / 100); return t < 10 ? Math.round(t * 10) / 10 : Math.round(t) }
    tr.value = t2p(tempo)
    const tTxt = () => { tempoB.textContent = tempo + '×'; tl.textContent = '⏩ Tempo ' + tempo + '×' }
    tTxt()
    const line1 = el('<div class="v3l1"></div>'); line1.append(play, sl, tempoB)
    const mb = tb(IC.more, 'Mehr', 'Weitere Einstellungen'), hp = tb(IC.help, 'Hilfe', 'Bedienung erklären')
    const seg = el('<div class="v3seg"></div>'); seg.append(ou, pv, cm)
    const modes = el('<div class="v3modes"></div>'); modes.append(seg, mb)
    const sheet = el('<div class="v3sheet" hidden></div>'); sheet.append(hi, lo, sat, reset, vid, hp)
    const bar = el('<div class="v3bar"></div>'); bar.append(sheet, tw, modes, line1); wrap.appendChild(bar)
    const hint = el('<div class="v3hint" hidden>Ziehen = drehen · zwei Finger = zoomen · Doppeltipp = Ansicht zurücksetzen · Tipp aufs Bild = Bedienung ein/aus · grün steigt, rot sinkt</div>'); wrap.appendChild(hint)
    let hintT = null
    const showHint = () => { hint.hidden = false; clearTimeout(hintT); hintT = setTimeout(() => (hint.hidden = true), 6000) }
    hint.onclick = () => { hint.hidden = true }
    try { if (!localStorage.getItem('fb_h3')) { localStorage.setItem('fb_h3', '1'); setTimeout(showHint, 800) } } catch (e) {}
    mb.onclick = () => { poke(); sheet.hidden = !sheet.hidden; mb.classList.toggle('on', !sheet.hidden) }
    hp.onclick = () => { poke(); showHint() }
    let v = null, token = cur
    const wire = (view, terrain) => {
      cur.v3 = view
      hi.style.display = lo.style.display = pv.style.display = cm.style.display = ou.style.display = terrain ? '' : 'none'
      view.onStop = () => { play.innerHTML = IC.play; poke() }
      view.onPos = (p) => { sl.value = p }
      v = view
      setMode3('orbit', true)
    }
    function simple() { // ohne Netz oder ohne WebGL: einfache 3D-Ansicht
      if (cur !== token || cur.tab !== 'd3') return
      co.style.display = 'none'
      const ng = document.createElement('canvas'); ng.className = 'v3'; cg.replaceWith(ng); gc = ng
      const sv = new View3D(ng, fixes, a.vario, s); wire(sv, false); sv.resize(); msg.textContent = 'Kein Gelände verfügbar – einfache Ansicht'
      setTimeout(() => (msg.hidden = true), 2500)
    }
    let tv = null
    try {
      tv = new Terrain3D(cg, co, fixes, a.vario, s, { style: styleNow(), onStyleFail: () => toast('Satellitenbild nicht verfügbar'), onReady: () => { msg.hidden = true }, onFail: (e) => { console.log('Gelände:', e && e.message); if (tv) tv.destroy(); simple() } })
      wire(tv, true)
    } catch (e) { simple() }
    sat.onclick = async () => { poke(); if (!v || !v.setStyle) return toast('Nur mit Gelände möglich'); const n = v.getStyle() === 'sat' ? 'map' : 'sat'; await v.setStyle(n); if (v.getStyle() === n) { setStyleNow(n); setIc(sat, IC.sat, n === 'sat' ? 'Karte' : 'Satellit') } }
    tempoB.onclick = () => { poke(); tw.hidden = !tw.hidden }
    tr.oninput = () => { poke(); tempo = p2t(+tr.value); try { localStorage.setItem('fb_speed', tempo) } catch (e) {} tTxt(); if (v) v.speed = tempo }
    play.onclick = () => { poke(); v.speed = tempo; const on = !v.isPlaying(); v.play(on); play.innerHTML = on ? IC.pause : IC.play }
    sl.oninput = () => { poke(); v.play(false); play.innerHTML = IC.play; v.setPos(+sl.value) }
    function setMode3(m, silent) {
      if (!v || !v.setMode) return
      if (!silent && v.getMode() === m) m = 'orbit'
      if (!silent || v.getMode() !== m) v.setMode(m)
      ou.classList.toggle('on', m === 'orbit'); pv.classList.toggle('on', m === 'pilot'); cm.classList.toggle('on', m === 'cine')
      hi.disabled = lo.disabled = m !== 'orbit'
    }
    ou.onclick = () => { poke(); setMode3('orbit') }; pv.onclick = () => { poke(); setMode3('pilot') }; cm.onclick = () => { poke(); setMode3('cine') }
    // Video: 3D-Flug im gewählten Tempo aufnehmen und teilen (WebM)
    let recV = null
    vid.onclick = () => {
      poke(); if (recV) { recV.stop(); return }
      if (!v || typeof MediaRecorder === 'undefined' || !HTMLCanvasElement.prototype.captureStream) return toast('Videoaufnahme wird hier nicht unterstützt')
      const secs = (fixes[s.landingIdx].t - fixes[s.takeoffIdx].t) / 1000 / tempo
      if (secs > 150) return toast('Video wäre ' + Math.round(secs / 60) + ' Minuten lang – Tempo erhöhen (max. 2,5 Minuten)')
      const W = gc.width, H = gc.height, oc = document.createElement('canvas'); oc.width = W; oc.height = H
      const octx = oc.getContext('2d'), mime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m))
      const mr = new MediaRecorder(oc.captureStream(30), { mimeType: mime, videoBitsPerSecond: 2500000 }), chunks = []
      mr.ondataavailable = (e) => e.data && e.data.size && chunks.push(e.data)
      const tick = setInterval(() => { octx.drawImage(gc, 0, 0, W, H); if (co.style.display !== 'none') octx.drawImage(co, 0, 0, W, H) }, 33)
      const prevStop = v.onStop
      const done = () => { clearInterval(tick); v.onStop = prevStop; if (mr.state !== 'inactive') mr.stop() }
      mr.onstop = () => {
        recV = null; setIc(vid, IC.rec, 'Video'); vid.classList.remove('on')
        const fr = new FileReader(); fr.onload = () => share('Flug-3D-' + new Date(s.takeoffTimeMs).toISOString().slice(0, 10) + '.webm', 'video/webm', String(fr.result).split(',')[1]); fr.readAsDataURL(new Blob(chunks, { type: 'video/webm' }))
      }
      v.onStop = () => { play.innerHTML = IC.play; done() }
      recV = { stop: () => { v.play(false); play.innerHTML = IC.play; done() } }
      setIc(vid, IC.stop, 'Stopp'); vid.classList.add('on')
      v.setPos(s.takeoffIdx); v.speed = tempo; mr.start(1000); v.play(true); play.innerHTML = IC.pause
      toast('Aufnahme läuft …')
    }
    // Vollbild: Ansicht füllt den ganzen Bildschirm. Die Bedienung liegt immer über dem Bild; Tipp aufs Bild blendet sie ein/aus, im Vollbild auch nach ein paar Sekunden
    let fs = false, hideT = null
    const ICO_FS = '<svg viewBox="0 0 24 24"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/></svg>', ICO_X = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>'
    const fsb = el('<button class="v3ic" title="Vollbild"></button>'); fsb.innerHTML = ICO_FS; wrap.appendChild(fsb)
    const showCtl = () => { bar.classList.remove('off'); fsb.classList.remove('off') }
    const hideCtl = () => { bar.classList.add('off'); fsb.classList.add('off'); sheet.hidden = true; mb.classList.remove('on') }
    function poke() { // Bedienung zeigen und Ausblend-Zeit neu starten (nur im Vollbild)
      showCtl(); clearTimeout(hideT)
      if (fs) hideT = setTimeout(hideCtl, 4000)
    }
    // Tipp aufs Bild: Bedienung ein/aus (Kamerafahrt: nur einblenden, dort schaltet der Tipp die Kameraeinstellung); Doppeltipp: Ansicht zurücksetzen
    let tapS = null, lastTap = 0
    wrap.addEventListener('pointerdown', (e) => { tapS = e.target.closest('.v3bar,.v3ic,.v3hint') ? null : { x: e.clientX, y: e.clientY, t: Date.now() } }, true)
    wrap.addEventListener('pointerup', (e) => {
      const t0 = tapS; tapS = null
      if (!t0 || Date.now() - t0.t > 350 || Math.abs(e.clientX - t0.x) > 10 || Math.abs(e.clientY - t0.y) > 10) return
      const now = Date.now(), dbl = now - lastTap < 320; lastTap = dbl ? 0 : now
      if (dbl && v && v.getMode && v.getMode() === 'orbit') v.resetView()
      if (v && v.getMode && v.getMode() === 'cine') return poke()
      if (bar.classList.contains('off')) poke(); else { clearTimeout(hideT); hideCtl() }
    }, true)
    const setFs = (on) => {
      if (on === fs) return
      fs = on; cur.fs3d = on; clearTimeout(hideT)
      wrap.classList.toggle('v3fs', on)
      fsb.innerHTML = on ? ICO_X : ICO_FS; fsb.title = on ? 'Vollbild beenden' : 'Vollbild'
      showCtl(); poke()
      requestAnimationFrame(() => { if (v) v.resize() }); setTimeout(() => { if (v) v.resize() }, 250)
    }
    fsb.onclick = () => setFs(!fs)
    cur.exitFs3d = () => { clearTimeout(hideT); if (fs) { setFs(false); return true } return false }
    reset.onclick = () => { poke(); v.resetView() }; zi.onclick = () => { poke(); v.zoomBy(1.25) }; zo.onclick = () => { poke(); v.zoomBy(0.8) }
    hi.onclick = () => { poke(); v.exaggerate && v.exaggerate(1.3) }; lo.onclick = () => { poke(); v.exaggerate && v.exaggerate(1 / 1.3) }
    requestAnimationFrame(() => v && v.resize())
  }

  // ---------- Aufzeichnung (nur in der Android-App) ----------
  let recOpen = false, recTimer = null
  const recSt = () => { try { return JSON.parse(Android.recStatus()) } catch (e) { return {} } }
  function recFixes() {
    const out = []
    for (const ln of String(Android.recRead() || '').split('\n')) {
      const p = ln.split(','); if (p.length < 4) continue
      const t = +p[0], lat = +p[1], lon = +p[2], alt = +p[3]
      if (!(t > 0) || !isFinite(lat) || !isFinite(lon) || !isFinite(alt)) continue
      if (out.length && t <= out[out.length - 1].t) continue
      out.push({ t, lat, lon, alt })
    }
    return out
  }
  function closeRec() { recOpen = false; render(); document.querySelectorAll('.recfab').forEach((x) => (x.style.display = ''));  clearInterval(recTimer); const d = $('#recview'); if (d) d.remove() }
  function openRec() {
    if (recOpen) return
    document.querySelectorAll('.recfab').forEach((x) => (x.style.display = 'none'))
    recOpen = true
    const d = el('<div id="recview" class="recv"><header id="top"><h1>Aufzeichnung</h1><button class="btn ghost sm" id="rclose">Schließen</button></header><div class="recb"></div></div>')
    document.body.appendChild(d); $('#rclose', d).onclick = closeRec
    const b = $('.recb', d)
    let lastOn = null, lastN = -1
    const fmtT = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return Math.floor(s / 3600) + ':' + String(Math.floor(s / 60) % 60).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0') }
    const big = (v, u, l) => '<div class="rbig"><div class="rv">' + v + '<small>' + u + '</small></div><div class="dim">' + l + '</div></div>'
    async function finish() {
      Android.recStop()
      await new Promise((r) => setTimeout(r, 400))
      const fx = recFixes()
      if (fx.length < 20) { toast('Zu wenige Punkte aufgezeichnet'); Android.recDiscard(); lastOn = null; paint(); return }
      const dt = new Date(fx[0].t), nm = 'Aufzeichnung ' + dt.toLocaleDateString('de-DE') + ' ' + dt.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })
      let r = 'bad'; try { r = await addFlight(nm, fx, {}) } catch (e) {}
      if (r === 'added') { Android.recDiscard(); mem.sort((x, y) => y.summary.takeoffTimeMs - x.summary.takeoffTimeMs); const id = 'f' + FBCore.analyze(fx).summary.takeoffTimeMs; closeRec(); render(); toast('Flug gespeichert'); openDetail(id); setTimeout(async () => { try { const rr = mem.find((q) => q.id === id) || mem[0]; if (rr && jget('fb_rec', {}).shr !== false && await ask('Flug gespeichert. IGC-Datei jetzt teilen (z. B. an XContest oder DHV-XC)?', 'IGC teilen', false)) share(new Date(rr.summary.takeoffTimeMs).toISOString().slice(0, 10) + (rr.site ? '-' + rr.site.replace(/[^A-Za-z0-9ÄÖÜäöüß]+/g, '_') : '') + '.igc', 'application/octet-stream', btoa(unescape(encodeURIComponent(FBCore.writeIgc(toFixes(rr), '', rr.glider))))) } catch (e) { /* egal */ } }, 600) }
      else if (r === 'dup') { Android.recDiscard(); closeRec(); render(); toast('Flug war schon gespeichert') }
      else { toast('Kein Flug erkannt – Aufzeichnung bleibt erhalten'); lastOn = null; paint() }
    }
    function paint() {
      const st = recSt(), on = !!st.on
      if (on) {
        const gps = st.age < 0 ? 'Suche GPS …' : st.age > 5000 ? 'GPS-Signal verloren' : 'GPS ±' + Math.round(st.acc) + ' m'
        const html = big(fmtT(Date.now() - st.start), '', 'Aufzeichnungszeit') + '<div class="rgrid">' + big(Math.round(st.alt), ' m', 'Höhe (GPS)') + big((st.vario >= 0 ? '+' : '') + st.vario.toFixed(1), ' m/s', 'Steigen') + big(Math.round(st.speed * 3.6), ' km/h', 'Geschwindigkeit') + big(st.n, '', 'Punkte') + '</div><div class="dim" style="text-align:center;margin:6px 0">' + gps + '</div>'
        if (lastOn !== true) { b.innerHTML = '<div id="rlive"></div><button class="btn rstop" id="rst">■ Aufzeichnung beenden und speichern</button><div class="dim" style="margin-top:12px;font-size:13px">Die Aufzeichnung läuft auch bei gesperrtem Bildschirm weiter. Du kannst dieses Fenster schließen und die App verlassen.</div>'; $('#rst', b).onclick = async () => { if (await ask('Aufzeichnung beenden und als Flug speichern?', 'Beenden und speichern', false)) finish() } }
        $('#rlive', b).innerHTML = html + airBanner(st)
        const am = $('#rairm', b); if (am) am.onclick = () => { try { Android.airMute() } catch (e) { /* egal */ } paint() }
        airPush(st)
      } else if (lastOn !== false || lastN !== st.file) {
        const left = st.file > 100
        b.innerHTML = (left ? '<div class="card"><b>Gespeicherte Aufzeichnung gefunden</b><div class="dim">Die letzte Aufzeichnung wurde noch nicht als Flug gespeichert.</div><div class="row" style="margin-top:8px"><button class="btn" id="rsv">Als Flug speichern</button><button class="btn ghost" id="rdi">Verwerfen</button></div></div>' : '') +
          '<div class="card"><b>Neue Aufzeichnung</b><div class="dim" style="margin:4px 0 10px">Starte kurz vor dem Start am Startplatz. Die App zeichnet GPS-Position und Höhe jede Sekunde auf; Start, Landung, Thermik und Hangflug werden danach automatisch erkannt. Beim ersten Mal fragt Android nach der Standortfreigabe.</div><button class="btn ghost" id="rchk" style="width:100%;margin-bottom:8px">✔ Vorflug-Check</button><button class="btn rstart" id="rgo">● Aufzeichnung starten</button></div>'
        $('#rchk', b).onclick = () => openCheck()
        $('#rgo', b).onclick = async () => { if (left && !(await ask('Die gespeicherte Aufzeichnung bleibt erhalten und wird mit der neuen verbunden. Trotzdem starten?', 'Starten', false))) return; const go = () => { Android.recStart(); setTimeout(paint, 700) }; const ro = jget('fb_rec', {}), sys = () => ro.sys === false ? go() : sysCheck(go); if (ro.pre === false) sys(); else openCheck(sys) }
        if (left) { $('#rsv', b).onclick = () => finish(); $('#rdi', b).onclick = async () => { if (await ask('Aufzeichnung wirklich verwerfen?', 'Verwerfen', true)) { Android.recDiscard(); lastOn = null; paint() } } }
      }
      lastOn = on; lastN = st.file
      try { liveMap(st) } catch (e) { /* egal */ }
    }
    window.recDenied = () => { lastOn = null; paint() }
    // Luftraum: Daten an den Dienst geben, Hinweis anzeigen
    let airAt = null, airLoading = false
    const airPush = (st) => {
      if (!st.lat || st.age < 0 || st.age > 8000) return
      const need = !airAt || Date.now() - airAt.t > 300000 || Math.abs(st.lat - airAt.la) > 0.3 || Math.abs(st.lon - airAt.lo) > 0.4
      if (!need) return
      airAt = { t: Date.now(), la: st.lat, lo: st.lon }
      try { Android.airSet(FBAir.forNative(st.lat, st.lon)) } catch (e) { /* egal */ }
      if (FBAir.getKey() && !airLoading) { airLoading = true; FBAir.ensureAround(http, st.lat, st.lon).then((n) => { if (n) { try { Android.airSet(FBAir.forNative(st.lat, st.lon)) } catch (e) { /* egal */ } } }).catch(() => 0).then(() => (airLoading = false)) }
    }
    const airBanner = (st) => {
      if (!RO.airOn) return ''
      if (st.airLvl > 0 && st.air) {
        const q = String(st.air).split('|'), red = st.airLvl === 2
        return '<div style="margin:8px 0;padding:10px 12px;border-radius:10px;background:' + (red ? '#b3202b' : '#8a6200') + ';color:#fff"><b>' + (red ? '⚠ Luftraum: ' : '⚠ Luftraum nah: ') + esc(q[0] || '') + '</b><div style="font-size:13px">' + esc((q[1] || '') + ' – ' + (q[2] || '')) + ' · ' + esc(q[3] || '') + '</div><button class="btn ghost sm" id="rairm" style="margin-top:6px">Ton stumm</button></div>'
      }
      return '<div class="dim" style="text-align:center;font-size:12px">' + (st.airN > 0 ? 'Luftraumwarnung aktiv · ' + st.airN + ' Lufträume in der Nähe' : FBAir.status().n ? 'Luftraumwarnung: keine Lufträume in der Nähe' : 'Luftraumwarnung: keine Daten – unter ⚙ Lufträume laden') + '</div>'
    }
    // Live-Karte: Spur und Position, solange aufgezeichnet wird
    const lm = el('<div class="card" id="rmapc" hidden style="margin:0 14px 10px"><canvas class="map" style="height:260px"></canvas><div class="row" style="margin-top:8px"><button class="btn ghost sm" id="rmf">Folgen: an</button><button class="btn ghost sm" id="rmz">＋</button><button class="btn ghost sm" id="rmy">－</button></div></div>')
    d.appendChild(lm)
    let trail = [], follow = true, tmap = null, trailFor = null, lastPt = null
    const mk = () => {
      if (tmap) return
      tmap = new TileMap($('canvas', lm), (ctx, map) => {
        try { FBAir.draw(ctx, map, FBAir.inBounds(map.bounds())) } catch (e) { /* egal */ }
        if (trail.length > 1) { ctx.strokeStyle = '#ffb703'; ctx.lineWidth = 3; ctx.lineCap = 'round'; ctx.beginPath(); trail.forEach((p, i) => { const q = map.project(p[0], p[1]); i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]) }); ctx.stroke() }
        if (lastPt) { const q = map.project(lastPt[0], lastPt[1]); ctx.fillStyle = '#3da9fc'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(q[0], q[1], 8, 0, 7); ctx.fill(); ctx.stroke() }
      })
    }
    $('#rmf', lm).onclick = (e) => { follow = !follow; e.target.textContent = 'Folgen: ' + (follow ? 'an' : 'aus') }
    $('#rmz', lm).onclick = () => { mk(); tmap.zoom(1) }; $('#rmy', lm).onclick = () => { mk(); tmap.zoom(-1) }
    const liveMap = (st) => {
      const show = !!st.on && st.age >= 0; lm.hidden = !show
      if (!show) { trail = []; trailFor = null; return }
      mk()
      if (trailFor !== st.start) { trailFor = st.start; try { trail = recFixes().filter((_, i) => i % 3 === 0).map((f) => [f.lat, f.lon]) } catch (e) { trail = [] }; tmap.setView(st.lat, st.lon, 15) }
      if (st.age < 5000 && st.lat) { lastPt = [st.lat, st.lon]; const l = trail[trail.length - 1]; if (!l || Math.abs(l[0] - st.lat) + Math.abs(l[1] - st.lon) > 0.00004) trail.push(lastPt); if (follow) tmap.setView(st.lat, st.lon) ; else tmap.draw() }
    }
    // Töne und Höhenwarnung (bleibt beim Neuzeichnen der Aufzeichnungsansicht stehen)
    const RO = Object.assign({ snd: true, vol: 80, climb: 0.3, sink: -2.5, ceil: 0, floor: 0, vibe: true, airOn: true, lock: true, lkMed: true, pre: true, sys: true, shr: true }, (() => { try { return JSON.parse(localStorage.getItem('fb_rec') || '{}') } catch (e) { return {} } })())
    const pushOpts = () => { try { localStorage.setItem('fb_rec', JSON.stringify(RO)) } catch (e) { /* egal */ } try { window.Android && Android.recOpts && Android.recOpts(JSON.stringify(Object.assign({}, RO, { card: cardData() }))) } catch (e) { /* egal */ } }
    const sw = (id, t, sub) => '<label class="setrow"><span class="st"><b>' + t + '</b>' + (sub ? '<small>' + sub + '</small>' : '') + '</span><input type="checkbox" class="sw" id="' + id + '"></label>'
    const sl2 = (id, vid, t, min, max, step) => '<div class="setsl"><div class="row sp"><b>' + t + '</b><span class="dim" id="' + vid + '"></span></div><input type="range" id="' + id + '" min="' + min + '" max="' + max + '" step="' + step + '"></div>'
    const so = el('<div class="card setcard" id="rset"><div class="seth">Vario</div>' +
      sw('osnd', 'Vario-Töne') + sl2('ovol', 'ovolv', 'Lautstärke', 10, 100, 5) + sl2('ocl', 'oclv', 'Steigton ab', 0.1, 1.5, 0.1) + sl2('osk', 'oskv', 'Sinkalarm ab', -6, -1, 0.5) +
      '<div class="row" style="margin-top:12px;gap:8px"><button class="btn ghost sm" id="otu">▲ Steigen testen</button><button class="btn ghost sm" id="otd">▼ Sinken testen</button></div>' +
      '<div class="dim" style="font-size:13px;margin-top:10px" id="obaro"></div>' +
      '<div class="seth">Höhenwarnung</div>' +
      '<div class="setgrid"><div><label>Obergrenze (m MSL)</label><input type="number" id="oce" inputmode="numeric" min="0" step="50" placeholder="0 = aus"></div><div><label>Untergrenze (m MSL)</label><input type="number" id="ofl" inputmode="numeric" min="0" step="50" placeholder="0 = aus"></div></div>' +
      sw('ovi', 'Vibration', 'bei Höhenwarnung') +
      '<div class="seth">Luftraum</div>' + sw('oair', 'Luftraumwarnung', 'Daten unter ⚙ Lufträume') +
      '<div class="seth">Sicherheit</div>' + sw('ochk', 'Checkliste vor der Aufzeichnung', 'Vorflugcheck / Startcheck zum Abhaken') + sw('osys', 'Systemprüfung vor der Aufzeichnung', 'GPS, Akku, Berechtigungen') + sw('oshr', 'Nach der Landung IGC teilen anbieten', 'Frage nach dem Speichern eines Flugs') + sw('olk', 'Notfallkarte auf dem Sperrbildschirm', 'Pilot, Lizenz, Notfallkontakte') + sw('olm', 'Mit Notfallinfo', 'Blutgruppe, Allergien') +
      '<div class="dim" style="font-size:12px;margin-top:8px;line-height:1.45">Die Notfallkarte ist ohne Entsperren lesbar, solange aufgezeichnet wird. Daten unter Mehr › Pilot. In den Handy-Einstellungen muss für den Sperrbildschirm „Alle Benachrichtigungsinhalte“ gewählt sein. Höhen- und Luftraumwarnung nutzen die GPS-Höhe, ohne Gewähr.</div></div>')
    d.appendChild(so)
    const sync = () => {
      $('#osnd', so).checked = RO.snd; $('#ovol', so).value = RO.vol; $('#ocl', so).value = RO.climb; $('#osk', so).value = RO.sink
      $('#oce', so).value = RO.ceil || ''; $('#ofl', so).value = RO.floor || ''; $('#ovi', so).checked = RO.vibe; $('#oair', so).checked = RO.airOn; $('#olk', so).checked = RO.lock !== false; $('#ochk', so).checked = RO.pre !== false; $('#osys', so).checked = RO.sys !== false; $('#oshr', so).checked = RO.shr !== false; $('#olm', so).checked = RO.lkMed !== false; $('#olm', so).disabled = RO.lock === false
      $('#ovolv', so).textContent = RO.vol + ' %'; $('#oclv', so).textContent = '+' + (+RO.climb).toFixed(1) + ' m/s'; $('#oskv', so).textContent = (+RO.sink).toFixed(1) + ' m/s'
    }
    sync(); pushOpts()
    const bind = (id, key, conv) => { $(id, so).oninput = (e) => { RO[key] = conv(e.target); sync(); pushOpts() } }
    bind('#osnd', 'snd', (t) => t.checked); bind('#ovol', 'vol', (t) => +t.value); bind('#ocl', 'climb', (t) => +t.value); bind('#osk', 'sink', (t) => +t.value)
    bind('#oce', 'ceil', (t) => +t.value || 0); bind('#ofl', 'floor', (t) => +t.value || 0); bind('#ovi', 'vibe', (t) => t.checked); bind('#oair', 'airOn', (t) => t.checked); bind('#olk', 'lock', (t) => t.checked); bind('#ochk', 'pre', (t) => t.checked); bind('#osys', 'sys', (t) => t.checked); bind('#oshr', 'shr', (t) => t.checked); bind('#olm', 'lkMed', (t) => t.checked)
    $('#otu', so).onclick = () => { try { Android.recTest(3) } catch (e) { /* egal */ } }
    $('#otd', so).onclick = () => { try { Android.recTest(-3.5) } catch (e) { /* egal */ } }
    try { const s0 = recSt(); $('#obaro', so).textContent = s0.baro ? 'Luftdrucksensor gefunden – das Vario misst damit genauer als per GPS.' : 'Kein Luftdrucksensor gefunden – das Vario wird aus der GPS-Höhe berechnet (träger).' } catch (e) { /* egal */ }
    paint(); recTimer = setInterval(paint, 1000)
  }

  function pickCompare() {
    const others = mem.filter((x) => x.id !== cur.r.id && x.fixes && x.fixes.length > 20).slice(0, 40)
    if (!others.length) { toast('Kein anderer Flug zum Vergleichen vorhanden'); return }
    const m = el('<div class="modal"><div class="card" style="max-height:80vh;overflow:auto"><b>Vergleichen mit …</b><div id="cpl"></div><button class="btn ghost" id="cpx" style="width:100%;margin-top:8px">Abbrechen</button></div></div>')
    document.body.appendChild(m)
    const l = $('#cpl', m)
    others.forEach((o) => { const b = el('<button class="mrow" style="width:100%;text-align:left"><div><b>' + esc(o.site || 'Flug') + '</b><div class="dim" style="font-size:13px">' + fmtDate(o.summary.takeoffTimeMs) + ' · ' + fmtDur(o.summary.durationS) + '</div></div></button>'); b.onclick = () => { m.remove(); openCompare(o) }; l.appendChild(b) })
    $('#cpx', m).onclick = () => m.remove()
  }
  function openCompare(o2) {
    const A = { r: cur.r, fixes: cur.fixes, a: cur.a }, fb = toFixes(o2), B = { r: o2, fixes: fb, a: FBCore.analyze(fb) }
    const d = el('<div id="cmpview" class="recv" style="z-index:8"><header id="top"><h1>Flugvergleich</h1><button class="btn ghost sm" id="cmx">Schließen</button></header><div class="recb"></div></div>')
    document.body.appendChild(d); $('#cmx', d).onclick = () => d.remove()
    const b = $('.recb', d), cv = el('<canvas class="map"></canvas>'); b.appendChild(cv)
    const C = ['#ffb703', '#3da9fc']
    const seg = (X) => X.fixes.slice(X.a.summary.takeoffIdx, X.a.summary.landingIdx + 1)
    const m = new TileMap(cv, (ctx, map) => {
      ;[A, B].forEach((X, k) => { ctx.strokeStyle = C[k]; ctx.lineWidth = 3; ctx.lineCap = 'round'; ctx.beginPath(); seg(X).forEach((f, i) => { const p = map.project(f.lat, f.lon); i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]) }); ctx.stroke() })
    })
    const pts = []; for (const X of [A, B]) seg(X).filter((_, i) => i % 5 === 0).forEach((f) => pts.push([f.lat, f.lon]))
    requestAnimationFrame(() => m.fit(pts, 50))
    const row = (l, f) => '<tr><td class="dim">' + l + '</td><td>' + f(A) + '</td><td>' + f(B) + '</td></tr>'
    const S = (X) => X.a.summary, xb = (X) => { try { const t = FBXC.score(X.fixes, S(X).takeoffIdx, S(X).landingIdx); return t.length ? t[0].km : 0 } catch (e) { return 0 } }
    const wd = (X) => { const w = FBXC.wind(X.fixes, X.a.thermals); return w ? FBXC.dirTxt(w.from) + ' ' + Math.round(w.kmh) + ' km/h' : '–' }
    b.appendChild(el('<div class="row" style="margin:8px 0;gap:14px"><span style="color:' + C[0] + '">● ' + fmtDate(S(A).takeoffTimeMs) + '</span><span style="color:' + C[1] + '">● ' + fmtDate(S(B).takeoffTimeMs) + '</span></div>'))
    b.appendChild(el('<div class="card"><table><tr><th></th><th style="color:' + C[0] + '">Flug 1</th><th style="color:' + C[1] + '">Flug 2</th></tr>' +
      row('Platz', (X) => esc(X.r.site || '–')) + row('Dauer', (X) => fmtDur(S(X).durationS)) + row('Strecke', (X) => km(S(X).trackLengthM)) + row('Beste Strecke', (X) => num(xb(X), 1) + ' km') +
      row('Max. Höhe', (X) => Math.round(S(X).maxAlt) + ' m') + row('Höhengewinn', (X) => Math.round(S(X).totalClimb) + ' m') + row('Bestes Steigen', (X) => '+' + num(S(X).maxClimb, 1) + ' m/s') + row('Stärkstes Sinken', (X) => num(S(X).maxSink, 1) + ' m/s') +
      row('Thermiken', (X) => X.a.thermals.length) + row('Kreisanteil', (X) => num(S(X).circlingShare * 100, 0) + ' %') + row('Ø Geschwindigkeit', (X) => num(S(X).avgSpeedKmh, 0) + ' km/h') + row('Wind (Schätzung)', wd) + '</table></div>'))
  }

  function tabInfo(body) {
    const { r, fixes, a } = cur, s = a.summary
    body.appendChild(el('<div class="card"><div class="big">' + fmtDate(s.takeoffTimeMs) + '</div><div class="dim">' + fmtTime(s.takeoffTimeMs) + ' – ' + fmtTime(s.landingTimeMs) + ' · ' + fmtDur(s.durationS) + '</div></div>'))
    body.appendChild(el('<div class="grid">' + kv(km(s.trackLengthM), 'Strecke') + kv(km(s.straightDistM), 'Luftlinie Start–Landung') + kv(Math.round(s.takeoffAlt) + ' → ' + Math.round(s.landingAlt) + ' m', 'Start → Landung') + kv(Math.round(s.maxAlt) + ' m', 'höchster Punkt') +
      kv('+' + num(s.maxClimb, 1) + ' m/s', 'bestes Steigen') + kv(num(s.maxSink, 1) + ' m/s', 'stärkstes Sinken') + kv(Math.round(s.totalClimb) + ' m', 'Höhengewinn gesamt') + kv(num(s.circlingShare * 100, 0) + ' %', 'Kreisanteil') + kv(num(s.avgSpeedKmh, 0) + ' km/h', 'Ø Geschwindigkeit') + kv(km(s.maxDistFromTakeoffM), 'weiteste Entfernung vom Start') + (r.heading ? kv(r.heading, 'Startrichtung') : '') + (r.landing ? kv(r.landing, 'Landeplatz') : '') + '</div>'))
    {
      const sc = xcScore(), wd = FBXC.wind(fixes, a.thermals)
      let x = '<div class="card"><b>Streckenwertung (Schätzung)</b>'
      if (sc.length && sc[0].km > 0.5) {
        x += '<table><tr><th>Art</th><th>km</th><th>Punkte</th></tr>' + sc.map((o, i) => '<tr' + (i === 0 ? ' style="font-weight:700;color:var(--acc)"' : '') + '><td>' + o.name + '</td><td>' + num(o.km, 1) + '</td><td>' + num(o.points, 1) + '</td></tr>').join('') + '</table>'
        x += '<div class="dim" style="font-size:12px;margin-top:6px">Wendepunkte automatisch gewählt, Faktoren 1,0 / 1,2 / 1,4 je km wie bei XContest. Dreiecke ohne Prüfung des Start-Ziel-Abstands – eine Schätzung, kein Wettkampfergebnis. Die Strecke lässt sich auf der Karte einblenden.</div>'
      } else x += '<div class="dim">Zu kurz für eine Wertung.</div>'
      x += '</div>'
      body.appendChild(el(x))
      body.appendChild(el('<div class="card"><b>Windschätzung</b>' + (wd ? '<div class="big" style="margin-top:4px">' + FBXC.dirTxt(wd.from) + ' · ' + Math.round(wd.kmh) + ' km/h</div><div class="dim" style="font-size:13px">Wind aus ' + Math.round(wd.from) + '° im Mittel der Thermikkreise (' + wd.n + ' Thermik' + (wd.n > 1 ? 'en' : '') + '). Grobe Schätzung aus dem Versatz der Kreise.</div>' : '<div class="dim">Keine Thermikkreise mit genug Drehungen – keine Schätzung möglich.</div>') + '</div>'))
      if (FBAir.status().n) {
        let ar = []; try { ar = FBAir.scan(FBAir.inBox(s.takeoffLat, s.takeoffLon, 1.5), fixes, s.takeoffAlt, s.takeoffIdx, s.landingIdx) } catch (e) { /* egal */ }
        body.appendChild(el('<div class="card"><b>Luftraum-Prüfung</b>' + (ar.length ? '<table><tr><th>Luftraum</th><th>Uhr</th><th>Dauer</th></tr>' + ar.map((o) => '<tr><td>' + esc(FBAir.desc(o.s)) + '</td><td>' + fmtTime(o.t0) + '</td><td>' + fmtDur((o.t1 - o.t0) / 1000) + '</td></tr>').join('') + '</table><div class="dim" style="font-size:12px;margin-top:6px">Flugweg lag in diesen Lufträumen (GPS-Höhe, Grenzen „AGL“ ab Starthöhe gerechnet). Hinweis ohne Gewähr.</div>' : '<div class="dim">Keine Durchflüge in den geladenen Lufträumen gefunden (ohne Gewähr – nur geladene Regionen werden geprüft).</div>') + '</div>'))
      }
      const cb = el('<button class="btn ghost" style="width:100%;margin:6px 0">Mit anderem Flug vergleichen …</button>'); cb.onclick = () => pickCompare(); body.appendChild(cb)
    }
    if (!s.detectedTakeoff) body.appendChild(el('<div class="card dim">Hinweis: Start/Landung konnten nicht sicher erkannt werden; es wird der ganze Track ausgewertet.</div>'))
    let h = '<div class="card"><b>Thermiken (' + a.thermals.length + ')</b><table><tr><th>#</th><th>Uhr</th><th>Gewinn</th><th>Ø m/s</th><th>Dreh.</th><th>Richt.</th></tr>'
    a.thermals.forEach((t, i) => { h += '<tr><td>' + (i + 1) + '</td><td>' + fmtTime(fixes[t.startIdx].t) + '</td><td>+' + Math.round(t.gain) + ' m</td><td>' + num(t.avgClimb, 1) + '</td><td>' + num(t.turns, 1) + '</td><td>' + ({ LEFT: 'links', RIGHT: 'rechts', MIXED: 'gemischt' }[t.direction]) + '</td></tr>' })
    body.appendChild(el(h + '</table></div>'))
    if (a.soaring && a.soaring.length) {
      h = '<div class="card"><b>Hangflug (' + a.soaring.length + ')</b><table><tr><th>#</th><th>Uhr</th><th>Dauer</th><th>Höhenband</th></tr>'
      a.soaring.forEach((x, i) => { h += '<tr><td>' + (i + 1) + '</td><td>' + fmtTime(fixes[x.startIdx].t) + '</td><td>' + fmtDur(x.durationS) + '</td><td>' + Math.round(x.minAlt) + '–' + Math.round(x.maxAlt) + ' m</td></tr>' })
      body.appendChild(el(h + '</table></div>'))
    }
    h = '<div class="card"><b>Gleitflüge (' + a.glides.length + ')</b><table><tr><th>#</th><th>Dauer</th><th>Strecke</th><th>Verlust</th><th>GZ</th><th>km/h</th></tr>'
    a.glides.forEach((g, i) => { h += '<tr><td>' + (i + 1) + '</td><td>' + fmtDur(g.durationS) + '</td><td>' + km(g.distanceM) + '</td><td>' + Math.round(g.heightLoss) + ' m</td><td>' + (g.ratio ? num(g.ratio, 1) : '–') + '</td><td>' + num(g.avgSpeedKmh, 0) + '</td></tr>' })
    body.appendChild(el(h + '</table></div>'))
    const sites = [...new Set(mem.map((x) => x.site).filter(Boolean))], gl = [...new Set(mem.map((x) => x.glider).filter(Boolean))]
    const f = el('<div class="card"><label>Startplatz / Gelände</label><input id="fsite" list="dlsite" value="' + esc(r.site) + '"><datalist id="dlsite">' + sites.map((x) => '<option value="' + esc(x) + '">').join('') + '</datalist>' +
      '<label>Fluggebiet des Startplatzes</label><input id="far" list="dlar" value="' + esc((SET().areas || {})[r.site] || '') + '" placeholder="' + esc(areaName(r) || 'automatisch') + '"><datalist id="dlar">' + [...new Set(Object.values(SET().areas || {}))].map((x) => '<option value="' + esc(x) + '">').join('') + '</datalist>' +
      '<label>Landeplatz</label><input id="flp" list="dllp" value="' + esc(r.landing || '') + '"><datalist id="dllp">' + [...new Set(mem.map((x) => x.landing).filter(Boolean))].map((x) => '<option value="' + esc(x) + '">').join('') + '</datalist>' +
      '<label>Schirm</label><input id="fgl" list="dlgl" value="' + esc(r.glider) + '"><datalist id="dlgl">' + gl.map((x) => '<option value="' + esc(x) + '">').join('') + '</datalist>' +
      '<label>Notiz</label><textarea id="fnote" rows="3">' + esc(r.note) + '</textarea><div class="row"><button class="btn" id="fsave">Speichern</button></div></div>')
    body.appendChild(f)
    $('#fsave').onclick = async () => { r.site = $('#fsite').value.trim(); if (r.site) setAreaForSite(r.site, $('#far').value.trim()); r.glider = $('#fgl').value.trim(); r.note = $('#fnote').value; const lp = $('#flp').value.trim(), nl = await nameLanding(r, lp); toast(nl > 1 ? 'Gespeichert · Landeplatz für ' + nl + ' Flüge gesetzt' : 'Gespeichert'); $('#detail h1').textContent = r.site || 'Flug' }
    // Wetter am Start (Open-Meteo, gespeichert am Flug)
    {
      const wc = el('<div class="card"><b>Wetter am Start</b><div id="wxb" style="margin-top:6px"></div></div>'); body.appendChild(wc)
      const showWx = () => { const w = r.wx, b = $('#wxb', wc); if (w) { b.innerHTML = '<div>' + Math.round(w.t) + ' °C · Wind ' + FBXC.dirTxt(w.wd) + ' ' + Math.round(w.ws) + ' km/h (Böen ' + Math.round(w.g) + ') · Bewölkung ' + Math.round(w.c) + ' % · Niederschlag ' + num(w.p, 1) + ' mm</div>' + (() => { const we = FBXC.wind(fixes, a.thermals); if (!we) return ''; const df = Math.abs(((we.from - w.wd + 540) % 360) - 180); return '<div style="margin-top:8px"><b>Im Flug geschätzt:</b> ' + FBXC.dirTxt(we.from) + ' ' + Math.round(we.kmh) + ' km/h in Thermikhöhe</div><div class="dim" style="font-size:12px">Gegenüber dem Modell am Boden: ' + (df <= 30 ? 'ähnliche Richtung' : 'Richtung weicht um ca. ' + Math.round(df) + '° ab') + ', ' + (we.kmh >= w.ws ? 'stärker um ' : 'schwächer um ') + Math.round(Math.abs(we.kmh - w.ws)) + ' km/h. Mit der Höhe nimmt der Wind meist zu und dreht.</div>' })() + '<div class="dim" style="font-size:12px;margin-top:6px">Modellwerte von Open-Meteo für die Startstunde, keine Messung am Platz.</div>' } else { b.innerHTML = '<button class="btn ghost" id="wxgo">Wetter laden</button>'; $('#wxgo', b).onclick = loadWx } }
      const loadWx = async () => {
        const b = $('#wxb', wc); b.innerHTML = '<span class="dim">lädt …</span>'
        try {
          const d = new Date(s.takeoffTimeMs), day = new Date(s.takeoffTimeMs - 0).toISOString().slice(0, 10), old = Date.now() - s.takeoffTimeMs > 85 * 864e5
          const q = 'latitude=' + s.takeoffLat + '&longitude=' + s.takeoffLon + '&start_date=' + new Date(s.takeoffTimeMs - 864e5).toISOString().slice(0, 10) + '&end_date=' + new Date(s.takeoffTimeMs + 864e5).toISOString().slice(0, 10) + '&hourly=temperature_2m,cloud_cover,precipitation,wind_speed_10m,wind_direction_10m,wind_gusts_10m&wind_speed_unit=kmh&timezone=UTC'
          const rr = await http({ url: (old ? 'https://archive-api.open-meteo.com/v1/archive?' : 'https://api.open-meteo.com/v1/forecast?') + q, method: 'GET', headers: { Accept: 'application/json' } })
          if (rr.status !== 200) throw new Error('HTTP ' + rr.status)
          const j = JSON.parse(rr.body).hourly, tgt = Math.round(s.takeoffTimeMs / 36e5) * 36e5
          const i = j.time.findIndex((x) => Date.parse(x + 'Z') === tgt); if (i < 0 || j.wind_speed_10m[i] == null) throw new Error('keine Daten für diesen Tag')
          r.wx = { t: j.temperature_2m[i], ws: j.wind_speed_10m[i], wd: j.wind_direction_10m[i], g: j.wind_gusts_10m[i], c: j.cloud_cover[i], p: j.precipitation[i] }
          await save(r); showWx()
        } catch (e) { b.innerHTML = '<span class="dim">Wetter nicht geladen (' + esc(e.message) + ')</span> <button class="btn ghost sm" id="wxgo">Nochmal</button>'; $('#wxgo', b).onclick = loadWx }
      }
      showWx()
    }
    // Fotos zum Flug (verkleinert, höchstens 6)
    {
      const pc = el('<div class="card"><b>Fotos</b><div id="phg" class="row" style="flex-wrap:wrap;gap:6px;margin:8px 0"></div><button class="btn ghost" id="phadd">Foto hinzufügen</button><input type="file" id="phin" accept="image/*" multiple hidden></div>'); body.appendChild(pc)
      const draw = () => {
        const g = $('#phg', pc); g.innerHTML = ''
        ;(r.photos || []).forEach((u, i) => { const im = el('<img src="' + u + '" style="width:30%;aspect-ratio:1;object-fit:cover;border-radius:10px">'); im.onclick = () => { const m = el('<div class="modal" style="flex-direction:column;gap:10px"><img src="' + u + '" style="max-width:100%;max-height:75vh;border-radius:10px"><div class="row"><button class="btn ghost" id="pdel" style="color:#ff5a5f">Löschen</button><button class="btn ghost" id="pcl">Schließen</button></div></div>'); document.body.appendChild(m); $('#pcl', m).onclick = () => m.remove(); $('#pdel', m).onclick = async () => { r.photos.splice(i, 1); await save(r); m.remove(); draw() } }; g.appendChild(im) })
        $('#phadd', pc).style.display = (r.photos || []).length >= 6 ? 'none' : ''
      }
      const shrink = (file) => new Promise((res) => { const url = URL.createObjectURL(file), im = new Image(); im.onload = () => { const k = Math.min(1, 1024 / Math.max(im.width, im.height)), c = document.createElement('canvas'); c.width = Math.round(im.width * k); c.height = Math.round(im.height * k); c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); URL.revokeObjectURL(url); res(c.toDataURL('image/jpeg', 0.8)) }; im.onerror = () => res(null); im.src = url })
      $('#phadd', pc).onclick = () => $('#phin', pc).click()
      $('#phin', pc).onchange = async (e) => { r.photos = r.photos || []; for (const f of [...e.target.files]) { if (r.photos.length >= 6) break; const u = await shrink(f); if (u) r.photos.push(u) } await save(r); draw() }
      draw()
    }
    {
      const fc = el('<div class="card"><b>Flugprotokoll</b><div class="dim" style="font-size:13px;margin:4px 0 8px">Eine Seite mit Daten, Streckenkarte und Höhenprofil, zum Beispiel für Verein, Versicherung oder Wettkampf.</div><div class="row" style="gap:8px"><button class="btn ghost" id="fpsv">PDF speichern</button><button class="btn ghost" id="fpsh">PDF teilen</button></div></div>'); body.appendChild(fc)
      const mk = () => { try { return { name: 'Flugprotokoll-' + new Date(s.takeoffTimeMs).toISOString().slice(0, 10) + (r.site ? '-' + r.site.replace(/[^A-Za-z0-9ÄÖÜäöüß]+/g, '_') : '') + '.pdf', data: btoa(flightPdf(r, fixes, a)) } } catch (e) { toast('PDF nicht möglich: ' + e.message); return null } }
      $('#fpsv', fc).onclick = () => { const f = mk(); if (!f) return; if (window.Android && Android.saveFile) Android.saveFile(f.name, 'application/pdf', f.data); else { const a2 = document.createElement('a'); a2.href = 'data:application/pdf;base64,' + f.data; a2.download = f.name; a2.click() } }
      $('#fpsh', fc).onclick = () => { const f = mk(); if (f) share(f.name, 'application/pdf', f.data) }
    }
    const ex = el('<div class="card"><div class="row"><button class="btn ghost" id="eigc">IGC speichern</button><button class="btn ghost" id="egpx">GPX speichern</button></div><div class="row" style="margin-top:8px"><button class="btn ghost" id="sigc">IGC teilen</button><button class="btn ghost" id="sgpx">GPX teilen</button></div><div class="row" style="margin-top:8px"><button class="btn ghost" id="edel" style="color:#ff5a5f">Flug löschen</button></div></div>')
    body.appendChild(ex)
    const out = (name, mime, txt) => { const b64 = btoa(unescape(encodeURIComponent(txt))); if (window.Android && Android.saveFile) Android.saveFile(name, mime, b64); else { const a2 = document.createElement('a'); a2.href = 'data:' + mime + ';base64,' + b64; a2.download = name; a2.click() } }
    const base = new Date(s.takeoffTimeMs).toISOString().slice(0, 10) + (r.site ? '-' + r.site.replace(/[^A-Za-z0-9ÄÖÜäöüß]+/g, '_') : '')
    $('#eigc').onclick = () => out(base + '.igc', 'application/octet-stream', FBCore.writeIgc(fixes, '', r.glider))
    $('#sigc').onclick = () => share(base + '.igc', 'application/octet-stream', b64(FBCore.writeIgc(fixes, '', r.glider)))
    $('#sgpx').onclick = () => share(base + '.gpx', 'application/gpx+xml', b64(FBCore.writeGpx(fixes, r.site || 'Flug')))
    $('#egpx').onclick = () => out(base + '.gpx', 'application/gpx+xml', FBCore.writeGpx(fixes, r.site || 'Flug'))
    $('#edel').onclick = async () => { if (!(await ask('Diesen Flug löschen? Beim Abgleich mit Meine Touren kommt er nicht zurück.', 'Löschen', true))) return; await deleteFlights([r]); closeDetail() }
  }

  // ---------- Start ----------
  document.querySelectorAll('#tabs button').forEach((b) => (b.onclick = () => { if (b.dataset.tab === 'rec') { if (window.Android && Android.recStart) openRec(); else toast('Aufzeichnen geht nur in der Android-App'); return } tab = b.dataset.tab; render() }))
  open().then(loadAll).then(() => (window.FBSites ? FBSites.init() : 0)).then(() => (window.FBAir ? FBAir.init().catch(() => 0) : 0)).then(() => { render(); gearRemind(); syncMT(true) }).catch((e) => { $('#view').textContent = 'Speicherfehler: ' + e })
})()
