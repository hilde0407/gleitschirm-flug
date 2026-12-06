/* 3D-Gelände mit WebGL: Höhenmodell (AWS Terrain Tiles, Terrarium-Kodierung) als Netz, OSM-Karte als Textur,
   darüber der Flug als Linie (2D-Überlagerung mit derselben Projektion). Gleiche Schnittstelle wie View3D.
   Bei Fehlern (kein Netz, kein WebGL) ruft es onFail auf, dann zeigt die App die einfache 3D-Ansicht. */
(function () {
  'use strict'
  const DEM = (z, x, y) => 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/' + z + '/' + x + '/' + y + '.png'
  const TEX = {
    map: { url: (z, x, y) => 'https://tile.openstreetmap.org/' + z + '/' + x + '/' + y + '.png', attr: '© OpenStreetMap' },
    sat: { url: (z, x, y) => 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/' + z + '/' + y + '/' + x, attr: 'Esri, Maxar, Earthstar' },
  }
  const mx = (lon, z) => (lon + 180) / 360 * 2 ** z
  const my = (lat, z) => { const s = Math.sin(lat * Math.PI / 180); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * 2 ** z }
  const lonOf = (x, z) => x / 2 ** z * 360 - 180
  const latOf = (y, z) => { const n = Math.PI - 2 * Math.PI * y / 2 ** z; return 180 / Math.PI * Math.atan(Math.sinh(n)) }

  function loadImg(url) {
    return new Promise((res, rej) => { const i = new Image(); i.crossOrigin = 'anonymous'; i.onload = () => res(i); i.onerror = () => rej(new Error('Kachel')); i.src = url })
  }
  // ---- kleine Matrix-Hilfen (spaltenweise, wie WebGL) ----
  const mul = (a, b) => { const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k]; o[c * 4 + r] = s } return o }
  const persp = (fov, asp, n, f) => { const t = 1 / Math.tan(fov / 2), o = new Float32Array(16); o[0] = t / asp; o[5] = t; o[10] = (f + n) / (n - f); o[11] = -1; o[14] = 2 * f * n / (n - f); return o }
  function lookAt(e, c, up) {
    const z = norm(sub(e, c)), x = norm(cross(up, z)), y = cross(z, x), o = new Float32Array(16)
    o[0] = x[0]; o[4] = x[1]; o[8] = x[2]; o[12] = -dot(x, e)
    o[1] = y[0]; o[5] = y[1]; o[9] = y[2]; o[13] = -dot(y, e)
    o[2] = z[0]; o[6] = z[1]; o[10] = z[2]; o[14] = -dot(z, e); o[15] = 1
    return o
  }
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
  const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l] }

  function Terrain3D(canvas, overlay, fixes, vario, sum, hooks) {
    const self = this, n = fixes.length
    hooks = hooks || {}
    const lat0 = fixes[0].lat, lon0 = fixes[0].lon
    const ky = 111320, kx = 111320 * Math.cos(lat0 * Math.PI / 180)
    const pts = fixes.map((f) => [(f.lon - lon0) * kx, (f.lat - lat0) * ky, f.alt])
    // ---- Flugspur ausdünnen: App-Aufzeichnungen haben sehr viele Punkte (Sekundentakt, mehrere Stunden) ----
    // Douglas-Peucker in 3D (Meter), höchstens ~1400 Punkte; dazu je Abschnitt Farbklasse nach mittlerem Steigen (0 normal, 1 steigt, 2 sinkt stark)
    const trk = (() => {
      const i0 = sum.takeoffIdx, i1 = Math.min(sum.landingIdx, n - 1), keep = new Uint8Array(n); keep[i0] = keep[i1] = 1
      const dp = (tol) => {
        keep.fill(0); keep[i0] = keep[i1] = 1
        const st = [[i0, i1]]
        while (st.length) {
          const [i, j] = st.pop(); if (j - i < 2) continue
          const A = pts[i], B = pts[j], dx = B[0] - A[0], dy = B[1] - A[1], dz = B[2] - A[2], L = dx * dx + dy * dy + dz * dz
          let md = 0, mi = -1
          for (let k = i + 1; k < j; k++) {
            const P = pts[k]; let t = L ? ((P[0] - A[0]) * dx + (P[1] - A[1]) * dy + (P[2] - A[2]) * dz) / L : 0; t = t < 0 ? 0 : t > 1 ? 1 : t
            const d = Math.hypot(P[0] - A[0] - t * dx, P[1] - A[1] - t * dy, (P[2] - A[2] - t * dz) * 1.5)
            if (d > md) { md = d; mi = k }
          }
          if (md > tol && mi > 0) { keep[mi] = 1; st.push([i, mi], [mi, j]) }
        }
        let c = 0; for (let k = i0; k <= i1; k++) c += keep[k]; return c
      }
      let tol = 1.2; while (dp(tol) > 1400 && tol < 80) tol *= 1.35
      const idx = []; for (let k = i0; k <= i1; k++) if (keep[k]) idx.push(k)
      return idx
    })()
    const trkCls = (() => { // Farbklasse je Abschnitt [trk[k], trk[k+1]]
      const o = new Uint8Array(Math.max(0, trk.length - 1))
      for (let k = 0; k < o.length; k++) { let s2 = 0, c = 0; for (let i = trk[k]; i <= trk[k + 1]; i++) { s2 += vario[i]; c++ } const m = s2 / c; o[k] = m >= 0.5 ? 1 : m <= -2 ? 2 : 0 }
      return o
    })()
    const CLR = ['#ffffff', '#3ddc84', '#ff5a5f']
    let dead = false, ready = false, W = 0, H = 0, dpr = 1, grid = null, style = (hooks.style && TEX[hooks.style]) ? hooks.style : 'map'
    let yaw = 0.6, pitch = 0.55, dist = 1, zoom = 1, zex = 1.5, pos = sum.takeoffIdx, frac = 0, playing = false, timer = null, mode = 'orbit', lyaw = 0, lpit = -0.08
    let dprCap = 2, ftAvg = 0, ftN = 0
    let camClock = 0, camLast = 0, camK = -1, camAnchor = null, camE = null, camT = null
    let gl, prog, buf, idxBuf, nIdx, tex, uMVP, uTex, heights = null, gx0, gy0, gw, gh, gN, minZ = 1e9, maxZ = -1e9
    let cx = 0, cy = 0, span = 1, baseR = 1000, midZ = 0, maxTex = 2048, MAXG = 250, idxType = 0x1403

    // ---- Ausdehnung des Flugs ----
    let a = 90, b = -90, c = 180, d = -180
    for (let i = sum.takeoffIdx; i <= sum.landingIdx; i++) { a = Math.min(a, fixes[i].lat); b = Math.max(b, fixes[i].lat); c = Math.min(c, fixes[i].lon); d = Math.max(d, fixes[i].lon) }
    const padLat = Math.max((b - a) * 0.2, 0.008), padLon = Math.max((d - c) * 0.2, 0.012)
    a -= padLat; b += padLat; c -= padLon; d += padLon

    function size() { dpr = Math.min(window.devicePixelRatio || 1, dprCap); const r = canvas.getBoundingClientRect(); W = r.width; H = r.height; for (const k of [canvas, overlay]) { k.width = Math.round(W * dpr); k.height = Math.round(H * dpr) } if (gl) gl.viewport(0, 0, canvas.width, canvas.height) }

    // Textur: Karte bzw. Satellitenbild eine Stufe feiner als das Höhenmodell, höchstens 6×6 Kacheln
    async function loadTex(st) {
      const { tx0, ty0, tw, th, zd } = grid
      // Je Seite höchstens 16 Kacheln (4096 px) und höchstens 144 Kacheln insgesamt, nicht mehr als die Grafikkarte erlaubt
      const side = Math.max(2, Math.min(16, Math.floor(maxTex / 256)))
      let zt = Math.min(zd + 4, 18)
      while (zt > zd && ((tw << (zt - zd)) > side || (th << (zt - zd)) > side || (tw << (zt - zd)) * (th << (zt - zd)) > 144)) zt--
      const f = 2 ** (zt - zd), ttw = tw * f, tth = th * f
      const tc = document.createElement('canvas'); tc.width = ttw * 256; tc.height = tth * 256
      const tcx = tc.getContext('2d'); tcx.fillStyle = '#7a8f6a'; tcx.fillRect(0, 0, tc.width, tc.height)
      let texOk = true
      try { await Promise.all([...Array(ttw * tth)].map(async (_, k) => { const x = tx0 * f + k % ttw, y = ty0 * f + Math.floor(k / ttw); tcx.drawImage(await loadImg(TEX[st].url(zt, x, y)), (x - tx0 * f) * 256, (y - ty0 * f) * 256) })) } catch (e) { texOk = false }
      if (texOk) { // auf Zweierpotenz skalieren, damit Mipmaps (scharf aus der Ferne, ohne Flimmern) möglich sind
        const pot = (v) => Math.min(maxTex, 2 ** Math.ceil(Math.log2(v))), pw = pot(tc.width), ph = pot(tc.height)
        const pc = document.createElement('canvas'); pc.width = pw; pc.height = ph
        const px2 = pc.getContext('2d'); px2.imageSmoothingQuality = 'high'; px2.drawImage(tc, 0, 0, pw, ph)
        return { tc: pc, texOk, pot: true }
      }
      return { tc, texOk }
    }
    function upload(tc, texOk) {
      gl.bindTexture(gl.TEXTURE_2D, tex)
      if (texOk) {
        try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, tc) } catch (e) {
          try { // zu wenig Speicher: halbe Auflösung versuchen
            const hc = document.createElement('canvas'); hc.width = Math.max(256, tc.width >> 1); hc.height = Math.max(256, tc.height >> 1); hc.getContext('2d').drawImage(tc, 0, 0, hc.width, hc.height)
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, hc)
          } catch (e2) { texOk = false }
        }
      }
      if (!texOk) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([120, 140, 110, 255]))
      let mip = false
      if (texOk) { try { gl.generateMipmap(gl.TEXTURE_2D); mip = true } catch (e) { mip = false } }
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      const ani = gl.getExtension('EXT_texture_filter_anisotropic') || gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic')
      if (ani && texOk) gl.texParameterf(gl.TEXTURE_2D, ani.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(ani.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 1))
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      gl.useProgram(prog); gl.uniform1f(gl.getUniformLocation(prog, 'hasTex'), texOk ? 1 : 0)
      self.texOk = texOk
      return texOk
    }
    /** Karte ↔ Satellit umschalten (Gelände bleibt). */
    self.setStyle = async function (st) {
      if (!ready || st === style || !TEX[st]) return
      const r = await loadTex(st)
      if (dead) return
      if (!r.texOk) { if (hooks.onStyleFail) hooks.onStyleFail(st); return }
      style = st; upload(r.tc, true); self.draw()
    }
    self.getStyle = () => style

    async function build() {
      gl = canvas.getContext('webgl', { antialias: true, alpha: true, preserveDrawingBuffer: true })
      if (!gl) throw new Error('WebGL')
      const u32 = !!gl.getExtension('OES_element_index_uint')
      maxTex = Math.min(4096, gl.getParameter(gl.MAX_TEXTURE_SIZE) || 2048)
      MAXG = u32 ? 320 : 250 // Gitterpunkte je Seite (Uint16-Indizes erlauben nur 250)
      idxType = u32 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT
      // DEM-Zoom: höchstens 4×4 Kacheln
      let zd = 14
      while (zd > 6 && (Math.floor(mx(d, zd)) - Math.floor(mx(c, zd)) + 1) * (Math.floor(my(a, zd)) - Math.floor(my(b, zd)) + 1) > 25) zd--
      const tx0 = Math.floor(mx(c, zd)), tx1 = Math.floor(mx(d, zd)), ty0 = Math.floor(my(b, zd)), ty1 = Math.floor(my(a, zd))
      const tw = tx1 - tx0 + 1, th = ty1 - ty0 + 1
      const dem = document.createElement('canvas'); dem.width = tw * 256; dem.height = th * 256
      const dc = dem.getContext('2d', { willReadFrequently: true })
      await Promise.all([...Array(tw * th)].map(async (_, k) => { const x = tx0 + k % tw, y = ty0 + Math.floor(k / tw); dc.drawImage(await loadImg(DEM(zd, x, y)), (x - tx0) * 256, (y - ty0) * 256) }))
      const px = dc.getImageData(0, 0, dem.width, dem.height).data
      // Gitter
      const gnx = Math.min(MAXG, tw * 256), gny = Math.min(MAXG, th * 256)
      gN = [gnx, gny]; gw = tw; gh = th; gx0 = tx0; gy0 = ty0
      const hgt = new Float32Array(gnx * gny), verts = new Float32Array(gnx * gny * 5)
      const sample = (u, v) => { // u,v in 0..1 über das Kachelfeld
        const fx = u * (dem.width - 1), fy = v * (dem.height - 1), x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(dem.width - 1, x0 + 1), y1 = Math.min(dem.height - 1, y0 + 1), tx = fx - x0, ty = fy - y0
        const e = (x, y) => { const i = (y * dem.width + x) * 4; return px[i] * 256 + px[i + 1] + px[i + 2] / 256 - 32768 }
        return (e(x0, y0) * (1 - tx) + e(x1, y0) * tx) * (1 - ty) + (e(x0, y1) * (1 - tx) + e(x1, y1) * tx) * ty
      }
      for (let j = 0; j < gny; j++) for (let i = 0; i < gnx; i++) {
        const u = i / (gnx - 1), v = j / (gny - 1)
        const lon = lonOf(tx0 + u * tw, zd), lat = latOf(ty0 + v * th, zd), h = sample(u, v)
        hgt[j * gnx + i] = h; minZ = Math.min(minZ, h); maxZ = Math.max(maxZ, h)
        const o = (j * gnx + i) * 5
        verts[o] = (lon - lon0) * kx; verts[o + 1] = (lat - lat0) * ky; verts[o + 2] = h; verts[o + 3] = u; verts[o + 4] = v
      }
      heights = { hgt, gnx, gny, verts }
      grid = { tx0, ty0, tw, th, zd }
      let { tc, texOk } = await loadTex(style)
      if (dead) return
      // Zentrum / Größe
      const ex = [verts[0], verts[(gnx - 1) * 5], verts[(gny - 1) * gnx * 5]], ey = [verts[1], verts[(gny - 1) * gnx * 5 + 1]]
      cx = (pts[sum.takeoffIdx][0] + pts[sum.landingIdx][0]) / 2; cy = (pts[sum.takeoffIdx][1] + pts[sum.landingIdx][1]) / 2
      let mnx = 1e9, mxx = -1e9, mny = 1e9, mxy = -1e9
      for (let i = sum.takeoffIdx; i <= sum.landingIdx; i++) { mnx = Math.min(mnx, pts[i][0]); mxx = Math.max(mxx, pts[i][0]); mny = Math.min(mny, pts[i][1]); mxy = Math.max(mxy, pts[i][1]) }
      cx = (mnx + mxx) / 2; cy = (mny + mxy) / 2; span = Math.max(mxx - mnx, mxy - mny, 800)
      // Normalen für Schattierung
      const nrm = new Float32Array(gnx * gny * 3)
      for (let j = 0; j < gny; j++) for (let i = 0; i < gnx; i++) {
        const i0 = Math.max(0, i - 1), i1 = Math.min(gnx - 1, i + 1), j0 = Math.max(0, j - 1), j1 = Math.min(gny - 1, j + 1)
        const dx = verts[(j * gnx + i1) * 5] - verts[(j * gnx + i0) * 5], dy = verts[(j1 * gnx + i) * 5 + 1] - verts[(j0 * gnx + i) * 5 + 1]
        const hx = (hgt[j * gnx + i1] - hgt[j * gnx + i0]) * zex / (dx || 1), hy = (hgt[j1 * gnx + i] - hgt[j0 * gnx + i]) * zex / (dy || -1)
        const nn = norm([-hx, -hy, 1]); const o = (j * gnx + i) * 3; nrm[o] = nn[0]; nrm[o + 1] = nn[1]; nrm[o + 2] = nn[2]
      }
      // WebGL
      const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o)); return o }
      prog = gl.createProgram()
      gl.attachShader(prog, sh(gl.VERTEX_SHADER, 'attribute vec3 p;attribute vec2 t;attribute vec3 n;uniform mat4 m;uniform float ze;uniform float z0;varying vec2 vt;varying vec3 vn;varying float vh;void main(){vt=t;vn=n;vh=p.z;gl_Position=m*vec4(p.xy,(p.z-z0)*ze,1.0);}'))
      gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, '#ifdef GL_FRAGMENT_PRECISION_HIGH\nprecision highp float;\n#else\nprecision mediump float;\n#endif\nvarying vec2 vt;varying vec3 vn;varying float vh;uniform sampler2D s;uniform float hasTex;uniform float zf0;uniform float zf1;void main(){vec3 L=normalize(vec3(-0.5,-0.6,0.7));float l=0.45+0.75*max(dot(normalize(vn),L),0.0);vec3 base=mix(mix(vec3(0.35,0.5,0.3),vec3(0.62,0.58,0.5),clamp((vh-zf0)/(zf1-zf0),0.0,1.0)),texture2D(s,vt).rgb,hasTex);gl_FragColor=vec4(base*l,1.0);}'))
      gl.linkProgram(prog)
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('Shader')
      gl.useProgram(prog)
      const inter = new Float32Array(gnx * gny * 8)
      for (let k = 0; k < gnx * gny; k++) { inter.set(verts.subarray(k * 5, k * 5 + 3), k * 8); inter.set(verts.subarray(k * 5 + 3, k * 5 + 5), k * 8 + 3); inter.set(nrm.subarray(k * 3, k * 3 + 3), k * 8 + 5) }
      buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, inter, gl.STATIC_DRAW)
      const loc = (nm) => gl.getAttribLocation(prog, nm)
      gl.enableVertexAttribArray(loc('p')); gl.vertexAttribPointer(loc('p'), 3, gl.FLOAT, false, 32, 0)
      gl.enableVertexAttribArray(loc('t')); gl.vertexAttribPointer(loc('t'), 2, gl.FLOAT, false, 32, 12)
      gl.enableVertexAttribArray(loc('n')); gl.vertexAttribPointer(loc('n'), 3, gl.FLOAT, false, 32, 20)
      const idx = idxType === 0x1405 ? new Uint32Array((gnx - 1) * (gny - 1) * 6) : new Uint16Array((gnx - 1) * (gny - 1) * 6); let q = 0
      for (let j = 0; j < gny - 1; j++) for (let i = 0; i < gnx - 1; i++) { const p0 = j * gnx + i, p1 = p0 + 1, p2 = p0 + gnx, p3 = p2 + 1; idx[q++] = p0; idx[q++] = p2; idx[q++] = p1; idx[q++] = p1; idx[q++] = p2; idx[q++] = p3 }
      idxBuf = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW); nIdx = idx.length
      tex = gl.createTexture(); texOk = upload(tc, texOk)
      gl.uniform1f(gl.getUniformLocation(prog, 'zf0'), minZ); gl.uniform1f(gl.getUniformLocation(prog, 'zf1'), maxZ + 1)
      gl.enable(gl.DEPTH_TEST)
      baseR = span * 1.6
      { let g = 0, t2 = 0, k = 0; for (let i = sum.takeoffIdx; i <= sum.landingIdx; i += 10) { g += groundAt(pts[i][0], pts[i][1]); t2 += pts[i][2]; k++ } midZ = (g + t2) / (2 * k) }
      size(); ready = true
      if (hooks.onReady) hooks.onReady(texOk)
      self.draw()
    }

    // Höhe des Geländes an Position (Meter-Koordinaten) – für Fußpunkte der Flugspur
    function groundAt(x, y) {
      if (!heights) return minZ
      const { gnx, gny, verts } = heights
      const x0 = verts[0], x1 = verts[(gnx - 1) * 5], y0 = verts[1], y1 = verts[(gny - 1) * gnx * 5 + 1]
      const i = Math.max(0, Math.min(gnx - 1, Math.round((x - x0) / (x1 - x0) * (gnx - 1)))), j = Math.max(0, Math.min(gny - 1, Math.round((y - y0) / (y1 - y0) * (gny - 1))))
      return heights.hgt[j * gnx + i]
    }
    // Catmull-Rom-Kurve durch die Messpunkte: weiche Bewegung statt Knicken zwischen den Fixes
    const cr = (i, u) => {
      const a0 = pts[Math.max(0, i - 1)], a1 = pts[Math.min(n - 1, i)], a2 = pts[Math.min(n - 1, i + 1)], a3 = pts[Math.min(n - 1, i + 2)], u2 = u * u, u3 = u2 * u
      const f = (k) => 0.5 * ((2 * a1[k]) + (-a0[k] + a2[k]) * u + (2 * a0[k] - 5 * a1[k] + 4 * a2[k] - a3[k]) * u2 + (-a0[k] + 3 * a1[k] - 3 * a2[k] + a3[k]) * u3)
      return [f(0), f(1), f(2)]
    }
    const idxOf = (tm) => { let lo = 0, hi = n - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (fixes[m].t <= tm) lo = m; else hi = m - 1 } return lo }
    const atT = (tm) => {
      tm = Math.max(fixes[sum.takeoffIdx].t, Math.min(fixes[sum.landingIdx].t, tm))
      const i = idxOf(tm); if (i >= n - 1) return pts[n - 1].slice()
      const dt = fixes[i + 1].t - fixes[i].t
      return cr(i, dt > 0 ? (tm - fixes[i].t) / dt : 0)
    }
    const nowT = () => (pos >= n - 1 ? fixes[n - 1].t : fixes[pos].t + frac * (fixes[pos + 1].t - fixes[pos].t))
    let hdg = 0
    const heading = (tm, w) => { const A = atT(tm - w), B = atT(tm + w), dx = B[0] - A[0], dy = B[1] - A[1]; return Math.hypot(dx, dy) > 1 ? Math.atan2(dx, dy) : null }
    let mvp = null
    const toScreen = (x, y, z) => {
      const m = mvp, X = m[0] * x + m[4] * y + m[8] * z + m[12], Y = m[1] * x + m[5] * y + m[9] * z + m[13], Wc = m[3] * x + m[7] * y + m[11] * z + m[15]
      if (Wc <= 0.01) return null
      return [(X / Wc * 0.5 + 0.5) * W, (1 - (Y / Wc * 0.5 + 0.5)) * H, Wc]
    }
    const col = (v) => (v >= 0.5 ? '#3ddc84' : v <= -2 ? '#ff5a5f' : '#ffffff')
    self.draw = function () {
      if (!ready || dead) return
      const t0 = performance.now()
      const end = Math.min(pos, n - 1), pilot = mode === 'pilot', cine = mode === 'cine', zv = (pilot || cine) ? 1 : zex, tz = (v) => (v - minZ) * zv
      const tn = nowT(), cur = atT(tn)
      if (cine) {
        // Kamerafahrt: wechselnde Einstellungen (Verfolger, Vorbeiflug, Umkreisen, Gegenblick, Überblick), weich nachgeführt
        const nowR = performance.now(), dtc = camLast ? Math.min(120, nowR - camLast) : 0; camLast = nowR; camClock += dtc
        const SHOT = 9000, SH = ['chase', 'side', 'orbit', 'front', 'high'], k = Math.floor(camClock / SHOT), kind = SH[k % SH.length]
        const h = heading(tn, 5000); if (h !== null) hdg = h
        const fx = Math.sin(hdg), fy = Math.cos(hdg), rx = fy, ry = -fx, sp = Math.max(1, playing ? self.speed : 1)
        const D = (1 + Math.min(sp, 300) / 90) / zoom, P = cur
        if (k !== camK) {
          camK = k
          const A = atT(tn + 7000 * Math.min(sp, 30) / 10 + 3000), sd = k % 2 ? 1 : -1
          camAnchor = kind === 'side' ? [A[0] + rx * 150 * D * sd, A[1] + ry * 150 * D * sd, A[2] + 12 * D] : [A[0], A[1], A[2] + 25 * D]
        }
        let e
        if (kind === 'chase') e = [P[0] - fx * 110 * D, P[1] - fy * 110 * D, P[2] + 35 * D]
        else if (kind === 'orbit') { const ang = camClock * 0.00032 + k; e = [P[0] + Math.sin(ang) * 170 * D, P[1] + Math.cos(ang) * 170 * D, P[2] + 55 * D] }
        else if (kind === 'high') e = [P[0] - fx * 200 * D, P[1] - fy * 200 * D, P[2] + 260 * D]
        else e = camAnchor.slice()
        const tg = [P[0] + fx * 15, P[1] + fy * 15, P[2]]
        e[2] = Math.max(e[2], groundAt(e[0], e[1]) + 12)
        if (!camE) { camE = e.slice(); camT = tg.slice() } else {
          const a1 = 1 - Math.exp(-dtc / (800 / Math.max(1, sp / 6))), a2 = 1 - Math.exp(-dtc / (450 / Math.max(1, sp / 6)))
          for (let i = 0; i < 3; i++) { camE[i] += (e[i] - camE[i]) * a1; camT[i] += (tg[i] - camT[i]) * a2 }
        }
        const ez = Math.max(camE[2], groundAt(camE[0], camE[1]) + 8)
        mvp = mul(persp(0.95, W / H, 5, 60000), lookAt([camE[0], camE[1], ez - minZ], [camT[0], camT[1], camT[2] - minZ], [0, 0, 1]))
        gl.clearColor(0.55, 0.74, 0.92, 1)
      } else if (pilot) {
        const h = heading(tn, 5000); if (h !== null) hdg = h
        const h1 = heading(tn - 4000, 4000), h2 = heading(tn + 4000, 4000)
        let rate = 0; if (h1 !== null && h2 !== null) { let dd = h2 - h1; while (dd > Math.PI) dd -= 2 * Math.PI; while (dd < -Math.PI) dd += 2 * Math.PI; rate = dd / 8 }
        const roll = Math.max(-0.6, Math.min(0.6, rate * 2.2)), eyeZ = Math.max(cur[2], groundAt(cur[0], cur[1]) + 4)
        const eye = [cur[0], cur[1], tz(eyeZ)], yw = hdg + lyaw, cp = Math.cos(lpit)
        const f = [Math.sin(yw) * cp, Math.cos(yw) * cp, Math.sin(lpit)], target = [eye[0] + f[0] * 1000, eye[1] + f[1] * 1000, eye[2] + f[2] * 1000]
        const rt = norm(cross(f, [0, 0, 1])), up0 = cross(rt, f), upv = [up0[0] * Math.cos(roll) + rt[0] * Math.sin(roll), up0[1] * Math.cos(roll) + rt[1] * Math.sin(roll), up0[2] * Math.cos(roll) + rt[2] * Math.sin(roll)]
        mvp = mul(persp(Math.min(2, 1.15 / zoom), W / H, 8, 60000), lookAt(eye, target, upv))
        gl.clearColor(0.55, 0.74, 0.92, 1)
      } else {
        const target = [cx, cy, (midZ - minZ) * zex]
        const r = baseR / zoom * (W < H ? Math.min(2.2, H / W * 0.8) : 1), eye = [target[0] + r * Math.sin(yaw) * Math.cos(pitch), target[1] - r * Math.cos(yaw) * Math.cos(pitch), target[2] + r * Math.sin(pitch)]
        mvp = mul(persp(0.8, W / H, r * 0.02, r * 12), lookAt(eye, target, [0, 0, 1]))
        gl.clearColor(0.1, 0.2, 0.33, 1)
      }
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
      gl.useProgram(prog)
      gl.uniformMatrix4fv(gl.getUniformLocation(prog, 'm'), false, mvp)
      gl.uniform1f(gl.getUniformLocation(prog, 'ze'), zv); gl.uniform1f(gl.getUniformLocation(prog, 'z0'), minZ)
      gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf)
      gl.drawElements(gl.TRIANGLES, nIdx, idxType, 0)
      // Überlagerung: Flugspur
      const o = overlay.getContext('2d'); o.setTransform(dpr, 0, 0, dpr, 0, 0); o.clearRect(0, 0, W, H)
      o.lineCap = 'round'; o.lineJoin = 'round'
      if (cine) {
        const sec = 2000, tp2 = []
        for (let tt = Math.max(fixes[sum.takeoffIdx].t, tn - 100000); tt < tn; tt += sec) { const q = atT(tt); q.push(vario[idxOf(tt)]); tp2.push(q) }
        const qn = cur.slice(); qn.push(vario[Math.min(pos, n - 1)]); tp2.push(qn)
        for (const pass of [0, 1]) {
          let prev = null
          for (let i = 0; i < tp2.length; i++) {
            const p = toScreen(tp2[i][0], tp2[i][1], tz(tp2[i][2]))
            if (prev && p) { o.strokeStyle = pass ? col(tp2[i][3]) : '#000a'; o.lineWidth = pass ? 3 : 5.5; o.beginPath(); o.moveTo(prev[0], prev[1]); o.lineTo(p[0], p[1]); o.stroke() }
            prev = p
          }
        }
        const hx = Math.cos(hdg), hy = -Math.sin(hdg) // quer zur Flugrichtung
        const w1 = toScreen(cur[0] - hx * 5.5, cur[1] - hy * 5.5, tz(cur[2])), w2 = toScreen(cur[0] + hx * 5.5, cur[1] + hy * 5.5, tz(cur[2])), pc = toScreen(cur[0], cur[1], tz(cur[2] - 6)), gp = toScreen(cur[0], cur[1], tz(groundAt(cur[0], cur[1])))
        if (gp && pc) { o.strokeStyle = 'rgba(255,255,255,.4)'; o.lineWidth = 1; o.beginPath(); o.moveTo(pc[0], pc[1]); o.lineTo(gp[0], gp[1]); o.stroke() }
        if (w1 && w2 && pc) {
          const wl = Math.hypot(w1[0] - w2[0], w1[1] - w2[1]), lw = Math.max(3, Math.min(9, wl / 7))
          o.lineCap = 'round'; o.strokeStyle = '#000b'; o.lineWidth = lw + 3; o.beginPath(); o.moveTo(w1[0], w1[1]); o.lineTo(w2[0], w2[1]); o.stroke()
          o.strokeStyle = '#ffb703'; o.lineWidth = lw; o.beginPath(); o.moveTo(w1[0], w1[1]); o.lineTo(w2[0], w2[1]); o.stroke()
          o.fillStyle = '#fff'; o.beginPath(); o.arc(pc[0], pc[1], Math.max(2, lw * 0.5), 0, 7); o.fill()
        }
      }
      if (!pilot && !cine) {
        // Punkte bis zur aktuellen Position (ausgedünnt), am Ende der genaue aktuelle Punkt
        const P2 = [], C2 = []
        for (let k = 0; k < trk.length && trk[k] <= Math.min(pos, n - 1); k++) {
          if (k > 0 && trk[k] === trk[k - 1] + 1) { // weit auseinanderliegende Messpunkte (seltene Aufzeichnung): weich dazwischen
            const dts = (fixes[trk[k]].t - fixes[trk[k - 1]].t) / 1000
            if (dts > 3) { const kk = Math.min(10, Math.ceil(dts / 3)); for (let j = 1; j < kk; j++) { const w = cr(trk[k - 1], j / kk); P2.push(toScreen(w[0], w[1], tz(w[2]))); C2.push(trkCls[k - 1]) } }
          }
          const q = pts[trk[k]]; P2.push(toScreen(q[0], q[1], tz(q[2]))); if (k > 0) C2.push(trkCls[k - 1])
        }
        const cs = toScreen(cur[0], cur[1], tz(cur[2]))
        if (P2.length) { C2.push(C2.length ? C2[C2.length - 1] : 0); P2.push(cs) } else { P2.push(cs) }
        // Schatten: ein Linienzug
        o.strokeStyle = '#000a'; o.lineWidth = 6; o.beginPath(); let pen = false
        for (const p of P2) { if (!p) { pen = false; continue } if (pen) o.lineTo(p[0], p[1]); else { o.moveTo(p[0], p[1]); pen = true } }
        o.stroke()
        // Farbe: je Farbklasse zusammenhängende Läufe in einem Zug
        o.lineWidth = 3.5; let runC = -1; pen = false
        for (let i = 1; i < P2.length; i++) {
          const a0 = P2[i - 1], b0 = P2[i], c0 = C2[i - 1] | 0
          if (!a0 || !b0) { if (pen) { o.stroke(); pen = false } continue }
          if (c0 !== runC || !pen) { if (pen) o.stroke(); o.strokeStyle = CLR[c0]; o.beginPath(); o.moveTo(a0[0], a0[1]); runC = c0; pen = true }
          o.lineTo(b0[0], b0[1])
        }
        if (pen) o.stroke()
        // Fußpunkt-Linien zum Gelände, etwa 40 über die Spur verteilt
        const stp = Math.max(1, Math.round(trk.length / 40)); o.strokeStyle = 'rgba(255,255,255,.3)'; o.lineWidth = 1; o.beginPath()
        for (let k = 0; k < trk.length && trk[k] <= pos; k += stp) { const q = pts[trk[k]], p = P2[k], g = toScreen(q[0], q[1], tz(groundAt(q[0], q[1]))); if (p && g) { o.moveTo(p[0], p[1]); o.lineTo(g[0], g[1]) } }
        o.stroke()
        const s0 = toScreen(pts[sum.takeoffIdx][0], pts[sum.takeoffIdx][1], tz(pts[sum.takeoffIdx][2]))
        if (s0) { o.fillStyle = '#9fb'; o.beginPath(); o.arc(s0[0], s0[1], 5, 0, 7); o.fill() }
        if (cs) { o.fillStyle = '#ffb703'; o.strokeStyle = '#fff'; o.lineWidth = 2; o.beginPath(); o.arc(cs[0], cs[1], 7, 0, 7); o.fill(); o.stroke() }
      }
      o.fillStyle = '#fff'; o.font = '13px sans-serif'; o.textAlign = 'left'
      const t = Math.round((fixes[end].t - fixes[sum.takeoffIdx].t) / 1000), gh2 = fixes[end].alt - groundAt(pts[end][0], pts[end][1])
      o.shadowColor = '#000'; o.shadowBlur = 4
      o.fillText(Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0') + ' min   ' + Math.round(fixes[end].alt) + ' m   ' + (vario[end] >= 0 ? '+' : '') + vario[end].toFixed(1) + ' m/s   ' + Math.round(gh2) + ' m über Grund', 10, 20)
      o.textAlign = 'right'; o.font = '10px sans-serif'; o.fillText(TEX[style].attr + ' · Höhen: AWS Terrain Tiles' + (pilot ? ' · Pilotensicht' : cine ? ' · Kamerafahrt' : ' · ×' + zex.toFixed(1) + ' überhöht'), W - 6, H - 6); o.shadowBlur = 0
      if (self.onPos) self.onPos(end)
      // Bei langsamer Darstellung die Auflösung schrittweise senken (nie unter 1×)
      const dtm = performance.now() - t0; ftAvg = ftAvg ? ftAvg * 0.9 + dtm * 0.1 : dtm
      if (++ftN >= 25) { ftN = 0; if (ftAvg > 26 && dprCap > 1) { dprCap = Math.max(1, dprCap - 0.35); size(); ftAvg = 0 } }
    }
    self.trackPoints = trk.length // (Test) Zahl der gezeichneten Spurpunkte
    self.setPos = (p) => { pos = Math.max(sum.takeoffIdx, Math.min(n - 1, p)); frac = 0; camE = camT = null; self.draw() }
    self.setMode = (m) => { mode = m; lyaw = 0; lpit = -0.08; zoom = 1; camE = camT = null; camK = -1; camLast = 0; self.draw() }
    self.getMode = () => mode
    self.getPos = () => pos
    self.zoomBy = (f) => { zoom = Math.max(0.3, Math.min(8, zoom * f)); self.draw() }
    self.exaggerate = (f) => { zex = Math.max(1, Math.min(4, zex * f)); self.draw() }
    self.resetView = () => { yaw = 0.6; pitch = 0.55; zoom = 1; lyaw = 0; lpit = -0.08; self.draw() }
    self.speed = 60 // Flugsekunden pro Sekunde
    self.play = (on) => {
      playing = on; cancelAnimationFrame(timer); clearInterval(timer)
      if (on) {
        if (pos >= sum.landingIdx) { pos = sum.takeoffIdx; frac = 0 }
        let tc = nowT(), last = performance.now()
        const step = (now) => {
          if (!playing || dead) return
          tc += self.speed * Math.min(100, now - last); last = now
          const tEnd = fixes[sum.landingIdx].t
          if (tc >= tEnd) { pos = sum.landingIdx; frac = 0; self.play(false); if (self.onStop) self.onStop(); self.draw(); return }
          pos = idxOf(tc); frac = pos < n - 1 ? (tc - fixes[pos].t) / Math.max(1, fixes[pos + 1].t - fixes[pos].t) : 0
          self.draw(); timer = requestAnimationFrame(step)
        }
        timer = requestAnimationFrame(step)
      }
    }
    self.isPlaying = () => playing
    self.destroy = () => { dead = true; clearInterval(timer); cancelAnimationFrame(timer); try { const e = gl && gl.getExtension('WEBGL_lose_context'); e && e.loseContext() } catch (e) { /* egal */ } }
    self.resize = () => { size(); self.draw() }
    // Gesten: ein Finger drehen/neigen, zwei Finger zoomen
    const ptrs = new Map(); let lastD = 0
    overlay.addEventListener('pointerdown', (e) => { overlay.setPointerCapture(e.pointerId); ptrs.set(e.pointerId, [e.clientX, e.clientY]); lastD = 0 })
    overlay.addEventListener('pointermove', (e) => {
      const p = ptrs.get(e.pointerId); if (!p) return
      if (ptrs.size === 1 && mode === 'pilot') { lyaw -= (e.clientX - p[0]) * 0.006; lpit = Math.max(-1.2, Math.min(0.9, lpit + (e.clientY - p[1]) * 0.004)); ptrs.set(e.pointerId, [e.clientX, e.clientY]); self.draw() }
      else if (ptrs.size === 1) { yaw -= (e.clientX - p[0]) * 0.008; pitch = Math.max(0.08, Math.min(1.45, pitch + (e.clientY - p[1]) * 0.005)); ptrs.set(e.pointerId, [e.clientX, e.clientY]); self.draw() }
      else { ptrs.set(e.pointerId, [e.clientX, e.clientY]); const [u, v] = [...ptrs.values()], dd = Math.hypot(u[0] - v[0], u[1] - v[1]); if (lastD) self.zoomBy(dd / lastD); lastD = dd }
    })
    let down = null
    overlay.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY] })
    const up = (e) => { ptrs.delete(e.pointerId); lastD = 0; if (mode === 'cine' && down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 8) camClock = (Math.floor(camClock / 9000) + 1) * 9000; down = null }
    overlay.addEventListener('pointerup', up); overlay.addEventListener('pointercancel', up)
    overlay.addEventListener('wheel', (e) => { e.preventDefault(); self.zoomBy(e.deltaY < 0 ? 1.15 : 0.87) }, { passive: false })

    size()
    build().catch((e) => { if (!dead && hooks.onFail) hooks.onFail(e) })
  }
  window.Terrain3D = Terrain3D
})()
