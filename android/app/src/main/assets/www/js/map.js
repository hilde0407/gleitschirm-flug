/* Einfache Kartenansicht auf Canvas mit OSM-Kacheln: Ziehen, Zoomen (Zwei-Finger oder Tasten), Überlagerung per Callback. */
(function () {
  'use strict'
  const TS = 256
  const cache = new Map()
  const SRC = {
    map: (z, x, y) => 'https://tile.openstreetmap.org/' + z + '/' + x + '/' + y + '.png',
    sat: (z, x, y) => 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/' + z + '/' + y + '/' + x,
  }
  const ATTR = { map: '© OpenStreetMap', sat: 'Esri, Maxar, Earthstar' }
  function tile(z, x, y, redraw, st) {
    const k = st + '/' + z + '/' + x + '/' + y
    let e = cache.get(k)
    if (!e) {
      const img = new Image()
      e = { img, ok: false }
      img.onload = () => { e.ok = true; redraw() }
      img.onerror = () => { e.err = true }
      img.src = SRC[st](z, x, y)
      cache.set(k, e)
      if (cache.size > 400) cache.delete(cache.keys().next().value)
    }
    return e
  }
  const worldX = (lon, z) => (lon + 180) / 360 * Math.pow(2, z) * TS
  const worldY = (lat, z) => { const s = Math.sin(lat * Math.PI / 180); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * Math.pow(2, z) * TS }
  const lonOf = (x, z) => x / (Math.pow(2, z) * TS) * 360 - 180
  const latOf = (y, z) => { const n = Math.PI - 2 * Math.PI * y / (Math.pow(2, z) * TS); return 180 / Math.PI * Math.atan(Math.sinh(n)) }

  function TileMap(canvas, overlay) {
    const self = this
    let lat = 47, lon = 11, z = 10, style = (function () { try { return localStorage.getItem('fb_style') === 'sat' ? 'sat' : 'map' } catch (e) { return 'map' } })()
    self.setStyle = (s) => { style = s === 'sat' ? 'sat' : 'map'; try { localStorage.setItem('fb_style', style) } catch (e) { /* egal */ } self.draw() }
    self.getStyle = () => style
    const ctx = canvas.getContext('2d')
    let W = 0, H = 0, dpr = 1
    function size() {
      dpr = window.devicePixelRatio || 1
      const r = canvas.getBoundingClientRect()
      W = r.width; H = r.height
      canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr)
    }
    self.project = (la, lo) => [W / 2 + worldX(lo, z) - worldX(lon, z), H / 2 + worldY(la, z) - worldY(lat, z)]
    self.unproject = (x, y) => [latOf(worldY(lat, z) + y - H / 2, z), lonOf(worldX(lon, z) + x - W / 2, z)]
    self.draw = function () {
      if (!W) size()
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.fillStyle = '#1b3354'; ctx.fillRect(0, 0, W, H)
      const cx = worldX(lon, z), cy = worldY(lat, z)
      const x0 = Math.floor((cx - W / 2) / TS), x1 = Math.floor((cx + W / 2) / TS)
      const y0 = Math.floor((cy - H / 2) / TS), y1 = Math.floor((cy + H / 2) / TS)
      const n = Math.pow(2, z)
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
        if (y < 0 || y >= n) continue
        const e = tile(z, ((x % n) + n) % n, y, self.draw, style)
        if (e.ok) ctx.drawImage(e.img, W / 2 + x * TS - cx, H / 2 + y * TS - cy, TS, TS)
      }
      if (style === 'map') { ctx.fillStyle = 'rgba(0,0,0,.25)'; ctx.fillRect(0, 0, W, H) } // dunkler Schleier für Kontrast
      if (overlay) overlay(ctx, self)
      ctx.fillStyle = '#fffa'; ctx.font = '10px sans-serif'; ctx.textAlign = 'right'
      ctx.fillText(ATTR[style], W - 4, H - 4)
    }
    self.fit = function (pts, pad) {
      size()
      if (!pts.length) { self.draw(); return }
      let a = 90, b = -90, c = 180, d = -180
      for (const p of pts) { a = Math.min(a, p[0]); b = Math.max(b, p[0]); c = Math.min(c, p[1]); d = Math.max(d, p[1]) }
      lat = (a + b) / 2; lon = (c + d) / 2
      for (z = 17; z > 3; z--) {
        if (Math.abs(worldX(d, z) - worldX(c, z)) < W - (pad || 40) && Math.abs(worldY(a, z) - worldY(b, z)) < H - (pad || 40)) break
      }
      self.draw()
    }
    self.setView = function (la, lo, zz) { size(); lat = la; lon = lo; if (zz) z = Math.max(3, Math.min(17, zz)); self.draw() }
    self.getZoom = () => z
    // Weicher Flug zu einem Punkt: bei weiter Strecke erst herauszoomen, dann gleiten, dann hineinzoomen
    let anim = 0
    const nx = (lo) => (lo + 180) / 360, ny = (la) => worldY(la, 0) / TS
    self.flyTo = function (la, lo, zt, done) {
      size(); cancelAnimationFrame(anim)
      zt = Math.max(3, Math.min(17, zt || z))
      const a = [nx(lon), ny(lat)], b = [nx(lo), ny(la)], zs = z
      let zm = Math.min(zs, zt)
      while (zm > 3 && Math.hypot(b[0] - a[0], b[1] - a[1]) * Math.pow(2, zm) * TS > 0.8 * Math.min(W, H)) zm--
      z = zm
      const t0 = performance.now(), dur = Math.min(1100, 400 + Math.hypot(b[0] - a[0], b[1] - a[1]) * Math.pow(2, zm) * TS * 0.6)
      const step = (t) => {
        const k = Math.min(1, (t - t0) / dur), e = k < .5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2
        lon = (a[0] + (b[0] - a[0]) * e) * 360 - 180; lat = latOf((a[1] + (b[1] - a[1]) * e) * TS, 0)
        if (k >= 1) { lat = la; lon = lo; z = zt; self.draw(); if (done) done(); return }
        self.draw(); anim = requestAnimationFrame(step)
      }
      anim = requestAnimationFrame(step)
    }
    self.stopFly = () => cancelAnimationFrame(anim)
    self.getCenter = () => [lat, lon]
    self.bounds = () => { if (!W) size(); return [latOf(worldY(lat, z) + H / 2, z), latOf(worldY(lat, z) - H / 2, z), lonOf(worldX(lon, z) - W / 2, z), lonOf(worldX(lon, z) + W / 2, z)] }
    self.size = () => { if (!W) size(); return [W, H] }
    self.zoom = function (dz) { z = Math.max(3, Math.min(17, z + dz)); self.draw() }
    // Gesten
    const ptrs = new Map(); let lastD = 0, moved = 0
    canvas.addEventListener('pointerdown', (e) => { cancelAnimationFrame(anim); canvas.setPointerCapture(e.pointerId); ptrs.set(e.pointerId, [e.clientX, e.clientY]); moved = 0; lastD = 0 })
    canvas.addEventListener('pointermove', (e) => {
      const p = ptrs.get(e.pointerId); if (!p) return
      if (ptrs.size === 1) {
        const dx = e.clientX - p[0], dy = e.clientY - p[1]; moved += Math.abs(dx) + Math.abs(dy)
        const cx = worldX(lon, z) - dx, cy = worldY(lat, z) - dy
        lon = lonOf(cx, z); lat = latOf(cy, z)
        ptrs.set(e.pointerId, [e.clientX, e.clientY]); self.draw()
      } else {
        ptrs.set(e.pointerId, [e.clientX, e.clientY])
        const [a, b] = [...ptrs.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1])
        if (lastD && Math.abs(d - lastD) > 40) { self.zoom(d > lastD ? 1 : -1); lastD = d } else if (!lastD) lastD = d
      }
    })
    const up = (e) => { ptrs.delete(e.pointerId); if (ptrs.size === 0 && moved < 8 && self.onTap) { const r = canvas.getBoundingClientRect(); self.onTap(e.clientX - r.left, e.clientY - r.top) } }
    canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', (e) => ptrs.delete(e.pointerId))
    canvas.addEventListener('wheel', (e) => { e.preventDefault(); self.zoom(e.deltaY < 0 ? 1 : -1) }, { passive: false })
    self.resize = () => { size(); self.draw() }
  }
  window.TileMap = TileMap
})()
