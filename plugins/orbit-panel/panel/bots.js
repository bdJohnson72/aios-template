// Orca bots in the sky (the `bots` setting): where they sit and how one is drawn. No DOM of its own: the panel hands drawBot a
// canvas maker for its sprites, so test/bots-plan.test.ts runs both parts under node against a recording stand-in for a canvas.
// orbit.js loads this as a classic script (window.OrbitBots); node gets module.exports.
//
// A station is a bot with several chats, a satellite one with a single chat. They share one ring outside the bezel, apart from
// the planets, and are lilac and steel, so they never read as an agent (cyan) or as needing you (amber).
//
// Look (2026-12-12): drawn like the planets, lit from the middle of the sky with a soft shadow side. Each body turns to keep the
// same face to the middle as it goes round (so its solar wings lie along its orbit and it never sticks out past the panel's edge).
//   station:   a habitat wheel (a shaded tube with joins and lit windows) on four spokes round a hub, a truss across it with two
//              solar wings of blue-violet cells, and a docking arm toward the middle with a small ship docked on it.
//   satellite: a small box with two solar wings on booms, a dish on its outer side, a whip antenna and a beacon light.
//   working:   the loudest thing a bot does (2026-12-13: the soft halo alone was "entirely too subtle"): a bright lilac ring round
//              it with two sonar rings rippling out every 2.2 s, a strong halo, the wheel turning, the windows breathing, the beacon.
//   needs-you: calm (Orbit 1.3): a steady amber ring with a small amber dot on it, at the busy ring's size. No halo, no ripples, no
//              beacon; it is the same at every moment, so it never pulls the eye the way the old red throb did.
//              (orbit.js adds a label under a working or needs-you bot: its name, the state and how long.)
//   idle:      still and dimmed, windows and beacon lit.   paused: grey and dimmer, no lights, no halo.
//   Reduced motion: the rings are drawn once at fixed sizes and nothing ripples or throbs.
// The fixed parts are drawn once into sprites (by kind, state and size); a frame copies three or four sprites and a few lights.
;(function (root) {
  'use strict'

  const TAU = Math.PI * 2
  const SATELLITE_SIZE = 2.8 // world units: the satellite's body half-width; its wings reach about 3x that
  const STATION_MIN_R = 5.5 // a station's wheel radius in world units, from a 2-chat bot ...
  const STATION_MAX_R = 7.4 // ... to a very busy one (ring 159 + 7.4 leaves 1.6 units of the 168 half-width)
  const OUTSIDE = 7 // the ring sits this far outside the bezel (world units)
  const T0 = 300 // orbit period in seconds, slower than the planets (225-280)
  const TV = 60
  const SPIN_S = 60 // a working station's wheel: one turn a minute
  const LIT = [1, 0, 1, 1, 0, 0, 1, 0] // which modules' windows are lit, round the wheel

  const LILAC = [190, 168, 250]
  const GREY = [152, 164, 189]
  const BEAM = { working: [214, 196, 255], 'needs-you': [255, 184, 92] } // the busy ring and halo colour, by state
  const IDLE_ALPHA = 0.6 // an idle bot is dimmed, so a busy one stands out
  const BUSY_MIN_PX = 16 // a busy bot's ring radius floor in px: a satellite is only a few px across, too small to see from a distance
  const isBusy = (state) => state === 'working' || state === 'needs-you'
  const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t))
  const rgba = (c, a) => 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + (a == null ? 1 : Math.max(0, Math.min(1, a))) + ')'

  // The colours of one body, by state. Paused is the same drawing in grey steel, darker, with every light off.
  function palette(state) {
    const p = state === 'paused'
    const k = p ? 0.62 : 1
    const dim = (c) => c.map((v) => Math.round(v * k))
    const tone = (c) => dim(p ? mix(c, GREY, 0.85) : c)
    return {
      hullHi: tone([236, 232, 252]),
      hull: tone([176, 166, 222]),
      hullLo: tone([84, 76, 138]),
      seam: tone([52, 46, 96]),
      cellLo: tone([26, 28, 78]),
      cell: tone([52, 50, 136]),
      cellHi: tone([128, 120, 232]),
      frame: tone([150, 142, 210]),
      halo: p ? GREY : BEAM[state] || LILAC,
      lights: !p
    }
  }

  // Wheel radius (stations) or body size (satellites) in world units. A station grows with its chats on a capped curve.
  function sizeOf(b) {
    if (b.kind !== 'station') return SATELLITE_SIZE
    const n = Math.max(2, Number(b.chats) || 2)
    return STATION_MIN_R + (STATION_MAX_R - STATION_MIN_R) * (1 - Math.exp(-(n - 2) / 30))
  }
  // How far a body reaches from its centre, in units of its size: the hover ring and hit test use this.
  const REACH_OF = { station: 1.05, satellite: 1.6 }

  // bots: the snapshot's bot list (already sorted by the worker); reach: the bezel's radius. Returns the one ring and one slot per bot.
  // The bots are spread evenly round the ring in list order, so a bot keeps its place while others come and go only by its rank.
  // homeOf(bot): the body it docks at (Orbit 1.2), or null. A docked bot keeps no seat: the rim's slots go to the unbound bots alone.
  function planBots(bots, reach, hash, homeOf) {
    const list = Array.isArray(bots) ? bots : []
    if (list.length === 0) return { ring: null, items: [] }
    const r = reach + OUTSIDE
    const h = typeof hash === 'function' ? hash : () => 0
    const home = typeof homeOf === 'function' ? homeOf : () => null
    const free = list.filter((b) => !home(b))
    const items = list.map((b) => {
      const kind = b.kind === 'station' ? 'station' : 'satellite'
      const size = sizeOf({ kind, chats: b.chats })
      const slot = free.indexOf(b)
      return { id: b.id, kind, size, hit: size * REACH_OF[kind], orbitR: r, slot: Math.max(0, slot), n: Math.max(1, free.length), T: T0 + (h(String(b.id)) % TV) }
    })
    return { ring: { r }, items }
  }

  // ------------------------------------------------------------ sprites (drawn once per kind, state and size)

  const cache = new Map()
  function sprite(make, key, w, h, dpr, fn) {
    let s = cache.get(key)
    if (s) return s
    if (cache.size > 48) cache.clear()
    const c = make(Math.max(1, Math.ceil(w * dpr)), Math.max(1, Math.ceil(h * dpr)))
    const x = c.getContext('2d')
    x.scale(dpr, dpr)
    x.translate(w / 2, h / 2)
    fn(x)
    s = { c, w, h }
    cache.set(key, s)
    return s
  }
  // Light from +x (the middle of the sky once turned): a highlight on the near side, a soft shadow on the far side, laid over what
  // is already drawn and nothing else (source-atop), like the planets' shade.
  function shade(x, r, strength) {
    x.globalCompositeOperation = 'source-atop'
    const lg = x.createLinearGradient(r, 0, -r, 0)
    lg.addColorStop(0, 'rgba(255,255,255,0.16)')
    lg.addColorStop(0.38, 'rgba(255,255,255,0)')
    lg.addColorStop(0.55, 'rgba(6,8,24,0.16)')
    lg.addColorStop(0.8, 'rgba(6,8,24,' + strength * 0.65 + ')')
    lg.addColorStop(1, 'rgba(6,8,24,' + strength + ')')
    x.fillStyle = lg
    x.fillRect(-r * 1.2, -r * 3.2, r * 2.4, r * 6.4)
    x.globalCompositeOperation = 'source-over'
  }
  function rect(x, x0, y0, w, h) {
    x.beginPath()
    x.rect(x0, y0, w, h)
  }
  // One solar wing of cells from y0 to y1 (along the wing), w wide, centred on x = 0.
  function wing(x, P, y0, y1, w, cellsAlong) {
    const lo = Math.min(y0, y1)
    const len = Math.abs(y1 - y0)
    const g = x.createLinearGradient(-w / 2, lo, w / 2, lo + len)
    g.addColorStop(0, rgba(P.cellHi, 1))
    g.addColorStop(0.35, rgba(P.cell, 1))
    g.addColorStop(1, rgba(P.cellLo, 1))
    x.fillStyle = g
    rect(x, -w / 2, lo, w, len)
    x.fill()
    // the cell grid: one line down the middle, and a line between cells
    x.strokeStyle = rgba(P.cellLo, 0.9)
    x.lineWidth = Math.max(0.4, w * 0.05)
    x.beginPath()
    x.moveTo(0, lo)
    x.lineTo(0, lo + len)
    for (let i = 1; i < cellsAlong; i++) {
      const y = lo + (len * i) / cellsAlong
      x.moveTo(-w / 2, y)
      x.lineTo(w / 2, y)
    }
    x.stroke()
    x.strokeStyle = rgba(P.frame, 0.85)
    x.lineWidth = Math.max(0.5, w * 0.06)
    rect(x, -w / 2, lo, w, len)
    x.stroke()
  }
  function metal(x, P, x0, y0, x1, y1) {
    const g = x.createLinearGradient(x0, y0, x1, y1)
    g.addColorStop(0, rgba(P.hullHi, 1))
    g.addColorStop(0.5, rgba(P.hull, 1))
    g.addColorStop(1, rgba(P.hullLo, 1))
    return g
  }

  // Station, back layer: the truss across the wheel and the two solar wings at its ends. R = wheel radius in px.
  function stationBack(x, P, R, big) {
    const tw = Math.max(1, R * 0.11)
    x.fillStyle = metal(x, P, -tw, 0, tw, 0)
    rect(x, -tw / 2, -R * 2.75, tw, R * 5.5)
    x.fill()
    const pairs = big ? 3 : 2
    for (const sgn of [-1, 1]) {
      // each wing: two blankets side by side on the truss, from just outside the wheel to the end
      for (const dx of [-0.36, 0.36]) {
        x.save()
        x.translate(dx * R, 0)
        wing(x, P, sgn * R * 1.22, sgn * R * 2.7, R * 0.6, pairs * 2)
        x.restore()
      }
      // the joint where a wing meets the truss
      x.fillStyle = rgba(P.hull, 1)
      rect(x, -R * 0.12, sgn * R * 1.2 - R * 0.05, R * 0.24, R * 0.1)
      x.fill()
    }
    shade(x, R * 2.8, 0.8)
  }
  // Station, the wheel: a tube with its cross-section shaded, joins between modules, dark window sockets, four spokes. It turns.
  function stationWheel(x, P, R, modules) {
    const ro = R
    const ri = R * 0.7
    const g = x.createRadialGradient(0, 0, ri, 0, 0, ro)
    g.addColorStop(0, rgba(P.hullLo, 1))
    g.addColorStop(0.45, rgba(P.hullHi, 1))
    g.addColorStop(0.7, rgba(P.hull, 1))
    g.addColorStop(1, rgba(P.hullLo, 1))
    x.fillStyle = g
    x.beginPath()
    x.arc(0, 0, ro, 0, TAU)
    x.arc(0, 0, ri, 0, TAU, true)
    x.fill()
    // spokes
    const sw = Math.max(0.8, R * 0.075)
    for (let i = 0; i < 4; i++) {
      x.save()
      x.rotate((i * TAU) / 4 + TAU / 8)
      x.fillStyle = metal(x, P, 0, -sw, 0, sw)
      rect(x, R * 0.28, -sw / 2, ri - R * 0.28 + 0.5, sw)
      x.fill()
      x.restore()
    }
    // joins between the modules, and a dark socket in the middle of each module where its window light goes
    x.strokeStyle = rgba(P.seam, 0.95)
    x.lineWidth = Math.max(0.5, R * 0.035)
    x.beginPath()
    for (let i = 0; i < modules; i++) {
      const a = (i * TAU) / modules
      x.moveTo(Math.cos(a) * ri, Math.sin(a) * ri)
      x.lineTo(Math.cos(a) * ro, Math.sin(a) * ro)
    }
    x.stroke()
    x.fillStyle = rgba(P.seam, 1)
    const wr = R * 0.055
    for (let i = 0; i < modules; i++) {
      const a = ((i + 0.5) * TAU) / modules
      x.beginPath()
      x.arc(Math.cos(a) * (ri + ro) * 0.5, Math.sin(a) * (ri + ro) * 0.5, Math.max(0.6, wr), 0, TAU)
      x.fill()
    }
    // a thin bright rim on the outer edge
    x.strokeStyle = rgba(P.hullHi, 0.35)
    x.lineWidth = Math.max(0.4, R * 0.02)
    x.beginPath()
    x.arc(0, 0, ro - x.lineWidth, 0, TAU)
    x.stroke()
  }
  // The wheel's light, on the tube only: a highlight on the near side, the shadow on the far side.
  function wheelShade(x, R) {
    x.beginPath()
    x.arc(0, 0, R, 0, TAU)
    x.arc(0, 0, R * 0.7, 0, TAU, true)
    x.clip()
    const lg = x.createLinearGradient(R, 0, -R, 0)
    lg.addColorStop(0, 'rgba(255,255,255,0.14)')
    lg.addColorStop(0.4, 'rgba(255,255,255,0)')
    lg.addColorStop(0.5, 'rgba(6,8,24,0.12)')
    lg.addColorStop(0.75, 'rgba(6,8,24,0.5)')
    lg.addColorStop(1, 'rgba(6,8,24,0.85)')
    x.fillStyle = lg
    x.fillRect(-R, -R, 2 * R, 2 * R)
  }
  // Station, front layer: the hub, and the docking arm toward the middle of the sky (+x) with a small ship docked at its end.
  function stationFront(x, P, R) {
    const aw = R * 0.13
    x.fillStyle = metal(x, P, 0, -aw, 0, aw)
    rect(x, 0, -aw / 2, R * 1.32, aw)
    x.fill()
    // the docking port and the ship: a capsule across the arm's end
    x.fillStyle = rgba(P.hull, 1)
    x.beginPath()
    x.arc(R * 1.36, 0, R * 0.11, 0, TAU)
    x.fill()
    x.fillStyle = metal(x, P, R * 1.47, -R * 0.2, R * 1.47, R * 0.2)
    x.beginPath()
    x.moveTo(R * 1.44, -R * 0.2)
    x.lineTo(R * 1.62, -R * 0.13)
    x.lineTo(R * 1.62, R * 0.13)
    x.lineTo(R * 1.44, R * 0.2)
    x.closePath()
    x.fill()
    x.fillStyle = rgba(P.hullLo, 1)
    rect(x, R * 1.62, -R * 0.13, R * 0.05, R * 0.26)
    x.fill()
    // the hub: a lit dome with a ring of ports
    const hr = R * 0.3
    const hg = x.createRadialGradient(hr * 0.35, -hr * 0.2, hr * 0.1, 0, 0, hr)
    hg.addColorStop(0, rgba(P.hullHi, 1))
    hg.addColorStop(0.6, rgba(P.hull, 1))
    hg.addColorStop(1, rgba(P.hullLo, 1))
    x.fillStyle = hg
    x.beginPath()
    x.arc(0, 0, hr, 0, TAU)
    x.fill()
    x.strokeStyle = rgba(P.seam, 0.9)
    x.lineWidth = Math.max(0.5, R * 0.03)
    x.beginPath()
    x.arc(0, 0, hr * 0.62, 0, TAU)
    x.stroke()
    shade(x, R * 1.8, 0.75)
  }
  // Satellite, drawn whole: wings along y on booms, a box body, a dish on the outer side (-x), a whip antenna. S = body half-size in px.
  function satellite(x, P, S) {
    x.strokeStyle = rgba(P.hull, 1)
    x.lineWidth = Math.max(0.6, S * 0.14)
    x.beginPath()
    x.moveTo(0, -S * 3.3)
    x.lineTo(0, S * 3.3)
    x.stroke()
    for (const sgn of [-1, 1]) wing(x, P, sgn * S * 1.25, sgn * S * 3.4, S * 1.15, 4)
    // the dish on its arm, facing out
    x.strokeStyle = rgba(P.hull, 1)
    x.lineWidth = Math.max(0.5, S * 0.12)
    x.beginPath()
    x.moveTo(-S * 0.7, 0)
    x.lineTo(-S * 1.25, 0)
    x.stroke()
    const dg = x.createLinearGradient(-S * 1.9, 0, -S * 1.2, 0)
    dg.addColorStop(0, rgba(P.hullLo, 1))
    dg.addColorStop(1, rgba(P.hullHi, 1))
    x.fillStyle = dg
    x.beginPath()
    x.ellipse(-S * 1.4, 0, S * 0.42, S * 1.0, 0, Math.PI / 2, (Math.PI * 3) / 2)
    x.closePath()
    x.fill()
    x.strokeStyle = rgba(P.hullHi, 0.8)
    x.lineWidth = Math.max(0.4, S * 0.08)
    x.beginPath()
    x.moveTo(-S * 1.4, 0)
    x.lineTo(-S * 1.95, 0)
    x.stroke()
    // the body: a box with a foil band and a lid
    x.fillStyle = metal(x, P, S * 0.7, -S * 0.7, -S * 0.7, S * 0.7)
    rect(x, -S * 0.7, -S * 0.85, S * 1.4, S * 1.7)
    x.fill()
    x.fillStyle = rgba(P.hullLo, 0.85)
    rect(x, -S * 0.7, -S * 0.15, S * 1.4, S * 0.3)
    x.fill()
    x.strokeStyle = rgba(P.hullHi, 0.6)
    x.lineWidth = Math.max(0.4, S * 0.08)
    rect(x, -S * 0.7, -S * 0.85, S * 1.4, S * 1.7)
    x.stroke()
    // a whip antenna off the lit corner
    x.strokeStyle = rgba(P.hullHi, 0.9)
    x.lineWidth = Math.max(0.4, S * 0.07)
    x.beginPath()
    x.moveTo(S * 0.55, -S * 0.8)
    x.lineTo(S * 1.5, -S * 1.9)
    x.stroke()
    shade(x, S * 3.4, 0.78)
  }
  // A light: a soft round glow with a bright core, drawn once and copied with 'lighter'.
  function light(make, dpr, r) {
    return sprite(make, 'light|' + r + '|' + dpr, r * 2, r * 2, dpr, (x) => {
      const g = x.createRadialGradient(0, 0, 0, 0, 0, r)
      g.addColorStop(0, 'rgba(255,252,255,1)')
      g.addColorStop(0.18, 'rgba(236,226,255,0.9)')
      g.addColorStop(0.45, rgba(LILAC, 0.35))
      g.addColorStop(1, rgba(LILAC, 0))
      x.fillStyle = g
      x.fillRect(-r, -r, 2 * r, 2 * r)
    })
  }

  // ------------------------------------------------------------ one body, one frame

  // One station's layers onto c (the panel's context, or a sprite's): truss and wings, the wheel turned by spin, the wheel's shade,
  // hub and dock, then the lights. lit(i) gives window i's strength (null: every light off); hubA the hub's and the port's.
  function paintStation(c, P, R, big, modules, spin, lit, hubA, make, dpr, key) {
    const back = sprite(make, 'sb|' + key, R * 5.8, R * 5.8, dpr, (x) => stationBack(x, P, R, big))
    const wheel = sprite(make, 'sw|' + key + '|' + modules, R * 2.1, R * 2.1, dpr, (x) => stationWheel(x, P, R, modules))
    const ws = sprite(make, 'ws|' + key, R * 2.1, R * 2.1, dpr, (x) => wheelShade(x, R)) // turned with the light, not the wheel
    const front = sprite(make, 'sf|' + key, R * 4, R * 4, dpr, (x) => stationFront(x, P, R))
    c.drawImage(back.c, -back.w / 2, -back.h / 2, back.w, back.h)
    c.save()
    c.rotate(spin)
    c.drawImage(wheel.c, -wheel.w / 2, -wheel.h / 2, wheel.w, wheel.h)
    c.restore()
    c.drawImage(ws.c, -ws.w / 2, -ws.h / 2, ws.w, ws.h)
    c.drawImage(front.c, -front.w / 2, -front.h / 2, front.w, front.h)
    if (!lit) return
    const a0 = c.globalAlpha
    c.globalCompositeOperation = 'lighter'
    const lr = Math.max(2, Math.round(R * 0.12))
    const L = light(make, dpr, lr)
    const rm = R * 0.85
    for (let i = 0; i < modules; i++) {
      if (!LIT[i % LIT.length]) continue // a few windows lit, not all: the tube shows between them
      const wa = ((i + 0.5) * TAU) / modules + spin
      c.globalAlpha = a0 * lit(i)
      c.drawImage(L.c, Math.cos(wa) * rm - lr, Math.sin(wa) * rm - lr, lr * 2, lr * 2)
    }
    c.globalAlpha = a0 * hubA
    const hl = Math.max(2, Math.round(R * 0.18))
    const H = light(make, dpr, hl)
    c.drawImage(H.c, -hl, -hl, hl * 2, hl * 2)
    c.drawImage(L.c, R * 1.36 - lr, -lr, lr * 2, lr * 2) // the lit docking port
    c.globalCompositeOperation = 'source-over'
    c.globalAlpha = a0
  }
  // The satellite and its beacon (on: 0..1, 0 = off).
  function paintSatellite(c, P, S, on, make, dpr, key) {
    const body = sprite(make, 'sat|' + key, S * 7.2, S * 7.2, dpr, (x) => satellite(x, P, S))
    c.drawImage(body.c, -body.w / 2, -body.h / 2, body.w, body.h)
    if (!on) return
    const a0 = c.globalAlpha
    c.globalCompositeOperation = 'lighter'
    c.globalAlpha = a0 * on
    const lr = Math.max(2, Math.round(S * 0.42))
    const L = light(make, dpr, lr)
    c.drawImage(L.c, S * 0.45 - lr, S * 0.6 - lr, lr * 2, lr * 2)
    c.globalCompositeOperation = 'source-over'
    c.globalAlpha = a0
  }

  // ------------------------------------------------------------ one body, one frame

  // The needs-you mark: one steady amber ring and a small dot on it, up and to the right. Nothing in it depends on the clock.
  function waitRing(g, r0, col, a) {
    g.lineWidth = 1.8
    g.strokeStyle = rgba(col, 0.85 * a)
    g.beginPath()
    g.arc(0, 0, r0, 0, TAU)
    g.stroke()
    g.fillStyle = rgba(col, 0.95 * a)
    g.beginPath()
    g.arc(r0 * 0.72, -r0 * 0.72, Math.max(3, r0 * 0.16), 0, TAU)
    g.fill()
  }

  // The working mark: a bright ring at r0, and sonar rings rippling out from it. Plain strokes and fills, no sprite: under reduced
  // motion (still) the ripples are drawn once at fixed sizes.
  function busyRings(g, r0, col, t, still, a) {
    const period = 2.2
    const reach = 1.9
    g.lineWidth = 2.6
    g.strokeStyle = rgba(col, 0.9 * a)
    g.beginPath()
    g.arc(0, 0, r0, 0, TAU)
    g.stroke()
    for (let i = 0; i < 2; i++) {
      const ph = still ? 0.35 + i * 0.35 : ((t / period) + i / 2) % 1
      g.lineWidth = 2.4 * (1 - ph * 0.5)
      g.strokeStyle = rgba(col, Math.pow(1 - ph, 1.4) * 0.8 * a)
      g.beginPath()
      g.arc(0, 0, r0 * (1 + ph * reach), 0, TAU)
      g.stroke()
    }
  }

  // o: { x, y } screen position; u: px per world unit; kind; state; chats; alpha 0..1 (dimming while a planet is zoomed);
  // pulse 0..1 (the breath); t: seconds (the wheel's turn and the beacon; fixed under reduced motion); light: the angle from the body
  // to the middle of the sky (where the planets' light comes from); still: reduced motion; make(w, h): a new canvas; dpr.
  // A body that does not move this frame (idle, paused, or anything under reduced motion) is one sprite, lights and all, drawn
  // once: a frame copies it. Only a working body under full motion is put together each frame.
  function drawBot(g, o) {
    const make = o.make
    const dpr = o.dpr || 1
    const P = palette(o.state)
    const a = (o.alpha == null ? 1 : o.alpha) * (o.state === 'paused' ? 0.5 : o.state === 'idle' ? IDLE_ALPHA : 1)
    const need = o.state === 'needs-you'
    const working = o.state === 'working'
    const still = !!o.still
    const moving = working && !still // a bot that needs you is still: its body is one sprite, its mark one steady ring
    const t = o.t || 0
    const pulse = o.pulse == null ? 0.6 : o.pulse
    const size = sizeOf(o) * o.u // px: wheel radius or body half-size
    const ang = o.light || 0
    const station = o.kind === 'station'
    const big = (Number(o.chats) || 0) >= 20
    const modules = big ? 16 : 12
    const key = o.kind + '|' + o.state + '|' + Math.round(size * 2) / 2 + '|' + dpr + '|' + (big ? 'b' : 's')
    g.save()
    g.globalAlpha = a
    g.translate(o.x, o.y)

    if (need) waitRing(g, Math.max(BUSY_MIN_PX, size * (station ? 1.25 : 2.1)), P.halo, a)
    if (working) {
      // a strong halo in the state's colour that breathes (a sprite, scaled and faded each frame)
      const r0 = Math.max(BUSY_MIN_PX, size * (station ? 1.25 : 2.1)) // the busy ring: never smaller than BUSY_MIN_PX, however far out
      const hr = Math.ceil(r0 * 2.6)
      const halo = sprite(make, 'halo|' + o.kind + '|' + o.state + '|' + hr + '|' + dpr, hr * 2, hr * 2, dpr, (x) => {
        const hg = x.createRadialGradient(0, 0, 0, 0, 0, hr)
        hg.addColorStop(0, rgba(P.halo, 0.6))
        hg.addColorStop(0.35, rgba(P.halo, 0.22))
        hg.addColorStop(1, rgba(P.halo, 0))
        x.fillStyle = hg
        x.fillRect(-hr, -hr, hr * 2, hr * 2)
      })
      const k = 1 + 0.08 * pulse
      g.globalCompositeOperation = 'lighter'
      g.globalAlpha = a * (0.7 + 0.3 * pulse)
      g.drawImage(halo.c, -hr * k, -hr * k, hr * 2 * k, hr * 2 * k)
      g.globalCompositeOperation = 'source-over'
      g.globalAlpha = a
      busyRings(g, r0, P.halo, t, still, a)
    }
    g.rotate(ang)

    if (station) {
      const R = size
      if (moving) {
        const spin = (TAU * t) / SPIN_S
        const lit = (i) => 0.55 + 0.45 * (0.5 + 0.5 * Math.sin((TAU * t) / 3 + i * 1.7)) * (0.7 + 0.3 * pulse) // each window breathes out of step
        paintStation(g, P, R, big, modules, spin, lit, 0.75 + 0.25 * pulse, make, dpr, key)
      } else {
        const lit = P.lights ? () => (working ? 0.9 : 0.85) : null
        const whole = sprite(make, 'st|' + key, R * 5.8, R * 5.8, dpr, (x) => paintStation(x, P, R, big, modules, 0, lit, 0.8, make, dpr, key))
        g.drawImage(whole.c, -whole.w / 2, -whole.h / 2, whole.w, whole.h)
      }
    } else {
      const S = size
      if (moving) {
        // the beacon blinks while working: a short flash every 1.6 s
        paintSatellite(g, P, S, P.lights ? ((t % 1.6) / 1.6 < 0.22 ? 1 : 0.18) : 0, make, dpr, key)
      } else {
        const whole = sprite(make, 'sa|' + key, S * 7.2, S * 7.2, dpr, (x) => paintSatellite(x, P, S, P.lights ? 0.8 : 0, make, dpr, key))
        g.drawImage(whole.c, -whole.w / 2, -whole.h / 2, whole.w, whole.h)
      }
    }
    g.restore()
  }


  // ------------------------------------------------------------ where a bot sits (Designer round 3 C, 2026-12-16: "bot-forward")
  // A bot's place says what it is doing. Its target, by state:
  //   needs you (red)                    -> the clearing in the middle of the sky. Two or more there are kept apart (centreSpots, and
  //                                         the panel runs them through field.js with the planets). None there: the middle is empty sky.
  //   working with live workers          -> parked beside the planet where most of its live workers are, at PARK_SCALE, label on.
  //   working with no live worker        -> just round the clearing (a chat-only turn).
  //   idle or paused                     -> the outer ring at RIM_SCALE (half size), no label unless hovered (planBots).
  // An idle bot whose workers still run is out working too: it parks. Paused wins over everything; needs you over workers.
  // Under full motion a bot glides from one place to the next over GLIDE_S; under reduced motion it jumps.
  const PARK_SCALE = 1.35
  const DOCK_SCALE = 0.8 // a docked bot at rest: smaller than a busy one, larger than the rim's quiet fleet
  const RIM_SCALE = 0.5 // a resting bot on the outer ring is drawn at half size, so a quiet fleet makes a quiet rim
  const GLIDE_S = 2.4
  const AROUND_R = 27 // the ring just round the clearing (world units), inside the first planet orbit (44) when nothing is in the middle
  const PARK_GAP = 3 // between a parked bot's reach and its planet's edge
  const PARK_TURNS = 24 // a parked bot's spots round its planet: half a turn in this many steps each way
  const PARK_STEPS = 4 // when no spot round its planet is clear, it steps outward this many times (each step: its reach)
  const ASTRO_OUT = 4.5 // an astronaut floats this far outside its planet's edge (world units)
  const ASTRO_FAN = 0.5 // radians between two astronauts by one planet
  const live = (a) => a && a.state !== 'done'
  function liveAstronauts(bot) {
    return (bot && Array.isArray(bot.astronauts) ? bot.astronauts : []).filter(live)
  }
  // home: the body a bound bot docks at (Orbit 1.2, concept 2 "Docked at home"): its first bound project the sky draws, or null. A bound
  // bot never sits on the rim: it docks beside home whether idle, working, needs you, paused or with workers out (they may be away: a
  // cable says so). Only an unbound bot that needs you goes to the clearing.
  function placeOf(bot, home) {
    if (home && bot && bot.state === 'paused') return 'docked'
    if (!bot || bot.state === 'paused') return 'rim'
    // one that needs you stays at its dock with the needs-you marker on it (picked 2026-12-18)
    if (home) return 'docked'
    if (bot.state === 'needs-you') return 'clearing'
    if (liveAstronauts(bot).length > 0) return 'parked'
    if (bot.state === 'working') return 'around'
    return 'rim'
  }
  // The planet (body id) where the bot has the most live workers; a tie goes to the one listed first.
  function parkPlanet(bot) {
    const n = new Map()
    for (const a of liveAstronauts(bot)) n.set(a.planet, (n.get(a.planet) || 0) + 1)
    let best = null
    for (const [k, v] of n) if (best === null || v > n.get(best)) best = k
    return best
  }
  // How far a body's drawing reaches from its centre (world units): a station's solar wings end 2.75 wheel radii out along its truss, a
  // satellite's 3.4 body sizes. The label placer keeps names and labels clear of that, not just of the hub.
  function spanOf(kind, size) {
    return size * (kind === 'station' ? 2.75 : 3.4)
  }
  // How far a bot keeps others off in the middle (world units): its busy ring, which is wider than the body and never under BUSY_MIN_PX
  // on screen (u: px per world unit; at a narrow panel that floor is what decides), with a margin.
  function keepOf(kind, size, u) {
    return Math.max(size * (kind === 'station' ? 1.25 : 2.1), u > 0 ? BUSY_MIN_PX / u : 0) * 1.2
  }
  // n spots in the clearing round (0, 0), base: the least distance from the middle (0 with nothing there; past the sun's system with a
  // sun). One bot with nothing in the middle sits on it; more sit on a circle wide enough that neighbours are 2.2 keeps apart.
  function centreSpots(n, base, keep) {
    if (n <= 0) return []
    if (n === 1 && !(base > 0)) return [{ x: 0, y: 0 }]
    const r = Math.max(base || 0, n > 1 ? (keep * 2.2) / (2 * Math.sin(Math.PI / n)) : 0)
    return Array.from({ length: n }, (_, i) => {
      const a = Math.PI + (i * TAU) / n
      return { x: Math.cos(a) * r, y: Math.sin(a) * r }
    })
  }
  // n spots on the ring just round the clearing, the first below the middle.
  function aroundSpots(n, r) {
    return Array.from({ length: n }, (_, i) => {
      const a = Math.PI / 2 + (i * TAU) / n
      return { x: Math.cos(a) * r, y: Math.sin(a) * r }
    })
  }
  // How far a bot's drawing reaches from its centre (world units; u: px per world unit, the drawn scale): its wings (spanOf) and, while it
  // is busy, its halo sprite (drawBot: 2.6 busy-ring radii, breathing up to 1.08 of that). A parked bot keeps all of it on the panel.
  function drawnReachOf(kind, size, u, busy) {
    const wings = spanOf(kind, size)
    if (!busy || !(u > 0)) return wings
    const r0 = Math.max(BUSY_MIN_PX, size * u * (kind === 'station' ? 1.25 : 2.1))
    return Math.max(wings, (Math.ceil(r0 * 2.6) * 1.08) / u)
  }
  // Beside a planet { x, y, r }: on its outer side, swung round the planet toward the free side as little as it takes to keep the bot clear.
  // reach: its scaled hit radius (how far off the planet it sits); over(x, y): how far the bot's drawing at (x, y) would land on what it
  // must keep off (the panel's edge, another parked bot; 0 or less: clear). It tries the outer side, then ever wider turns either way (a
  // 7.5 degree step, so the swing reads as a slide, not a jump); when no spot round the planet is clear, the same again a reach further
  // out, up to PARK_STEPS times; with no clear spot at all, the one that lands least.
  // gap: room left between the planet's edge and the bot's reach (PARK_GAP by default; the panel adds an astronaut's height, so its
  // workers float in the open between the two).
  function parkSpot(p, reach, over, gap) {
    const a0 = Math.hypot(p.x, p.y) > 1e-6 ? Math.atan2(p.y, p.x) : -Math.PI / 2
    const d0 = p.r + reach + (gap > 0 ? gap : PARK_GAP)
    let best = null
    let bestOver = Infinity
    for (let k = 0; k <= (over ? PARK_STEPS : 0); k++) {
      const d = d0 + k * reach
      for (let i = 0; i <= PARK_TURNS; i++) {
        for (const da of i === 0 ? [0] : i === PARK_TURNS ? [Math.PI] : [(i * Math.PI) / PARK_TURNS, (-i * Math.PI) / PARK_TURNS]) {
          const s = { x: p.x + Math.cos(a0 + da) * d, y: p.y + Math.sin(a0 + da) * d }
          const o = over ? over(s.x, s.y) : 0
          if (o <= 0) return s
          if (o < bestOver) {
            best = s
            bestOver = o
          }
        }
      }
    }
    return best
  }
  // One step of a bot's move. prev: what the last frame kept ({ key, fx, fy, mix, x, y }) or null; key names the place (a change of key
  // starts a glide from where the bot is drawn now); target: { x, y } this frame. Still (reduced motion) or a first sight jumps.
  function glide(prev, key, target, dt, still) {
    if (!prev || still) return { key, fx: target.x, fy: target.y, mix: 1, x: target.x, y: target.y }
    let fx = prev.fx
    let fy = prev.fy
    let mix = prev.mix
    if (prev.key !== key) {
      fx = prev.x
      fy = prev.y
      mix = 0
    }
    mix = Math.min(1, mix + Math.max(0, dt || 0) / GLIDE_S)
    if (mix >= 1) return { key, fx, fy, mix: 1, x: target.x, y: target.y } // arrived: exactly on its place, as a bot that never moved
    const e = mix * mix * (3 - 2 * mix)
    return { key, fx, fy, mix, x: fx + (target.x - fx) * e, y: fy + (target.y - fy) * e }
  }
  // k astronauts by a planet { x, y, r }, on the side facing their bot at (bx, by), fanned ASTRO_FAN apart.
  function fanSpots(p, bx, by, k) {
    const base = Math.atan2(by - p.y, bx - p.x)
    const d = p.r + ASTRO_OUT
    return Array.from({ length: k }, (_, i) => {
      const a = base + (i - (k - 1) / 2) * ASTRO_FAN
      return { x: p.x + Math.cos(a) * d, y: p.y + Math.sin(a) * d }
    })
  }
  // What still orbits a bot as a moon: its subs, less the workers drawn as astronauts (each worker is drawn once).
  function moonSubs(bot) {
    const subs = bot && Array.isArray(bot.subs) ? bot.subs : []
    const ids = new Set((bot && Array.isArray(bot.astronauts) ? bot.astronauts : []).map((a) => a.id))
    return ids.size ? subs.filter((x) => !ids.has(x.id)) : subs
  }
  // The snapshot's worktrees less those an astronaut stands for: a worker drawn as an astronaut is not also a dot on its planet. A plain
  // session no bot started stays. extra: astronauts per planet body id ('p:<id>' or 'sun'), so a planet keeps the size its agents give it.
  function withoutAstronauts(planets, inner, bots) {
    const ws = new Set()
    const extra = new Map()
    for (const b of Array.isArray(bots) ? bots : []) {
      for (const a of Array.isArray(b.astronauts) ? b.astronauts : []) {
        ws.add(a.workspaceId)
        extra.set(a.planet, (extra.get(a.planet) || 0) + 1)
      }
    }
    const keep = (moons) => (ws.size ? moons.filter((m) => !ws.has(m.id)) : moons)
    return { planets: (planets || []).map((p) => (ws.size ? { ...p, moons: keep(p.moons) } : p)), inner: keep(inner || []), extra }
  }

  // ------------------------------------------------------------ the astronaut (Designer, round 4, 2026-12-16)
  // drawAstronaut(ctx, x, y, size, angle, stateColor, lightDir, still, seed): one spacewalking worker. Plain canvas 2D, no sprites.
  //   x, y        the tether clip at the waist, in px: draw the tether to (x, y) first, then this, so the line meets the clip.
  //   size        the figure's height in px, helmet top to boots (16 in the sky, 20 while a planet is zoomed).
  //   angle       radians, 0 = head up: atan2(dy, dx) + PI/2 of the tether's direction at the astronaut, so the head points away from the bot.
  //   stateColor  [r, g, b] (like BEAM) or '#rrggbb': cyan working, amber needs you, green done.
  //   lightDir    the direction from the figure to the middle of the sky (drawBot's `light`).
  //   still       reduced motion. The pose is static either way; drift belongs to the caller and stops when still is true.
  //   seed        any integer (hash of the dispatch id): bends the knees and elbows and leans the torso, so two side by side are not clones.
  // Under 20 px (SMALL_PX) the suit loses its white highlight, gets a 1 px seam outline and thicker limbs, the glow is stronger and the
  // seams, chest box and glove dots are left out, so it reads as a figure at 16 px.
  const ASTRO_SMALL_PX = 20
  const HI = [236, 232, 252] // hullHi
  const MID = [176, 166, 222] // hull
  const LO = [84, 76, 138] // hullLo
  const SEAM = [52, 46, 96] // seam
  const PACK = [118, 110, 170] // backpack and boots: a step darker than the suit
  const GLASS = [16, 18, 44]

  function toRgb(c) {
    if (Array.isArray(c)) return c
    const h = String(c || '#8fe6ff').replace('#', '')
    const n = parseInt(h.length === 3 ? h.split('').map((d) => d + d).join('') : h, 16)
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
  }
  function rng(seed) {
    let s = (Math.abs(seed | 0) % 2147483646) + 1
    return () => (s = (s * 16807) % 2147483647) / 2147483647
  }

  function drawAstronaut(ctx, x, y, size, angle, stateColor, lightDir, still, seed) {
    if (!(size > 0)) return
    const u = size / 23 // px per grid unit
    const small = size < ASTRO_SMALL_PX
    const col = toRgb(stateColor)
    const r = rng(seed || 0)
    const j = (k) => (r() - 0.5) * 2 * k // jitter in grid units
    const lean = j(0.09) // torso lean, radians
    const flip = (seed | 0) % 2 ? -1 : 1 // which arm reaches

    // suit tones: darker when small, so it reads as a figure, not a white bean
    const hi = small ? mix(HI, MID, 0.3) : HI
    const mid = MID
    const lo = small ? mix(LO, SEAM, 0.2) : LO
    const pack = small ? mix(PACK, SEAM, 0.2) : PACK

    ctx.save()
    // state glow: soft, the agent's colour, so it can be found at a glance (as the placeholder did)
    const gr = size * (small ? 1.05 : 0.85)
    const glow = ctx.createRadialGradient(x, y - 2 * u, 0, x, y - 2 * u, gr)
    glow.addColorStop(0, rgba(col, small ? 0.5 : 0.22))
    glow.addColorStop(1, rgba(col, 0))
    ctx.fillStyle = glow
    ctx.beginPath()
    ctx.arc(x, y - 2 * u, gr, 0, Math.PI * 2)
    ctx.fill()

    ctx.translate(x, y)
    ctx.rotate(angle + lean)
    ctx.scale(u, u) // from here on, grid units; the origin is the waist clip
    ctx.translate(0, -2.2) // the grid's origin sits mid-torso; the clip is 2.2 units below it

    // light in the figure's own frame
    const la = lightDir - angle - lean
    const lx = Math.cos(la), ly = Math.sin(la)
    const shade = (c0, c1, c2) => {
      const gd = ctx.createLinearGradient(lx * 7, ly * 7, -lx * 7, -ly * 7)
      gd.addColorStop(0, rgba(c0))
      gd.addColorStop(0.5, rgba(c1))
      gd.addColorStop(1, rgba(c2))
      return gd
    }
    const suit = shade(hi, mid, lo)
    const dark = shade(mix(pack, HI, 0.15), pack, mix(pack, SEAM, 0.6))
    const lw = 1 / u // 1 px in grid units
    const outline = () => { if (small) { ctx.strokeStyle = rgba(SEAM, 0.9); ctx.lineWidth = lw; ctx.stroke() } }
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'

    // limb: two segments with a joint, drawn as a thick round line (outline under it when small)
    const limb = (pts, w, fill) => {
      const path = () => { ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]); for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]) }
      if (small) { path(); ctx.strokeStyle = rgba(SEAM, 0.9); ctx.lineWidth = w + 2 * lw; ctx.stroke() }
      path(); ctx.strokeStyle = fill; ctx.lineWidth = w; ctx.stroke()
    }
    const rrect = (x0, y0, w, h, rad) => {
      ctx.beginPath()
      ctx.moveTo(x0 + rad, y0)
      ctx.arcTo(x0 + w, y0, x0 + w, y0 + h, rad)
      ctx.arcTo(x0 + w, y0 + h, x0, y0 + h, rad)
      ctx.arcTo(x0, y0 + h, x0, y0, rad)
      ctx.arcTo(x0, y0, x0 + w, y0, rad)
      ctx.closePath()
    }

    // pose: a relaxed float. Hips a little flexed, knees bent, arms loose, one reaching. The seed nudges each joint.
    const kneeA = [-2.3 + j(0.5), 6.6 + j(0.4)], footA = [-1.0 + j(0.5), 10.4 + j(0.3)]
    const kneeB = [1.9 + j(0.5), 5.9 + j(0.4)], footB = [3.1 + j(0.6), 9.6 + j(0.4)]
    const elbA = [-4.6 + j(0.4), -1.6 + j(0.5)], handA = [-3.9 + j(0.5), 1.4 + j(0.5)]
    const elbB = [4.7 + j(0.4), -2.6 + j(0.5)], handB = [6.3 + j(0.5), -0.2 + j(0.6)]
    const arm = (side) => (side * flip < 0 ? [[-2.7 * flip, -4.2], [elbA[0] * flip, elbA[1]], [handA[0] * flip, handA[1]]] : [[2.7 * flip, -4.2], [elbB[0] * flip, elbB[1]], [handB[0] * flip, handB[1]]])
    const limbW = small ? 2.2 : 1.6 // thin, but never under ~1 px at 12 px tall

    // far side first: back leg, back arm, backpack
    limb([[-1.0, 2.6], kneeA, footA], limbW, suit)
    limb(arm(-1), limbW * 0.9, suit)

    // PLSS backpack: a box on the back, wider than the shoulders, a step darker
    rrect(-4.5, -6.6, 2.6, 8.0, 0.6)
    ctx.fillStyle = dark
    ctx.fill()
    outline()

    // torso: hard upper torso, a narrower waist, a ring at the hips
    ctx.beginPath()
    ctx.moveTo(-2.7, -5.4)
    ctx.quadraticCurveTo(0, -6.3, 2.7, -5.4)
    ctx.lineTo(2.4, 0.4)
    ctx.quadraticCurveTo(2.2, 2.6, 0, 2.8)
    ctx.quadraticCurveTo(-2.2, 2.6, -2.4, 0.4)
    ctx.closePath()
    ctx.fillStyle = suit
    ctx.fill()
    outline()
    if (!small) {
      ctx.strokeStyle = rgba(SEAM, 0.55) // waist ring and the chest control box
      ctx.lineWidth = lw * 0.9
      ctx.beginPath(); ctx.moveTo(-2.3, 0.9); ctx.quadraticCurveTo(0, 1.5, 2.3, 0.9); ctx.stroke()
      rrect(-1.3, -3.6, 2.6, 1.7, 0.3)
      ctx.fillStyle = rgba(mix(pack, SEAM, 0.2))
      ctx.fill()
      ctx.fillStyle = rgba(col, 0.9) // one status light on the chest box
      ctx.beginPath(); ctx.arc(0.6, -2.75, 0.32, 0, Math.PI * 2); ctx.fill()
    }

    // near leg and boots
    limb([[1.0, 2.6], kneeB, footB], limbW, suit)
    const boot = (f, k) => {
      const a = Math.atan2(f[1] - k[1], f[0] - k[0])
      ctx.save(); ctx.translate(f[0], f[1]); ctx.rotate(a - Math.PI / 2)
      rrect(-1.05, -0.4, 2.3 + 0.6, 1.5, 0.5) // toe forward (+x before the turn)
      ctx.fillStyle = dark; ctx.fill(); outline()
      ctx.restore()
    }
    boot(footA, kneeA)
    boot(footB, kneeB)

    // near arm and gloves
    limb(arm(1), limbW * 0.9, suit)
    if (!small) {
      ctx.fillStyle = dark
      for (const p of [arm(1)[2], arm(-1)[2]]) { ctx.beginPath(); ctx.arc(p[0], p[1], 0.85, 0, Math.PI * 2); ctx.fill() }
    }

    // neck ring and helmet: smaller than the torso (diameter 4.8 vs 5.4 shoulders), with a tinted visor
    ctx.fillStyle = rgba(mix(mid, SEAM, 0.4))
    rrect(-1.6, -6.7, 3.2, 1.1, 0.4); ctx.fill()
    ctx.beginPath(); ctx.arc(0.1, -8.6, 2.4, 0, Math.PI * 2)
    ctx.fillStyle = suit; ctx.fill(); outline()
    // visor: dark glass tinted with the state colour, turned a little toward the reaching hand
    const vx = 0.55 * flip
    ctx.beginPath(); ctx.ellipse(vx, -8.5, 1.75, 1.35, 0, 0, Math.PI * 2)
    const vg = ctx.createLinearGradient(vx - 1.6, -9.8, vx + 1.6, -7.2)
    vg.addColorStop(0, rgba(mix(GLASS, col, small ? 0.75 : 0.45)))
    vg.addColorStop(1, rgba(mix(GLASS, col, small ? 0.35 : 0.12)))
    ctx.fillStyle = vg; ctx.fill()
    // glint: a small arc of the state colour, brightest on the lit side
    ctx.strokeStyle = rgba(mix(col, [255, 255, 255], 0.35), 0.95)
    ctx.lineWidth = Math.max(lw, 0.45)
    ctx.beginPath(); ctx.arc(vx, -8.5, 1.15, la - 0.7, la + 0.5); ctx.stroke()

    ctx.restore()
  }

  const api = { DOCK_SCALE, planBots, drawBot, drawAstronaut, placeOf, parkPlanet, liveAstronauts, keepOf, spanOf, drawnReachOf, centreSpots, aroundSpots, parkSpot, glide, fanSpots, moonSubs, withoutAstronauts, PARK_SCALE, RIM_SCALE, PARK_GAP, PARK_STEPS, GLIDE_S, AROUND_R, ASTRO_OUT, ASTRO_SMALL_PX, sizeOf, palette, isBusy, BEAM, IDLE_ALPHA, clearCache: () => cache.clear(), SATELLITE_SIZE, STATION_MIN_R, STATION_MAX_R, OUTSIDE, SPIN_S }
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.OrbitBots = api
})(typeof window !== 'undefined' ? window : globalThis)
