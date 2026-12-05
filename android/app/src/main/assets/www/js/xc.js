// Streckenwertung (Schätzung), Windschätzung aus Thermikkreisen – reine Logik, läuft in der App und unter Node.
;(function (root) {
  'use strict'
  const R = 6371000, RAD = Math.PI / 180
  const dist = (a, b, c, d) => { const dl = (c - a) * RAD, dn = (d - b) * RAD, x = Math.sin(dl / 2) ** 2 + Math.cos(a * RAD) * Math.cos(c * RAD) * Math.sin(dn / 2) ** 2; return 2 * R * Math.asin(Math.min(1, Math.sqrt(x))) }
  const brg = (a, b, c, d) => { const y = Math.sin((d - b) * RAD) * Math.cos(c * RAD), x = Math.cos(a * RAD) * Math.sin(c * RAD) - Math.sin(a * RAD) * Math.cos(c * RAD) * Math.cos((d - b) * RAD); return (Math.atan2(y, x) / RAD + 360) % 360 }

  /** Punkte gleichmäßig ausdünnen (höchstens max), Indizes in fixes */
  function thin(fixes, i0, i1, max) {
    const n = i1 - i0 + 1, step = Math.max(1, Math.ceil(n / max)), idx = []
    for (let i = i0; i <= i1; i += step) idx.push(i)
    if (idx[idx.length - 1] !== i1) idx.push(i1)
    return idx
  }

  /** beste freie Strecke mit höchstens 3 Wendepunkten: Start -> W1 -> W2 -> W3 -> Ziel (Reihenfolge im Flug) */
  function freeDistance(fixes, i0, i1) {
    const idx = thin(fixes, i0, i1, 140), N = idx.length
    if (N < 2) return { km: 0, pts: [] }
    const D = []; for (let a = 0; a < N; a++) { D.push(new Float64Array(N)); for (let b = a + 1; b < N; b++) D[a][b] = dist(fixes[idx[a]].lat, fixes[idx[a]].lon, fixes[idx[b]].lat, fixes[idx[b]].lon) }
    const L = 4
    let prev = []; const from = []
    for (let l = 0; l <= L; l++) { prev.push(new Float64Array(N)); from.push(new Int32Array(N).fill(-1)) }
    // best[l][p]: größte Länge mit genau l Teilstrecken, die in Punkt p endet (Start frei wählbar)
    const best = []; for (let l = 0; l <= L; l++) best.push(new Float64Array(N).fill(-1))
    for (let p = 0; p < N; p++) best[0][p] = 0
    for (let l = 1; l <= L; l++) for (let p = 0; p < N; p++) for (let q = 0; q < p; q++) { if (best[l - 1][q] < 0) continue; const v = best[l - 1][q] + D[q][p]; if (v > best[l][p]) { best[l][p] = v; from[l][p] = q } }
    let bp = 0, bv = -1
    for (let p = 0; p < N; p++) if (best[L][p] > bv) { bv = best[L][p]; bp = p }
    const pts = [bp]; let p = bp
    for (let l = L; l >= 1; l--) { p = from[l][p]; pts.unshift(p) }
    return { km: bv / 1000, pts: pts.map((k) => idx[k]) }
  }

  /** bestes Dreieck (3 Wendepunkte aus dem Flug); FAI, wenn kürzeste Seite >= 28 % des Umfangs. Start/Ziel-Abstand wird nicht geprüft -> Schätzung */
  function triangle(fixes, i0, i1) {
    const idx = thin(fixes, i0, i1, 70), N = idx.length
    if (N < 3) return null
    const D = []; for (let a = 0; a < N; a++) { D.push(new Float64Array(N)); for (let b = 0; b < N; b++) D[a][b] = a === b ? 0 : dist(fixes[idx[a]].lat, fixes[idx[a]].lon, fixes[idx[b]].lat, fixes[idx[b]].lon) }
    let bestF = null, bestA = null
    for (let a = 0; a < N; a++) for (let b = a + 1; b < N; b++) for (let c = b + 1; c < N; c++) {
      const x = D[a][b], y = D[b][c], z = D[a][c], per = x + y + z
      // Schließen: Start und Ziel dürfen höchstens 20 % des Umfangs auseinanderliegen -> hier a (Start) und c (Ziel) sind selbst die Wendepunkte; vereinfachend Umfang als Dreieckslänge
      const fai = Math.min(x, y, z) >= 0.28 * per
      if (fai) { if (!bestF || per > bestF.per) bestF = { per, a, b, c } }
      if (!bestA || per > bestA.per) bestA = { per, a, b, c }
    }
    const mk = (t, fai) => t && { km: t.per / 1000, fai, pts: [t.a, t.b, t.c].map((k) => idx[k]) }
    return { fai: mk(bestF, true), flat: mk(bestA, false) }
  }

  /** Wertung wie XContest-Faktoren: frei 1,0 · flaches Dreieck 1,2 · FAI-Dreieck 1,4 Punkte je km (Schätzung) */
  function score(fixes, i0, i1) {
    const fr = freeDistance(fixes, i0, i1), tr = triangle(fixes, i0, i1) || {}
    const out = [{ kind: 'free', name: 'Freie Strecke', km: fr.km, pts: fr.pts, f: 1.0 }]
    if (tr.flat) out.push({ kind: 'flat', name: 'Flaches Dreieck', km: tr.flat.km, pts: tr.flat.pts, f: 1.2, closed: true })
    if (tr.fai) out.push({ kind: 'fai', name: 'FAI-Dreieck', km: tr.fai.km, pts: tr.fai.pts, f: 1.4, closed: true })
    for (const o of out) o.points = o.km * o.f
    out.sort((a, b) => b.points - a.points)
    return out
  }

  /** Wind aus dem Versatz der Thermikkreise: je Thermik Bodengeschwindigkeit über ganze Kreise, gemittelt als Vektor. Gibt {kmh, from, n} oder null. */
  function wind(fixes, thermals) {
    let sx = 0, sy = 0, w = 0, n = 0
    for (const t of thermals) {
      if (t.turns < 2) continue
      // Versatz zwischen erster und letzter Kreishälfte: Schwerpunkt der ersten und der letzten Hälfte der Punkte
      const a = t.startIdx, b = t.endIdx, m = Math.floor((a + b) / 2)
      if (b - a < 12) continue
      const cen = (i, j) => { let la = 0, lo = 0, c = 0; for (let k = i; k <= j; k++) { la += fixes[k].lat; lo += fixes[k].lon; c++ } return [la / c, lo / c, (fixes[i].t + fixes[j].t) / 2] }
      const c1 = cen(a, m), c2 = cen(m + 1, b), dt = (c2[2] - c1[2]) / 1000
      if (dt < 8) continue
      const d = dist(c1[0], c1[1], c2[0], c2[1]), v = d / dt, bg = brg(c1[0], c1[1], c2[0], c2[1])
      if (!isFinite(v) || v > 25) continue // unplausibel (>90 km/h)
      const wt = t.durationS
      sx += Math.sin(bg * RAD) * v * wt; sy += Math.cos(bg * RAD) * v * wt; w += wt; n++
    }
    if (!n || !w) return null
    const vx = sx / w, vy = sy / w, sp = Math.hypot(vx, vy)
    const to = (Math.atan2(vx, vy) / RAD + 360) % 360
    return { kmh: sp * 3.6, from: (to + 180) % 360, n }
  }
  const dirTxt = (d) => ['N', 'NO', 'O', 'SO', 'S', 'SW', 'W', 'NW'][Math.round(d / 45) % 8]

  root.FBXC = { freeDistance, triangle, score, wind, dirTxt, dist }
  if (typeof module !== 'undefined') module.exports = root.FBXC
})(typeof window !== 'undefined' ? window : globalThis)
