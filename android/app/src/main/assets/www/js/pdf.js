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
  root.FBPDF = { table }
  if (typeof module !== 'undefined') module.exports = root.FBPDF
})(typeof window !== 'undefined' ? window : globalThis)
