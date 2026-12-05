// Flugwetter-Bewertung für Start, Flug und Landung aus Stundenwerten (Open-Meteo). Reine Rechenlogik.
;(function (root) {
  'use strict'
  const DEG = { N: 0, NO: 45, O: 90, SO: 135, S: 180, SW: 225, W: 270, NW: 315, NE: 45, E: 90, SE: 135 }
  const LEVELS = [[925, 760], [850, 1460], [800, 1950], [700, 3010]] // hPa, ungefähre Höhe in m
  const angD = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d }
  const dirTxt = (d) => ['N', 'NO', 'O', 'SO', 'S', 'SW', 'W', 'NW'][Math.round(d / 45) % 8]
  const RANK = { ok: 0, warn: 1, bad: 2 }
  const worst = (...t) => t.reduce((a, b) => (RANK[b] > RANK[a] ? b : a), 'ok')

  /** Adresse für Stundenwerte eines Ortes (14 Stunden ab jetzt) */
  /** liegt der Ort im Gebiet von ICON-D2 (2 km, DWD: Mitteleuropa/Alpen)? */
  const inD2 = (lat, lon) => lat >= 43.2 && lat <= 57 && lon >= -2 && lon <= 18.5
  function url(lat, lon, plain) {
    const lv = LEVELS.map(([p]) => 'wind_speed_' + p + 'hPa,wind_direction_' + p + 'hPa').join(',')
    return 'https://api.open-meteo.com/v1/forecast?latitude=' + lat + '&longitude=' + lon + '&hourly=temperature_2m,cloud_cover,precipitation,wind_speed_10m,wind_direction_10m,wind_gusts_10m,boundary_layer_height,cape,' + lv + '&wind_speed_unit=kmh&timezone=auto&forecast_hours=14' + (!plain && inD2(lat, lon) ? '&models=icon_d2' : '')
  }

  /** Windschicht, die etwa 400 m über dem Platz liegt */
  function levelFor(elev) {
    const target = (elev || 0) + 400
    let best = LEVELS[0]
    for (const l of LEVELS) if (Math.abs(l[1] - target) < Math.abs(best[1] - target)) best = l
    return best
  }

  /**
   * site: {h: 'SW, W'|'' , t: 'T'|'L'}; start: Antwort für den Platz; land: Antwort für den Landeplatz (oder null).
   * Gibt je Stunde {time, start, flight, land, all, text...} und das beste Zeitfenster zurück.
   */
  function assess(site, start, land) {
    const h = start.hourly, n = h.time.length, lv = levelFor(start.elevation), out = []
    const dirs = (site.h || '').split(/[,\s]+/).filter((x) => x in DEG).map((x) => DEG[x])
    for (let i = 0; i < n; i++) {
      const w = h.wind_speed_10m[i], g = h.wind_gusts_10m[i], d = h.wind_direction_10m[i], rain = h.precipitation[i] || 0
      let st = 'ok', sn = [], fl = 'ok', fn = [], ld = 'ok', ln = []
      // Start
      if (g >= 35 || w >= 28) { st = 'bad'; sn.push('zu windig') } else if (g >= 28 || w >= 22) { st = worst(st, 'warn'); sn.push('frisch') }
      if (dirs.length && w >= 6) {
        const a = Math.min(...dirs.map((x) => angD(x, d)))
        if (a > 90) { st = 'bad'; sn.push('Wind aus ' + dirTxt(d) + ': falsche Richtung') } else if (a > 45) { st = worst(st, 'warn'); sn.push('schräg') }
      }
      if (rain > 0.2) { st = 'bad'; sn.push('Regen') }
      if (w < 4) sn.push('kaum Wind')
      // Flug
      const ws = h['wind_speed_' + lv[0] + 'hPa'][i], blh = h.boundary_layer_height ? h.boundary_layer_height[i] : null, cape = h.cape ? h.cape[i] : null
      if (ws >= 40) { fl = 'bad'; fn.push('Höhenwind ' + Math.round(ws)) } else if (ws >= 30) { fl = worst(fl, 'warn'); fn.push('Höhenwind ' + Math.round(ws)) }
      if (cape != null && cape >= 1500) { fl = 'bad'; fn.push('Gewittergefahr') } else if (cape != null && cape >= 800) { fl = worst(fl, 'warn'); fn.push('Überentwicklung möglich') }
      if (g - w >= 15) { fl = worst(fl, 'warn'); fn.push('böig') }
      if (blh != null && blh < 600) fn.push('wenig Thermik')
      if (rain > 0.2) fl = 'bad'
      // Landung (eigener Landeplatz, sonst Startplatz)
      const L = land && land.hourly ? land.hourly : h, lw = L.wind_speed_10m[i], lg = L.wind_gusts_10m[i], lr = L.precipitation[i] || 0
      if (lg >= 35 || lw >= 28) { ld = 'bad'; ln.push('zu windig') } else if (lg >= 26 || lw >= 20) { ld = 'warn'; ln.push('frisch') }
      if (lr > 0.2) { ld = 'bad'; ln.push('Regen') }
      out.push({
        time: h.time[i], hour: +String(h.time[i]).slice(11, 13), start: st, flight: fl, land: ld, all: worst(st, fl, ld),
        w, g, dir: d, rain, ws, lvl: lv[0], blh, cape, cloud: h.cloud_cover[i], temp: h.temperature_2m[i], lw, lg,
        notes: { start: sn, flight: fn, land: ln },
      })
    }
    // bestes Fenster: längste Folge ohne „bad“, Stunden mit „ok“ zählen doppelt
    let best = null, cur = null
    for (let i = 0; i < out.length; i++) {
      if (out[i].all !== 'bad') { if (!cur) cur = { a: i, b: i, s: 0 }; cur.b = i; cur.s += out[i].all === 'ok' ? 2 : 1; if (!best || cur.s > best.s) best = { ...cur } } else cur = null
    }
    return { rows: out, level: lv[0], best: best && best.s >= 2 ? { from: out[best.a].hour, to: out[best.b].hour + 1, ok: out.slice(best.a, best.b + 1).every((r) => r.all === 'ok') } : null }
  }
  /** Himmel als Symbol: Regen, Bewölkung */
  const sky = (cloud, rain) => (rain >= 2 ? '⛈' : rain > 0.2 ? '🌧' : cloud >= 85 ? '☁️' : cloud >= 55 ? '⛅' : cloud >= 20 ? '🌤' : '☀️')
  root.FBWeather = { sky, url, inD2, assess, levelFor, dirTxt }
  if (typeof module !== 'undefined') module.exports = root.FBWeather
})(typeof window !== 'undefined' ? window : globalThis)
