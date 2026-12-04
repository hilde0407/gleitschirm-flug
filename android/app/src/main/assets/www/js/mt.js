/* Anbindung an „Meine Touren“ (eigener Server): Anmeldung, Gleitschirm-Flüge laden. Nur lesend.
   http(q) → Promise {status, headers, body}; q = {url, method, headers, body}. In der App kommt http aus der Java-Hülle (Android.http),
   in Node-Tests ein fetch. Der Server kennt die Sportart „paraglide“ (Gleitschirm); die Uhr lädt Flüge mit dieser Sportart hoch. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory()
  else root.FBMT = factory()
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict'
  const COOKIE = 'kh_session', SPORT = 'paraglide'

  function base(raw) {
    let s = String(raw || '').trim()
    if (!s) throw new Error('Bitte die Adresse von Meine Touren eintragen')
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = 'https://' + s
    let u; try { u = new URL(s) } catch (e) { u = null }
    if (!u || !/^https?:$/.test(u.protocol) || !u.hostname) throw new Error('Das ist keine gültige Adresse')
    return u.protocol + '//' + u.host
  }
  const hdr = (h, k) => { for (const x of Object.keys(h || {})) if (x.toLowerCase() === k) return h[x]; return '' }
  const parse = (b) => { try { return JSON.parse(b) } catch (e) { return null } }
  const detail = (r, d) => { const j = parse(r.body); return j && typeof j.detail === 'string' && j.detail ? j.detail : d }

  async function call(http, b, path, o) {
    o = o || {}
    const headers = { Accept: 'application/json' }
    if (o.token) headers.Cookie = COOKIE + '=' + o.token
    const q = { url: b + path, method: o.method || 'GET', headers }
    if (o.json) { q.body = JSON.stringify(o.json); headers['Content-Type'] = 'application/json' }
    try { return await http(q) } catch (e) { throw new Error('Meine Touren ist unter ' + b + ' nicht erreichbar (WLAN/Tailscale prüfen)') }
  }
  function finish(b, r) {
    const m = new RegExp('(?:^|[;,\\s])' + COOKIE + '=([^;,\\s]+)').exec(String(hdr(r.headers, 'set-cookie')))
    if (!m) throw new Error('Anmeldung geklappt, aber der Server lieferte keine Sitzung')
    const u = (parse(r.body) || {}).user || {}
    return { base: b, name: u.name || '', token: m[1] }
  }
  /** Gibt das Konto zurück oder {need2fa, ticket, base}. */
  async function login(http, rawBase, name, pw) {
    const b = base(rawBase)
    const me = await call(http, b, '/api/me'), mj = parse(me.body)
    if (me.status === 401) throw new Error('Der Server ist nur mit gemeinsamem Passwort geschützt – bitte Benutzerverwaltung einrichten')
    if (me.status !== 200 || !mj || typeof mj.users_enabled !== 'boolean') throw new Error('Unter ' + b + ' antwortet kein „Meine Touren“')
    if (!mj.users_enabled) return { base: b, name: '', token: '', open: true }
    if (!String(name || '').trim() || !pw) throw new Error('Bitte Name und Passwort eintragen')
    const r = await call(http, b, '/api/login', { method: 'POST', json: { name: String(name).trim(), password: pw } })
    if (r.status !== 200) throw new Error(detail(r, 'Anmeldung nicht möglich (HTTP ' + r.status + ')'))
    const j = parse(r.body) || {}
    if (j.need_2fa) return { need2fa: true, ticket: j.ticket, base: b }
    return finish(b, r)
  }
  async function login2fa(http, b, ticket, code) {
    const r = await call(http, b, '/api/login/2fa', { method: 'POST', json: { ticket, code: String(code || '').trim() } })
    if (r.status !== 200) throw new Error(detail(r, 'Der Code stimmt nicht'))
    return finish(b, r)
  }
  async function get(http, acc, path) {
    const r = await call(http, acc.base, path, { token: acc.token })
    if (r.status === 401) { const e = new Error('Anmeldung abgelaufen – bitte neu anmelden'); e.relogin = true; throw e }
    return r
  }
  /** Alle Gleitschirm-Flüge der Tourenliste. */
  async function flights(http, acc) {
    const r = await get(http, acc, '/api/tours')
    if (r.status !== 200) throw new Error(detail(r, 'Tourenliste: HTTP ' + r.status))
    const l = parse(r.body)
    if (!Array.isArray(l)) throw new Error('Unerwartete Antwort des Servers')
    return l.filter((t) => t && t.id != null && t.start_ts && t.sport === SPORT)
  }
  async function gpx(http, acc, id) {
    const r = await get(http, acc, '/api/tours/' + encodeURIComponent(id) + '/gpx')
    if (r.status === 404) return null
    if (r.status !== 200) throw new Error('Strecke: HTTP ' + r.status)
    return r.body
  }
  async function logout(http, acc) {
    if (acc && acc.token) { try { await call(http, acc.base, '/api/logout', { method: 'POST', token: acc.token }) } catch (e) { /* offline */ } }
  }
  return { base, login, login2fa, flights, gpx, logout, SPORT }
})
