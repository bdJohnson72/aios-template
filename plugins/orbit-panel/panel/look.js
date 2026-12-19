// A planet's look and spin, from a hash of its project id (a little variety, and a slow turn on the axis).
// Pure: no DOM, no canvas, so test/look.test.ts runs it under node. orbit.js loads this as a classic script (window.OrbitLook);
// node gets module.exports. Stable: the same id gives the same look on every reload, because nothing here reads time or Math.random.
//
// planetLook(id) -> {
//   kind:   'bands' | 'craters' | 'storm' | 'caps'
//   hue1, hue2:  base and second hue in degrees, both inside HUE_MIN..HUE_MAX (blue to violet) and at least HUE_GAP apart
//   base, second, light, dark:  [r, g, b] pastels from those hues (light/dark = tints of the base)
//   tilt:   band tilt in radians, small (|tilt| <= TILT_MAX)
//   period: seconds for one turn on its own axis, SPIN_MIN..SPIN_MAX (never faster than 100 s)
//   spin0:  starting turn, radians
//   ring:   null, or a ring round the planet (the extra scenery): { inner, outer, flat, gap, tone, a }  inner/outer in planet radii,
//           flat the ellipse's height over its width, gap where a dark lane falls (0..1 across the ring), tone 'light' | 'second'.
//           Gas planets (bands, storm) wear one more often than rocky ones. Drawn after every other value, so adding it changed none.
//   marks:  the surface features, in sphere units: { type: 'band', y, h, tone, a } | { type: 'cap', side, edge, tone, a } |
//           { type: 'blob', x, y, rx, ry, tone, a, ring }   x is longitude as a fraction of a turn (0..1), y is -1..1 up the sphere,
//           rx, ry are in sphere radii, tone is 'second' | 'light' | 'dark'
// }
//
// Colours stay inside the panel's palette: navy, cyan (--accent, the working colour), amber (--hot), lilac (--captain) and no
// pink or rose, so the band stops where the old planet colours did. Those were pastels from 192 to 278 degrees; the band here is 208 to 280,
// so a planet is never amber (20 to 50), never the done green (134), and never the working cyan (196): HUE_MIN keeps 12 degrees off it.
// With only 72 degrees of hue to spread, the variety also comes from lightness and saturation (base lightness 0.66 to 0.84), the pattern and the tilt.
;(function (root) {
  'use strict'

  const TAU = Math.PI * 2
  const HUE_MIN = 208
  const HUE_MAX = 280
  const HUE_GAP = 30 // base and second hue differ by at least this, so the second colour reads
  const TILT_MAX = 0.26 // 15 degrees
  const SPIN_MIN = 100 // seconds a turn; D13: nothing moves faster than 100 s
  const SPIN_MAX = 190
  const KINDS = ['bands', 'craters', 'storm', 'caps']

  function hash(str) {
    let h = 2166136261
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i)
      h = Math.imul(h, 16777619)
    }
    return h >>> 0
  }
  function rng(seed) {
    return function () {
      seed |= 0
      seed = (seed + 0x6d2b79f5) | 0
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }
  function hsl(h, s, l) {
    const a = s * Math.min(l, 1 - l)
    const f = (n) => {
      const k = (n + h / 30) % 12
      return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))))
    }
    return [f(0), f(8), f(4)]
  }
  const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t))

  function planetLook(id) {
    const r = rng(hash(String(id)) ^ 0x9e3779b9)
    const kind = KINDS[Math.floor(r() * KINDS.length)]
    const hue1 = HUE_MIN + Math.floor(r() * (HUE_MAX - HUE_MIN + 1))
    let hue2 = HUE_MIN + Math.floor(r() * (HUE_MAX - HUE_MIN + 1))
    if (Math.abs(hue2 - hue1) < HUE_GAP) hue2 = hue1 + HUE_GAP <= HUE_MAX ? hue1 + HUE_GAP : hue1 - HUE_GAP // step away, inside the band
    const base = hsl(hue1, 0.55 + r() * 0.25, 0.66 + r() * 0.16)
    const second = hsl(hue2, 0.5 + r() * 0.15, 0.54 + r() * 0.08)
    const light = mix(base, [255, 255, 255], 0.5)
    const dark = mix(base, [12, 20, 60], 0.55)
    const tilt = (r() * 2 - 1) * TILT_MAX
    const period = SPIN_MIN + r() * (SPIN_MAX - SPIN_MIN)
    const spin0 = r() * TAU
    const marks = []
    const blob = (x, y, rx, ry, tone, a, ring) => marks.push({ type: 'blob', x, y, rx, ry, tone, a, ring: !!ring })

    if (kind === 'bands') {
      const n = 5 + Math.floor(r() * 3)
      for (let i = 0; i < n; i++) {
        const y = -0.85 + (1.7 * (i + 0.5)) / n + (r() - 0.5) * 0.08
        marks.push({ type: 'band', y, h: 0.07 + r() * 0.1, tone: i % 3 === 1 ? 'light' : 'second', a: 0.45 + r() * 0.3 })
      }
      // a spot, so the turning shows (stripes alone look the same at every longitude)
      blob(r(), (r() < 0.5 ? -1 : 1) * (0.15 + r() * 0.25), 0.2 + r() * 0.08, 0.12 + r() * 0.04, 'dark', 0.7, false)
    } else if (kind === 'craters') {
      const n = 9 + Math.floor(r() * 5)
      for (let i = 0; i < n; i++) {
        const rad = 0.07 + r() * 0.1
        blob(r(), (r() * 2 - 1) * 0.78, rad, rad, i % 3 === 0 ? 'second' : 'dark', 0.65 + r() * 0.2, true)
      }
    } else if (kind === 'storm') {
      for (let i = 0; i < 3; i++) marks.push({ type: 'band', y: -0.5 + i * 0.5 + (r() - 0.5) * 0.1, h: 0.1 + r() * 0.06, tone: 'second', a: 0.45 })
      const y = (r() < 0.5 ? -1 : 1) * (0.18 + r() * 0.2)
      const x = r()
      blob(x, y, 0.34 + r() * 0.08, 0.2 + r() * 0.04, 'light', 0.6, false)
      blob(x, y, 0.22, 0.11, 'second', 0.85, true)
      blob((x + 0.35 + r() * 0.3) % 1, -y * 0.8, 0.08, 0.05, 'dark', 0.5, false)
    } else {
      marks.push({ type: 'cap', side: 1, edge: 0.7 + r() * 0.08, tone: 'light', a: 0.9 })
      marks.push({ type: 'cap', side: -1, edge: 0.72 + r() * 0.08, tone: 'second', a: 0.75 })
      marks.push({ type: 'band', y: (r() * 2 - 1) * 0.2, h: 0.1 + r() * 0.07, tone: 'second', a: 0.35 })
      for (let i = 0; i < 3; i++) blob(r(), (r() * 2 - 1) * 0.45, 0.1 + r() * 0.07, 0.07 + r() * 0.03, i === 0 ? 'dark' : 'light', 0.5, false)
    }
    const gas = kind === 'bands' || kind === 'storm'
    const ring = r() < (gas ? 0.55 : 0.18) ? { inner: 1.32 + r() * 0.12, outer: 1.85 + r() * 0.3, flat: 0.24 + r() * 0.12, gap: 0.45 + r() * 0.25, tone: r() < 0.5 ? 'light' : 'second', a: 0.5 + r() * 0.2 } : null
    return { kind, hue1, hue2, base, second, light, dark, tilt, period, spin0, marks, ring }
  }

  const api = { planetLook, hash, rng, hsl, HUE_MIN, HUE_MAX, HUE_GAP, TILT_MAX, SPIN_MIN, SPIN_MAX, KINDS }
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.OrbitLook = api
})(typeof window !== 'undefined' ? window : globalThis)
