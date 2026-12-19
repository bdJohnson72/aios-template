// The extra scenery (the `scenery` setting, on by default, 2026-12-12): things that make the sky richer and mean nothing. None of it
// is a project, an agent or a bot, none of it is hit-tested, and it stays faint, so names and cards read as before.
//   deep sky:   a distant galaxy smear and a few nebula clouds with dust lanes, baked into the backdrop (no cost a frame)
//   twinkle:    a few brighter stars that breathe slowly (4 to 9 s), one with a soft cross glint
//   meteor:     now and then (about once a minute or two) a faint blue-white streak crosses the far sky
//   belt:       an asteroid belt between two planet orbits, one sprite turned slowly with the plane
//   trail:      a soft fading arc behind a busy planet along its orbit
//   corona:     soft streamers round the sun, turning slowly, and three loops at its edge that swell and fade (20 to 40 s)
//   air:        a thin lit rim of atmosphere on the sun-facing side of each planet
//   rings:      some planets wear a ring (look.js, from the project-id hash); its back half draws behind the ball, its front half over it
// Light comes from the middle of the sky, as on the planets. Under reduced motion every part draws one still frame: no drift, no
// breathing, no turning, no meteor.
//
// No DOM of its own: the panel hands each sprite maker a canvas maker (make) and its device pixel ratio, so test/scenery.test.ts runs it
// under node against a recording stand-in. orbit.js loads this as a classic script (window.OrbitScenery); node gets module.exports.
;(function (root) {
  'use strict'

  const TAU = Math.PI * 2
  const LILAC = [190, 168, 250]
  const CYAN = [127, 220, 255]
  const STAR = [225, 235, 255]
  const rgba = (c, a) => 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + Math.max(0, Math.min(1, a)) + ')'
  const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t))

  const BELT_PERIOD = 420 // seconds a turn: slower than any planet (225-280)
  const CORONA_PERIOD = 240
  const METEOR_EVERY = 37 // seconds in a window; about half the windows have one
  const METEOR_S = 1.6 // seconds a meteor takes to cross

  // Sprite sizes go in steps of about 12%, so a zoom from 1x to 3.2x builds about ten sizes of a sprite, not one per pixel; the
  // drawing scales the nearest size to fit. The belt's sprite stops growing at BELT_MAX px and is scaled up past it.
  const STEP = Math.log(1.12)
  const bucket = (v, min) => Math.max(min, Math.round(Math.exp(Math.round(Math.log(Math.max(v, 1)) / STEP) * STEP)))
  const BELT_MAX = 420

  const cache = new Map()
  function clearCache() {
    cache.clear()
  }
  function sprite(o, key, w, h, fn) {
    const k = key + '|' + o.dpr
    let c = cache.get(k)
    if (c) return c
    if (cache.size > 200) cache.clear()
    c = o.make(Math.max(1, Math.ceil(w * o.dpr)), Math.max(1, Math.ceil(h * o.dpr)))
    const x = c.getContext('2d')
    x.scale(o.dpr, o.dpr)
    fn(x)
    c.cw = w
    c.ch = h
    cache.set(k, c)
    return c
  }

  // ------------------------------------------------------------ deep sky (baked into the backdrop sprite, w x h, at scale s)

  function deepSky(x, w, h, rng) {
    const r = rng(77)
    const s = Math.max(0.6, w / 660)
    x.save()
    // nebula clouds: a few soft blobs each, two hues of the panel's palette, then dark dust lanes across them
    const clouds = [
      [0.16, 0.82, [120, 96, 220], [60, 120, 200]],
      [0.86, 0.6, [70, 150, 200], [110, 90, 210]],
      [0.34, 0.1, [150, 120, 240], [50, 80, 190]]
    ]
    x.globalCompositeOperation = 'screen'
    x.filter = 'blur(' + Math.round(20 * s) + 'px)'
    for (const [fx, fy, c1, c2] of clouds) {
      const cx = fx * w
      const cy = fy * h
      for (let i = 0; i < 12; i++) {
        const a = r() * TAU
        const d = r() * 70 * s
        x.fillStyle = rgba(i % 3 === 0 ? c2 : c1, 0.05 + r() * 0.05)
        x.beginPath()
        x.ellipse(cx + Math.cos(a) * d, cy + Math.sin(a) * d * 0.6, (30 + r() * 60) * s, (14 + r() * 30) * s, r() * TAU, 0, TAU)
        x.fill()
      }
    }
    // a few thin wisps through each cloud, so it has strands and not only blobs
    x.filter = 'blur(' + Math.round(5 * s) + 'px)'
    x.lineCap = 'round'
    for (const [fx, fy, c1] of clouds) {
      for (let i = 0; i < 4; i++) {
        const ax = fx * w + (r() - 0.5) * 120 * s
        const ay = fy * h + (r() - 0.5) * 70 * s
        const l = (60 + r() * 90) * s
        const a = -0.6 + r() * 1.2
        x.strokeStyle = rgba(mix(c1, [235, 235, 255], 0.3), 0.06 + r() * 0.05)
        x.lineWidth = (3 + r() * 5) * s
        x.beginPath()
        x.moveTo(ax, ay)
        x.quadraticCurveTo(ax + Math.cos(a) * l * 0.5 + (r() - 0.5) * 40 * s, ay + Math.sin(a) * l * 0.5 + (r() - 0.5) * 40 * s, ax + Math.cos(a) * l, ay + Math.sin(a) * l)
        x.stroke()
      }
    }
    x.globalCompositeOperation = 'source-over'
    x.filter = 'blur(' + Math.round(9 * s) + 'px)'
    for (const [fx, fy] of clouds) {
      for (let i = 0; i < 3; i++) {
        x.fillStyle = 'rgba(3,5,14,' + (0.22 + r() * 0.12) + ')'
        x.beginPath()
        x.ellipse(fx * w + (r() - 0.5) * 90 * s, fy * h + (r() - 0.5) * 50 * s, (40 + r() * 40) * s, (5 + r() * 6) * s, -0.4 + r() * 0.8, 0, TAU)
        x.fill()
      }
    }
    // a distant galaxy: a warm core and two arms of faint dots on a log spiral, seen at a slant, smeared
    const gx = 0.8 * w
    const gy = 0.16 * h
    x.translate(gx, gy)
    x.rotate(-0.45)
    x.scale(1, 0.36)
    x.filter = 'blur(' + Math.max(1, Math.round(1.6 * s)) + 'px)'
    x.globalCompositeOperation = 'screen'
    const core = x.createRadialGradient(0, 0, 0, 0, 0, 26 * s)
    core.addColorStop(0, 'rgba(255,246,236,0.55)')
    core.addColorStop(0.25, 'rgba(220,214,255,0.22)')
    core.addColorStop(1, 'rgba(160,150,255,0)')
    x.fillStyle = core
    x.fillRect(-26 * s, -26 * s, 52 * s, 52 * s)
    for (let arm = 0; arm < 2; arm++) {
      for (let i = 0; i < 220; i++) {
        const f = i / 220
        const th = f * 3.4 * Math.PI + arm * Math.PI
        const rad = (4 + 46 * f) * s
        const j = (r() - 0.5) * 7 * s * (0.4 + f)
        x.fillStyle = rgba(r() < 0.3 ? CYAN : mix(LILAC, STAR, 0.5), (0.06 + r() * 0.09) * (1.1 - f * 0.6))
        x.beginPath()
        x.arc(Math.cos(th) * rad + j, Math.sin(th) * rad + j, (0.7 + r() * 1.2) * s, 0, TAU)
        x.fill()
      }
    }
    x.restore()
    x.filter = 'none'
    x.globalCompositeOperation = 'source-over'
  }

  // ------------------------------------------------------------ twinkle: a few brighter stars that breathe

  function twinkleStars(w, h, rng) {
    const r = rng(53)
    const out = []
    for (let i = 0; i < 14; i++) out.push({ x: r() * w, y: r() * h, size: 0.8 + r() * 0.9, per: 4 + r() * 5, ph: r() * TAU, glint: i === 3 || i === 9, col: r() < 0.35 ? CYAN : STAR })
    return out
  }
  function starSprite(o, size, col, glint) {
    const R = Math.ceil(size * (glint ? 9 : 5))
    return sprite(o, 'star|' + size.toFixed(1) + '|' + col.join(',') + '|' + glint, 2 * R, 2 * R, (x) => {
      const gl = x.createRadialGradient(R, R, 0, R, R, R * 0.6)
      gl.addColorStop(0, rgba(col, 0.5))
      gl.addColorStop(1, rgba(col, 0))
      x.fillStyle = gl
      x.fillRect(0, 0, 2 * R, 2 * R)
      if (glint) {
        x.strokeStyle = rgba(mix(col, [255, 255, 255], 0.6), 0.35)
        x.lineWidth = 0.6
        x.beginPath()
        x.moveTo(0, R)
        x.lineTo(2 * R, R)
        x.moveTo(R, 0)
        x.lineTo(R, 2 * R)
        x.stroke()
      }
      x.fillStyle = rgba(mix(col, [255, 255, 255], 0.7), 0.95)
      x.beginPath()
      x.arc(R, R, size, 0, TAU)
      x.fill()
    })
  }
  // o: { g, make, dpr, stars, dx, dy, t, still }
  function twinkle(o) {
    const g = o.g
    for (const s of o.stars) {
      const sp = starSprite(o, s.size, s.col, s.glint)
      g.globalAlpha = o.still ? 0.8 : 0.62 + 0.38 * Math.sin((TAU * o.t) / s.per + s.ph)
      g.drawImage(sp, s.x + o.dx - sp.cw / 2, s.y + o.dy - sp.ch / 2, sp.cw, sp.ch)
    }
    g.globalAlpha = 1
  }

  // ------------------------------------------------------------ meteor: a rare streak across the far sky

  // Which meteor (if any) is in the air at time t (seconds): pure, from the window's number, so the same clock gives the same sky.
  function meteorAt(t, w, h, hash) {
    const k = Math.floor(t / METEOR_EVERY)
    const h0 = hash('meteor' + k)
    if (h0 % 100 >= 55) return null
    const start = k * METEOR_EVERY + 4 + ((h0 >>> 8) % 1000) / 1000 * (METEOR_EVERY - 4 - METEOR_S)
    const u = (t - start) / METEOR_S
    if (u < 0 || u > 1) return null
    const h1 = hash('meteor-path' + k)
    const x0 = (0.1 + ((h1 % 1000) / 1000) * 0.8) * w
    const y0 = (0.05 + (((h1 >>> 10) % 1000) / 1000) * 0.35) * h
    const dir = ((h1 >>> 20) & 1 ? 1 : -1) * (0.35 + (((h1 >>> 21) % 100) / 100) * 0.35)
    const len = Math.min(w, h) * (0.25 + (((h1 >>> 3) % 100) / 100) * 0.2)
    return { x0, y0, dx: Math.sin(dir), dy: Math.cos(dir) * 0.55, len, u }
  }
  function meteor(g, m) {
    const e = 1 - (1 - m.u) * (1 - m.u)
    const hx = m.x0 + m.dx * m.len * e
    const hy = m.y0 + m.dy * m.len * e
    const tl = m.len * 0.35 * (1 - m.u * 0.4)
    const fade = Math.sin(Math.PI * m.u)
    const lg = g.createLinearGradient(hx, hy, hx - m.dx * tl, hy - m.dy * tl)
    lg.addColorStop(0, 'rgba(230,242,255,' + 0.7 * fade + ')')
    lg.addColorStop(1, 'rgba(150,180,255,0)')
    g.strokeStyle = lg
    g.lineWidth = 1.2
    g.lineCap = 'round'
    g.beginPath()
    g.moveTo(hx, hy)
    g.lineTo(hx - m.dx * tl, hy - m.dy * tl)
    g.stroke()
    g.lineCap = 'butt'
  }

  // ------------------------------------------------------------ asteroid belt

  // Where the belt goes: between the two planet orbits nearest the middle of the list, as a radius and a width in world units.
  // Fewer than three planets: no belt.
  function beltOf(orbits) {
    const rs = [...new Set(orbits)].sort((a, b) => a - b)
    if (rs.length < 3) return null
    const k = Math.floor(rs.length / 2)
    const a = rs[k - 1]
    const b = rs[k]
    if (b - a < 6) return null
    return { r: (a + b) / 2, w: (b - a) * 0.42 }
  }
  // The belt as a flat ring of rocks in a sprite, R px across its middle, drawn lit from the middle (the inner edge of a rock is brighter).
  const beltR = (R) => Math.min(BELT_MAX, bucket(R, 8))
  function beltSprite(o, R, W) {
    const Rb = beltR(R)
    const Wb = Math.max(3, Math.round((W * Rb) / R)) // the belt's width in the sprite's own scale
    const half = Rb + Wb + 2
    return sprite(o, 'belt|' + Rb + '|' + Wb, 2 * half, 2 * half, (x) => {
      let seed = 911
      const r = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
      x.strokeStyle = 'rgba(150,140,190,0.05)'
      x.lineWidth = Wb * 1.4
      x.beginPath()
      x.arc(half, half, Rb, 0, TAU)
      x.stroke()
      const n = Math.round(Rb * 2.6)
      for (let i = 0; i < n; i++) {
        const a = r() * TAU
        const g = (r() + r() + r() - 1.5) / 1.5 // a soft bell across the belt
        const d = Rb + g * Wb
        const px = half + Math.cos(a) * d
        const py = half + Math.sin(a) * d
        const sz = 0.35 + r() * r() * 1.3
        const lit = 0.55 + r() * 0.35
        x.fillStyle = rgba(mix([96, 90, 124], [206, 198, 232], lit), 0.3 + r() * 0.45)
        x.beginPath()
        x.arc(px, py, sz, 0, TAU)
        x.fill()
        if (sz > 0.9) {
          // the face toward the middle catches the light
          x.fillStyle = 'rgba(236,232,255,0.35)'
          x.beginPath()
          x.arc(px - Math.cos(a) * sz * 0.35, py - Math.sin(a) * sz * 0.35, sz * 0.5, 0, TAU)
          x.fill()
        }
      }
    })
  }
  // o: { g, make, dpr, cx, cy, R (px), W (px), flat (ry/rx), t, still, alpha }
  function belt(o) {
    const s = beltSprite(o, o.R, o.W)
    const k = o.R / beltR(o.R)
    const g = o.g
    g.save()
    g.globalAlpha = o.alpha
    g.translate(o.cx, o.cy)
    g.scale(k, k * o.flat)
    g.rotate(o.still ? 0 : (TAU * o.t) / BELT_PERIOD)
    g.drawImage(s, -s.cw / 2, -s.ch / 2, s.cw, s.ch)
    g.restore()
    g.globalAlpha = 1
  }

  // ------------------------------------------------------------ orbit trail behind a busy planet

  // o: { g, cx, cy, rx, ry, ang (the planet's angle on its orbit), col, alpha }
  function trail(o) {
    const g = o.g
    const N = 9
    const span = 0.6
    for (let i = 0; i < N; i++) {
      const a0 = o.ang - span + (span * i) / N
      const f = (i + 1) / N
      g.strokeStyle = rgba(o.col, 0.34 * f * f * o.alpha)
      g.lineWidth = 1.2 + 1.8 * f
      g.beginPath()
      g.ellipse(o.cx, o.cy, Math.max(0.1, o.rx), Math.max(0.1, o.ry), 0, a0, a0 + span / N + 0.004)
      g.stroke()
    }
  }

  // ------------------------------------------------------------ sun corona

  function coronaSprite(o, sr) {
    const b = bucket(sr, 6)
    const R = Math.ceil(b * 2.7)
    return sprite(o, 'corona|' + b, 2 * R, 2 * R, (x) => {
      let seed = 4242
      const r = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
      x.translate(R, R)
      x.globalCompositeOperation = 'lighter'
      x.filter = 'blur(' + Math.max(1, Math.round(b * 0.12)) + 'px)'
      for (let i = 0; i < 44; i++) {
        const a = (i / 44) * TAU + (r() - 0.5) * 0.25
        const len = b * (1.5 + r() * r() * 1.5)
        const wd = b * (0.1 + r() * 0.14)
        const gr = x.createLinearGradient(0, 0, Math.cos(a) * len, Math.sin(a) * len)
        gr.addColorStop(0, 'rgba(200,240,255,0)')
        gr.addColorStop(b / len, 'rgba(200,240,255,' + (0.13 + r() * 0.12) + ')')
        gr.addColorStop(1, 'rgba(160,220,255,0)')
        x.fillStyle = gr
        x.beginPath()
        x.moveTo(Math.cos(a - 0.5 * Math.PI) * wd, Math.sin(a - 0.5 * Math.PI) * wd)
        x.lineTo(Math.cos(a) * len, Math.sin(a) * len)
        x.lineTo(Math.cos(a + 0.5 * Math.PI) * wd, Math.sin(a + 0.5 * Math.PI) * wd)
        x.fill()
      }
    })
  }
  // o: { g, make, dpr, x, y, sr (px), t, still, alpha }
  function corona(o) {
    const g = o.g
    const s = coronaSprite(o, o.sr)
    const k = o.sr / bucket(o.sr, 6)
    g.save()
    g.globalCompositeOperation = 'lighter'
    g.globalAlpha = o.alpha
    g.translate(o.x, o.y)
    g.rotate(o.still ? 0 : (TAU * o.t) / CORONA_PERIOD)
    g.scale(k, k)
    g.drawImage(s, -s.cw / 2, -s.ch / 2, s.cw, s.ch)
    g.restore()
    // three loops at the edge that swell and fade on their own slow clocks
    g.save()
    g.globalCompositeOperation = 'lighter'
    g.lineCap = 'round'
    for (let i = 0; i < 3; i++) {
      const per = 23 + 8 * i
      const w = o.still ? 0.6 : 0.5 + 0.5 * Math.sin((TAU * o.t) / per + i * 2.1)
      if (w < 0.08) continue
      const a = i * 2.1 + 0.7 + (o.still ? 0 : (TAU * o.t) / (CORONA_PERIOD * 1.5))
      const half = 0.38 + 0.08 * i // wide and low: an arch along the edge, never a hoop
      const r0 = o.sr * 0.97
      const p0 = [o.x + Math.cos(a - half) * r0, o.y + Math.sin(a - half) * r0]
      const p1 = [o.x + Math.cos(a + half) * r0, o.y + Math.sin(a + half) * r0]
      const reach = o.sr * (1.1 + 0.16 * w)
      const c0 = [o.x + Math.cos(a - half * 0.45) * reach, o.y + Math.sin(a - half * 0.45) * reach]
      const c1 = [o.x + Math.cos(a + half * 0.45) * reach, o.y + Math.sin(a + half * 0.45) * reach]
      g.strokeStyle = 'rgba(200,242,255,' + 0.42 * w * o.alpha + ')'
      g.lineWidth = Math.max(1.2, o.sr * 0.11)
      g.beginPath()
      g.moveTo(p0[0], p0[1])
      g.bezierCurveTo(c0[0], c0[1], c1[0], c1[1], p1[0], p1[1])
      g.stroke()
    }
    g.restore()
  }

  // ------------------------------------------------------------ planet air and rings

  // A thin rim of air on the lit side, drawn lit from +x (turn it toward the sun when drawing), r px, in the planet's light tint.
  function airSprite(o, r, col) {
    const b = bucket(r, 3)
    const R = Math.ceil(b * 1.4)
    return sprite(o, 'air|' + b + '|' + col.join(','), 2 * R, 2 * R, (x) => {
      const gr = x.createRadialGradient(R, R, b * 0.9, R, R, b * 1.32)
      gr.addColorStop(0, rgba(col, 0))
      gr.addColorStop(0.22, rgba(col, 0.32))
      gr.addColorStop(1, rgba(col, 0))
      x.fillStyle = gr
      x.fillRect(0, 0, 2 * R, 2 * R)
      // only the half toward the light: fade the far side out
      x.globalCompositeOperation = 'destination-in'
      const m = x.createLinearGradient(2 * R, 0, 0, 0)
      m.addColorStop(0, 'rgba(0,0,0,1)')
      m.addColorStop(0.45, 'rgba(0,0,0,0.75)')
      m.addColorStop(0.75, 'rgba(0,0,0,0)')
      x.fillStyle = m
      x.fillRect(0, 0, 2 * R, 2 * R)
      x.globalCompositeOperation = 'source-over'
    })
  }
  // o: { g, make, dpr, x, y, r, col, light (angle toward the sun), alpha }
  function air(o) {
    const s = airSprite(o, o.r, o.col)
    const k = o.r / bucket(o.r, 3)
    const g = o.g
    g.save()
    g.globalAlpha = o.alpha
    g.translate(o.x, o.y)
    g.rotate(o.light)
    g.scale(k, k)
    g.drawImage(s, -s.cw / 2, -s.ch / 2, s.cw, s.ch)
    g.restore()
    g.globalAlpha = 1
  }

  // A ring as two sprites, the half behind the ball and the half in front, for a planet of radius r px. The ring's own plane is
  // shown at `flat` (height over width) and tilted with the planet's bands. tones: { light, second } [r,g,b].
  function ringSprites(o, id, ring, r, tones) {
    const b = bucket(r, 4)
    const R = Math.ceil(b * ring.outer) + 2
    const half = (front) =>
      sprite(o, 'ring|' + id + '|' + b + '|' + front, 2 * R, 2 * R, (x) => {
        x.save()
        x.beginPath()
        if (front) x.rect(0, R, 2 * R, R)
        else x.rect(0, 0, 2 * R, R)
        x.clip()
        x.translate(R, R)
        x.scale(1, ring.flat)
        const col = mix(tones[ring.tone] || tones.light, [214, 214, 232], 0.45) // desaturated, so it reads as ice and dust, not a halo
        const n = 7
        for (let i = 0; i < n; i++) {
          const f = (i + 0.5) / n
          if (Math.abs(f - ring.gap) < 0.07) continue // the dark lane
          const rad = b * (ring.inner + (ring.outer - ring.inner) * f)
          x.strokeStyle = rgba(mix(col, [255, 255, 255], (i % 2) * 0.15), ring.a * 0.62 * (0.45 + 0.55 * Math.sin(Math.PI * f)))
          x.lineWidth = (b * (ring.outer - ring.inner)) / n
          x.beginPath()
          x.arc(0, 0, rad, 0, TAU)
          x.stroke()
        }
        x.restore()
        if (!front) {
          // the ball's shadow falls on the ring behind it, a little toward the far side
          x.globalCompositeOperation = 'destination-out'
          x.fillStyle = 'rgba(0,0,0,0.55)'
          x.beginPath()
          x.ellipse(R, R - b * 0.18, b * 1.02, b * 0.9, 0, 0, TAU)
          x.fill()
          x.globalCompositeOperation = 'source-over'
        }
      })
    return { back: half(false), front: half(true), k: r / b }
  }
  // o: { g, make, dpr, id, ring, r, x, y, tilt (radians, with the bands), tones, alpha, front }
  function ring(o) {
    const s = ringSprites(o, o.id, o.ring, o.r, o.tones)
    const sp = o.front ? s.front : s.back
    const g = o.g
    g.save()
    g.globalAlpha = o.alpha
    g.translate(o.x, o.y)
    g.rotate(o.tilt)
    g.scale(s.k, s.k)
    g.drawImage(sp, -sp.cw / 2, -sp.ch / 2, sp.cw, sp.ch)
    g.restore()
    g.globalAlpha = 1
  }

  const api = { bucket, deepSky, twinkleStars, twinkle, meteorAt, meteor, beltOf, belt, trail, corona, air, ring, clearCache, BELT_PERIOD, CORONA_PERIOD, METEOR_EVERY, METEOR_S }
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.OrbitScenery = api
})(typeof window !== 'undefined' ? window : globalThis)
