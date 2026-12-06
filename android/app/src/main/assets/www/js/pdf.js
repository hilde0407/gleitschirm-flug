// Minimaler PDF-Schreiber (Helvetica, A4 quer) für das Flugbuch. Keine Bibliothek nötig.
;(function (root) {
  'use strict'
  const W = 842, H = 595
  // Zeichenbreiten Helvetica (Näherung in 1/1000 em): Ziffern 556, Leerzeichen 278, Großbuchstaben ~680, Kleinbuchstaben ~520
  const cw = (c) => (c === ' ' ? 278 : /[0-9]/.test(c) ? 556 : /[A-Z]/.test(c) ? 680 : /[ilIjt.,:;'|!]/.test(c) ? 260 : /[mwMW]/.test(c) ? 800 : 520)
  const width = (s, sz) => { let w = 0; for (const c of s) w += cw(c); return w * sz / 1000 }
  const cut = (s, max, sz) => { s = String(s == null ? '' : s); if (width(s, sz) <= max) return s; while (s.length > 1 && width(s + '…', sz) > max) s = s.slice(0, -1); return s + '…' }
  // Text nach WinAnsi (Latin-1-Bereich reicht für Deutsch/Französisch/Italienisch); Rest -> ?
  const esc = (s) => { let o = ''; for (const c of String(s)) { const n = c.charCodeAt(0); if (c === '(' || c === ')' || c === '\\') o += '\\' + c; else if (n === 0x2192) o += '->'; else if (n === 0x2026) o += '\\205'; else if (n < 32) o += ' '; else if (n < 128) o += c; else if (n < 256) o += '\\' + n.toString(8).padStart(3, '0'); else o += '?' } return o }

  /** rows: [{cells:[...], bold?:bool, fill?:bool}] ; cols: [{h, w, align}] ; Rückgabe: String (Latin-1, Bytes) */
  function table(opt) {
    const pages = []; let cur = null, y = 0
    const newPage = (first) => {
      cur = []; pages.push(cur)
      cur.push('0.07 0.16 0.28 rg 0 ' + (H - 54) + ' ' + W + ' 54 re f')
      cur.push('BT /F2 16 Tf 1 1 1 rg 30 ' + (H - 34) + ' Td (' + esc(opt.title) + ') Tj ET')
      cur.push('BT /F1 9 Tf 0.85 0.9 1 rg ' + (W - 30 - width(opt.sub || '', 9)) + ' ' + (H - 30) + ' Td (' + esc(opt.sub || '') + ') Tj ET')
      y = H - 54 - 22; head()
    }
    const head = () => {
      let x = 30; cur.push('0.9 0.92 0.95 rg 30 ' + (y - 5) + ' ' + (W - 60) + ' 18 re f')
      for (const c of opt.cols) { const tx = c.align === 'r' ? x + c.w - 4 - width(c.h, 8) : x + 3; cur.push('BT /F2 8 Tf 0 g ' + tx.toFixed(1) + ' ' + y + ' Td (' + esc(c.h) + ') Tj ET'); x += c.w }
      y -= 18
    }
    newPage(true)
    for (const r of opt.rows) {
      if (y < 60) { foot(); newPage() }
      let x = 30
      if (r.fill) cur.push('0.95 0.96 0.98 rg 30 ' + (y - 4) + ' ' + (W - 60) + ' 14 re f')
      opt.cols.forEach((c, i) => { const s = cut(r.cells[i], c.w - 6, 8.5); const tx = c.align === 'r' ? x + c.w - 4 - width(s, 8.5) : x + 3; cur.push('BT /' + (r.bold ? 'F2' : 'F1') + ' 8.5 Tf 0 g ' + tx.toFixed(1) + ' ' + y + ' Td (' + esc(s) + ') Tj ET'); x += c.w })
      cur.push('0.85 0.87 0.9 RG 0.4 w 30 ' + (y - 5) + ' m ' + (W - 30) + ' ' + (y - 5) + ' l S')
      y -= 14
    }
    function foot() { cur.push('BT /F1 8 Tf 0.4 g 30 24 Td (' + esc(opt.foot || '') + ') Tj ET') }
    if (opt.sign) { if (y < 110) { foot(); newPage() } y -= 30; cur.push('0 g 0.5 w 30 ' + y + ' m 300 ' + y + ' l S 400 ' + y + ' m 700 ' + y + ' l S'); cur.push('BT /F1 8 Tf 0.3 g 30 ' + (y - 11) + ' Td (Ort, Datum) Tj ET BT /F1 8 Tf 400 ' + (y - 11) + ' Td (' + esc(opt.sign) + ') Tj ET') }
    foot()
    // Objekte
    const objs = []; const add = (s) => { objs.push(s); return objs.length }
    add('<< /Type /Catalog /Pages 2 0 R >>'); add(null)
    const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'), f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>')
    const kids = []
    pages.forEach((p, i) => {
      const txt = p.concat(['BT /F1 8 Tf 0.4 g ' + (W - 80) + ' 24 Td (Seite ' + (i + 1) + ' von ' + pages.length + ') Tj ET']).join('\n')
      const c = add('<< /Length ' + txt.length + ' >>\nstream\n' + txt + '\nendstream')
      kids.push(add('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + W + ' ' + H + '] /Resources << /Font << /F1 ' + f1 + ' 0 R /F2 ' + f2 + ' 0 R >> >> /Contents ' + c + ' 0 R >>'))
    })
    objs[1] = '<< /Type /Pages /Kids [' + kids.map((k) => k + ' 0 R').join(' ') + '] /Count ' + kids.length + ' >>'
    let out = '%PDF-1.4\n', off = []
    objs.forEach((o, i) => { off.push(out.length); out += (i + 1) + ' 0 obj\n' + o + '\nendobj\n' })
    const xr = out.length
    out += 'xref\n0 ' + (objs.length + 1) + '\n0000000000 65535 f \n' + off.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('') + 'trailer\n<< /Size ' + (objs.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + xr + '\n%%EOF'
    return out
  }

  /** Flugprotokoll: eine A4-Seite hochkant, alles als Vektorgrafik (Kopf, Daten, Streckenkarte, Höhenprofil, Notizen). opt: {title, sub, facts:[[label,wert]], track:[[lat,lon]], vario:[m/s je Punkt], thermals:[[lat,lon]], start:[lat,lon], landing:[lat,lon], prof:[[min,hoehe]], notes:[zeilen], pilot:[zeilen], foot} */
  function flight(opt) {
    const PW = 595, PH = 842, c = []
    const T = (x, y, t, sz, bold, g) => c.push('BT /' + (bold ? 'F2' : 'F1') + ' ' + sz + ' Tf ' + (g == null ? '0' : g) + ' g ' + x.toFixed(1) + ' ' + y.toFixed(1) + ' Td (' + esc(t) + ') Tj ET')
    c.push('0.07 0.16 0.28 rg 0 ' + (PH - 60) + ' ' + PW + ' 60 re f')
    T(30, PH - 30, opt.title, 18, true, 1); T(30, PH - 48, opt.sub || '', 10, false, 0.85)
    // Daten in zwei Spalten
    let y = PH - 84; const fx = opt.facts || [], half = Math.ceil(fx.length / 2)
    fx.forEach((f, i) => { const col = i < half ? 0 : 1, row = i < half ? i : i - half, x = 30 + col * 270, yy = y - row * 17; T(x, yy, f[0], 9, false, 0.4); T(x + 108, yy, cut(f[1], 150, 10), 10, true) })
    y -= half * 17 + 12
    // Streckenkarte
    const MX = 30, MW = PW - 60, MH = 250, MY = y - MH
    c.push('0.93 0.95 0.97 rg ' + MX + ' ' + MY + ' ' + MW + ' ' + MH + ' re f 0.75 0.8 0.85 RG 0.6 w ' + MX + ' ' + MY + ' ' + MW + ' ' + MH + ' re S')
    const tr = opt.track || []
    if (tr.length > 1) {
      let la0 = 90, la1 = -90, lo0 = 180, lo1 = -180
      for (const p of tr) { la0 = Math.min(la0, p[0]); la1 = Math.max(la1, p[0]); lo0 = Math.min(lo0, p[1]); lo1 = Math.max(lo1, p[1]) }
      const k = Math.cos((la0 + la1) / 2 * Math.PI / 180), dx = Math.max(1e-6, (lo1 - lo0) * k), dy = Math.max(1e-6, la1 - la0), pad = 24
      const sc = Math.min((MW - 2 * pad) / dx, (MH - 2 * pad) / dy), ox = MX + MW / 2 - dx * sc / 2, oy = MY + MH / 2 - dy * sc / 2
      const P = (la, lo) => [ox + (lo - lo0) * k * sc, oy + (la - la0) * sc]
      // Raster alle 1/4 der kurzen Seite, grau
      c.push('0.86 0.88 0.9 RG 0.4 w')
      for (let i = 1; i < 4; i++) { c.push(MX + ' ' + (MY + MH * i / 4).toFixed(1) + ' m ' + (MX + MW) + ' ' + (MY + MH * i / 4).toFixed(1) + ' l S'); c.push((MX + MW * i / 4).toFixed(1) + ' ' + MY + ' m ' + (MX + MW * i / 4).toFixed(1) + ' ' + (MY + MH) + ' l S') }
      // Spur nach Steigen/Sinken in drei Farben
      const cls = [[], [], []], vz = opt.vario || []
      for (let i = 1; i < tr.length; i++) { const v = vz[i] || 0, g = v > 0.5 ? 1 : v < -2 ? 2 : 0, a = P(tr[i - 1][0], tr[i - 1][1]), b = P(tr[i][0], tr[i][1]); cls[g].push(a[0].toFixed(1) + ' ' + a[1].toFixed(1) + ' m ' + b[0].toFixed(1) + ' ' + b[1].toFixed(1) + ' l') }
      const col = ['0.1 0.3 0.6 RG', '0.1 0.6 0.25 RG', '0.85 0.2 0.2 RG']
      c.push('1.4 w 1 J 1 j'); cls.forEach((l, g) => { if (l.length) c.push(col[g] + ' ' + l.join(' ') + ' S') })
      for (const th of opt.thermals || []) { const q = P(th[0], th[1]); c.push('0.1 0.6 0.25 RG 0.8 w ' + (q[0] + 4).toFixed(1) + ' ' + q[1].toFixed(1) + ' m ' + (q[0] - 4).toFixed(1) + ' ' + q[1].toFixed(1) + ' l ' + q[0].toFixed(1) + ' ' + (q[1] + 4).toFixed(1) + ' m ' + q[0].toFixed(1) + ' ' + (q[1] - 4).toFixed(1) + ' l S') }
      if (opt.start) { const q = P(opt.start[0], opt.start[1]); c.push('0.1 0.6 0.25 rg ' + (q[0] - 4).toFixed(1) + ' ' + (q[1] - 4).toFixed(1) + ' 8 8 re f'); T(q[0] + 7, q[1] - 3, 'Start', 8, true, 0.1) }
      if (opt.landing) { const q = P(opt.landing[0], opt.landing[1]); c.push('0.85 0.2 0.2 rg ' + (q[0] - 4).toFixed(1) + ' ' + (q[1] - 4).toFixed(1) + ' 8 8 re f'); T(q[0] + 7, q[1] - 3, 'Landung', 8, true, 0.1) }
      // Maßstab und Norden
      const nice = [100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000], m2pt = sc / 111320 // Punkte je Meter
      let bar = nice[0]; for (const n of nice) if (n * m2pt <= MW / 3) bar = n
      c.push('0 g 1.2 w ' + (MX + 12) + ' ' + (MY + 12) + ' m ' + (MX + 12 + bar * m2pt).toFixed(1) + ' ' + (MY + 12) + ' l S')
      T(MX + 12, MY + 17, bar >= 1000 ? bar / 1000 + ' km' : bar + ' m', 8, false, 0.2)
      c.push('0 g 1 w ' + (MX + MW - 18) + ' ' + (MY + MH - 34) + ' m ' + (MX + MW - 18) + ' ' + (MY + MH - 12) + ' l S ' + (MX + MW - 18) + ' ' + (MY + MH - 12) + ' m ' + (MX + MW - 22) + ' ' + (MY + MH - 20) + ' l ' + (MX + MW - 14) + ' ' + (MY + MH - 20) + ' l f'); T(MX + MW - 21, MY + MH - 45, 'N', 9, true, 0.2)
      T(MX + MW - 190, MY + 8, 'Spur: blau gleiten, grün steigen, rot starkes Sinken', 7, false, 0.35)
    } else T(MX + 20, MY + MH / 2, 'Keine Spur', 11, false, 0.5)
    // Höhenprofil
    y = MY - 20; const PY = y - 130, PX = MX + 34, PWd = MW - 34
    T(MX, y - 4, 'Höhenprofil', 10, true)
    c.push('0.93 0.95 0.97 rg ' + PX + ' ' + PY + ' ' + PWd + ' 115 re f 0.75 0.8 0.85 RG 0.6 w ' + PX + ' ' + PY + ' ' + PWd + ' 115 re S')
    const pf = opt.prof || []
    if (pf.length > 1) {
      let a0 = 1e9, a1 = -1e9; for (const p of pf) { a0 = Math.min(a0, p[1]); a1 = Math.max(a1, p[1]) }
      a0 = Math.floor(a0 / 100) * 100; a1 = Math.ceil(a1 / 100) * 100; if (a1 - a0 < 200) a1 = a0 + 200
      const tmax = Math.max(1, pf[pf.length - 1][0]), X = (t) => PX + t / tmax * PWd, Yh = (h) => PY + 8 + (h - a0) / (a1 - a0) * 99
      const stepA = (a1 - a0) > 1500 ? 500 : (a1 - a0) > 600 ? 200 : 100
      c.push('0.85 0.87 0.9 RG 0.4 w')
      for (let h = a0; h <= a1; h += stepA) { c.push(PX + ' ' + Yh(h).toFixed(1) + ' m ' + (PX + PWd) + ' ' + Yh(h).toFixed(1) + ' l S'); T(MX, Yh(h) - 3, h + ' m', 7, false, 0.4) }
      const stepT = tmax > 90 ? 30 : tmax > 40 ? 10 : 5
      for (let t = 0; t <= tmax; t += stepT) T(X(t) - 6, PY - 10, t + ' min', 7, false, 0.4)
      let d = X(pf[0][0]).toFixed(1) + ' ' + PY + ' m'; for (const p of pf) d += ' ' + X(p[0]).toFixed(1) + ' ' + Yh(p[1]).toFixed(1) + ' l'; d += ' ' + X(pf[pf.length - 1][0]).toFixed(1) + ' ' + PY + ' l h'
      c.push('0.72 0.84 0.95 rg ' + d + ' f')
      let ln = ''; pf.forEach((p, i) => { ln += X(p[0]).toFixed(1) + ' ' + Yh(p[1]).toFixed(1) + (i ? ' l ' : ' m ') }); c.push('0.1 0.3 0.6 RG 1.2 w ' + ln + 'S')
    }
    // Pilot und Notizen
    y = PY - 34
    const blk = (ttl, lines) => { if (!lines || !lines.length) return; T(MX, y, ttl, 10, true); y -= 15; for (const l of lines) { if (y < 50) break; T(MX, y, cut(l, MW, 9.5), 9.5, false); y -= 13 } y -= 8 }
    blk('Pilot', opt.pilot); blk('Notiz', opt.notes)
    T(30, 24, opt.foot || '', 8, false, 0.4)
    // Objekte
    const objs = []; const add = (x) => { objs.push(x); return objs.length }
    add('<< /Type /Catalog /Pages 2 0 R >>'); add(null)
    const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'), f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>')
    const txt = c.join('\n'), ct = add('<< /Length ' + txt.length + ' >>\nstream\n' + txt + '\nendstream')
    const pg = add('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + PW + ' ' + PH + '] /Resources << /Font << /F1 ' + f1 + ' 0 R /F2 ' + f2 + ' 0 R >> >> /Contents ' + ct + ' 0 R >>')
    objs[1] = '<< /Type /Pages /Kids [' + pg + ' 0 R] /Count 1 >>'
    let out = '%PDF-1.4\n', off = []
    objs.forEach((o, i) => { off.push(out.length); out += (i + 1) + ' 0 obj\n' + o + '\nendobj\n' })
    const xr = out.length
    out += 'xref\n0 ' + (objs.length + 1) + '\n0000000000 65535 f \n' + off.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('') + 'trailer\n<< /Size ' + (objs.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + xr + '\n%%EOF'
    return out
  }
  root.FBPDF = { table, flight }
  if (typeof module !== 'undefined') module.exports = root.FBPDF
})(typeof window !== 'undefined' ? window : globalThis)
