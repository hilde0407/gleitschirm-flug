/* Pseudo-3D-Flugansicht auf Canvas: Drehen per Ziehen, Zoom per Tasten, Wiedergabe mit Zeitregler. */
(function () {
  'use strict'
  function View3D(canvas, fixes, vario, sum) {
    const ctx = canvas.getContext('2d'), self = this
    const n = fixes.length, lat0 = fixes[0].lat, lon0 = fixes[0].lon
    const kx = 111320 * Math.cos(lat0 * Math.PI / 180), ky = 111320
    const pts = fixes.map((f) => [(f.lon - lon0) * kx, (f.lat - lat0) * ky, f.alt])
    let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9, minZ = 1e9, maxZ = -1e9
    for (const p of pts) { minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]); minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]); minZ = Math.min(minZ, p[2]); maxZ = Math.max(maxZ, p[2]) }
    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2, cz = (minZ + maxZ) / 2
    const span = Math.max(maxX - minX, maxY - minY, 1)
    const zex = Math.max(1.5, Math.min(4, span / Math.max(maxZ - minZ, 1) / 3)) // Überhöhung
    let yaw = -0.6, pitch = 0.9, zoom = 1, pos = n - 1, playing = false, timer = null
    let W = 0, H = 0, dpr = 1
    function size() { dpr = window.devicePixelRatio || 1; const r = canvas.getBoundingClientRect(); W = r.width; H = r.height; canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr) }
    function proj(x, y, z) {
      x -= cx; y -= cy; z = (z - cz) * zex
      const c = Math.cos(yaw), s = Math.sin(yaw)
      const rx = x * c - y * s, ry = x * s + y * c
      const cp = Math.cos(pitch), sp = Math.sin(pitch)
      const sy = ry * sp + z * cp, depth = ry * cp - z * sp
      const sc = Math.min(W, H) / (span * 1.5) * zoom
      return [W / 2 + rx * sc, H * 0.55 - sy * sc, depth]
    }
    const col = (v) => (v >= 0.5 ? '#3ddc84' : v <= -2 ? '#ff5a5f' : '#ffffffcc')
    self.draw = function () {
      if (!W) size()
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H)
      // Bodenraster
      const g = Math.pow(10, Math.floor(Math.log10(span / 3))) * (span / 3 / Math.pow(10, Math.floor(Math.log10(span / 3))) > 5 ? 5 : span / 3 / Math.pow(10, Math.floor(Math.log10(span / 3))) > 2 ? 2 : 1)
      const ext = Math.ceil(span * 0.8 / g) * g, base = minZ
      ctx.strokeStyle = '#ffffff22'; ctx.lineWidth = 1
      for (let u = -ext; u <= ext; u += g) {
        let a = proj(cx + u, cy - ext, base), b = proj(cx + u, cy + ext, base); ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke()
        a = proj(cx - ext, cy + u, base); b = proj(cx + ext, cy + u, base); ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke()
      }
      const end = Math.min(pos, n - 1)
      const stp = Math.max(1, Math.ceil((sum.landingIdx - sum.takeoffIdx) / 1200)) // viele Punkte: nur jeden stp-ten zeichnen
      // Schatten
      ctx.strokeStyle = '#00000066'; ctx.lineWidth = 2; ctx.beginPath()
      for (let i = sum.takeoffIdx; i <= end; i += stp) { const p = proj(pts[i][0], pts[i][1], base); i === sum.takeoffIdx ? ctx.moveTo(p[0], p[1]) : ctx.lineTo(p[0], p[1]) }
      ctx.stroke()
      // Senkrechte Linien alle 30 Punkte
      ctx.strokeStyle = '#ffffff18'; ctx.lineWidth = 1
      for (let i = sum.takeoffIdx; i <= end; i += 30 * stp) { const a = proj(pts[i][0], pts[i][1], pts[i][2]), b = proj(pts[i][0], pts[i][1], base); ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke() }
      // Flugbahn
      ctx.lineWidth = 3; ctx.lineCap = 'round'
      let prev = proj(pts[sum.takeoffIdx][0], pts[sum.takeoffIdx][1], pts[sum.takeoffIdx][2])
      for (let i = sum.takeoffIdx + stp; i <= end + stp - 1; i += stp) {
        if (i > end) i = end
        const p = proj(pts[i][0], pts[i][1], pts[i][2])
        ctx.strokeStyle = col(vario[i]); ctx.beginPath(); ctx.moveTo(prev[0], prev[1]); ctx.lineTo(p[0], p[1]); ctx.stroke(); prev = p
      }
      // Start und aktuelle Position
      const s0 = proj(pts[sum.takeoffIdx][0], pts[sum.takeoffIdx][1], pts[sum.takeoffIdx][2])
      ctx.fillStyle = '#9aa'; ctx.beginPath(); ctx.arc(s0[0], s0[1], 5, 0, 7); ctx.fill()
      const cp = proj(pts[end][0], pts[end][1], pts[end][2])
      ctx.fillStyle = '#ffb703'; ctx.beginPath(); ctx.arc(cp[0], cp[1], 7, 0, 7); ctx.fill()
      ctx.fillStyle = '#fff'; ctx.font = '13px sans-serif'; ctx.textAlign = 'left'
      const t = Math.round((fixes[end].t - fixes[sum.takeoffIdx].t) / 1000)
      ctx.fillText(Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0') + ' min   ' + Math.round(fixes[end].alt) + ' m   ' + (vario[end] >= 0 ? '+' : '') + vario[end].toFixed(1) + ' m/s', 10, 20)
      ctx.fillStyle = '#ffffff99'; ctx.font = '11px sans-serif'; ctx.textAlign = 'right'; ctx.fillText('Höhe ×' + zex.toFixed(1) + ' überhöht', W - 8, H - 8)
      if (self.onPos) self.onPos(end)
    }
    self.setPos = (p) => { pos = Math.max(sum.takeoffIdx, Math.min(n - 1, p)); self.draw() }
    self.getPos = () => pos
    self.zoomBy = (f) => { zoom = Math.max(0.4, Math.min(6, zoom * f)); self.draw() }
    self.resetView = () => { yaw = -0.6; pitch = 0.9; zoom = 1; self.draw() }
    self.speed = 60 // Flugsekunden pro Sekunde
    self.play = function (on) {
      playing = on; clearInterval(timer)
      if (on) { if (pos >= sum.landingIdx) pos = sum.takeoffIdx; let tc = fixes[pos].t; timer = setInterval(() => { tc += self.speed * 40; while (pos < sum.landingIdx && fixes[pos + 1].t <= tc) pos++; if (pos >= sum.landingIdx) { pos = sum.landingIdx; self.play(false); if (self.onStop) self.onStop() } self.draw() }, 40) }
    }
    self.isPlaying = () => playing
    self.destroy = () => clearInterval(timer)
    let down = null
    canvas.addEventListener('pointerdown', (e) => { canvas.setPointerCapture(e.pointerId); down = [e.clientX, e.clientY] })
    canvas.addEventListener('pointermove', (e) => { if (!down) return; yaw += (e.clientX - down[0]) * 0.01; pitch = Math.max(0.1, Math.min(1.5, pitch + (e.clientY - down[1]) * 0.006)); down = [e.clientX, e.clientY]; self.draw() })
    canvas.addEventListener('pointerup', () => { down = null })
    canvas.addEventListener('wheel', (e) => { e.preventDefault(); self.zoomBy(e.deltaY < 0 ? 1.15 : 0.87) }, { passive: false })
    self.resize = () => { size(); self.draw() }
    size(); pos = sum.takeoffIdx
  }
  window.View3D = View3D
})()
