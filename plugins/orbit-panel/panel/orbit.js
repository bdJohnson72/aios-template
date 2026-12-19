// Orbit panel renderer. Data comes only from the worker's snapshot (plugin API, D2).
// The sun is optional (the `center` setting): a project, or the agent that runs in one, with the project's own worktrees and agents orbiting it directly (D4). With no center, nothing sits in the middle but the bots that need you (bots.js placeOf).
// Other projects are planets. Only agents are dots (D21, 2026-12-11): a worktree is never a body. One worktree: its agents orbit the
// planet directly. Two or more: each worktree is a faint ring and its agents sit on it. Planning lives in system.js (tested under node).
//
// Look: mockup D (orbit-mockups.html, direction D, "the mix"): C's painterly base (pre-shaded planets lit by the sun with a
// shadow side, three star layers drifting at different depths, a smudged nebula, an aurora curtain hung from an agent that
// needs you), plus B's thin links between the agents of one project, a bare bezel ring (decoration only), and A's
// shooting star when an agent finishes. Sans labels only. The drawing is ported from that file's initC(mix) with real data.
//
// Motion (D13): every orbit period is 100-280 s (agents 100-135, planets 225-280); the star layers drift on 140-190 s sines; the amber breath is a 5 s glow
// fade, not an orbit. Reduced motion (the OS setting or the plugin's own override) draws one still frame and runs no
// animation: no orbit, no drift, no pulse, no shooting star; amber stays amber (a fixed-strength aurora and glow).
'use strict'

const DONE_FADE_MS = 10 * 60 * 1000
const RESYNC_MS = 30 * 1000
const VIEW = 336 // logical width of the whole sky at zoom 1 (orbits and sizes are in these units)
const TAU = Math.PI * 2
const FPS = 30 // the mockup's frame budget
const SHOT_MS = 3500 // a shooting star flies for this long after an agent finishes
// Orbit periods in seconds (D13, slowed 1.6x on 2026-12-11): agents 100-135, planets 225-280; nothing is faster than 100.
// Label sizes in px (2026-12-11): planet names 15, the sun's 17, a bot's 14; the rest of the panel's text is 13 or more (orbit.css).
// The "Label size" setting (labelSize) picks a row of LABEL_SIZES; default is those sizes exactly. Small keeps 13 px as the floor.
const LABEL_SIZES = { small: { planet: 13, sun: 15, bot: 13 }, default: { planet: 15, sun: 17, bot: 14 }, large: { planet: 19, sun: 21, bot: 18 } }
let FONT_PLANET = 15
const IDLE_SIZE = 5.5 // an idle project's planet: small
const IDLE_DIM = 0.55 // and dim
let FONT_SUN = 17
let FONT_BOT = 14 // a busy bot's label
const LABEL_EDGE = 6 // px a bot label keeps inside the canvas edge (a host's rounded corner or border can cover the last few)
const MOON_T0 = 100
const MOON_TV = 36
const PLANET_T0 = 225
const PLANET_T1 = 280
// The plane is seen from above by default. The view angle (the `tilt` setting, tilt.js) tips it toward the viewer: places on the
// plane are projected (orbits become ellipses), bodies stay round and the same size, and nearer ones draw over farther ones.
const REACH = 152 // world radius of the bezel, the outermost thing in the sky
const SANS = '"Space Grotesk","Avenir Next","Helvetica Neue",system-ui,sans-serif'

const $ = (id) => document.getElementById(id)
const cv = $('sky')
const g = cv.getContext('2d')
const card = $('card')
const app = $('app')

const S = {
  snap: null,
  motion: 'auto', // auto | reduced | full (storage override, so a screenshot can show both)
  reduced: false,
  bodies: [],
  byId: new Map(),
  rings: [],
  zoomId: null,
  hoverId: null,
  hold: null, // screenshots only (orbit.hover.set): a body whose hover card is held open
  pinnedId: null,
  cam: { x: 0, y: 0, k: 1 },
  tilt: 0, // the view angle in radians (tilt.js); 0 = top-down
  scenery: true, // the extra scenery (the `scenery` setting, scenery.js)
  tiltDragging: false, // the slider is held: the local value wins over the snapshot's until it is let go
  t: 0, // virtual seconds; stops while a body is hovered or pinned so targets hold still
  clock: null, // screenshots only (orbit.clock.set): when a number, the virtual clock is held at it
  last: 0,
  dt: 0,
  lastDraw: 0,
  raf: 0,
  pointer: { x: 0, y: 0 },
  w: 0,
  h: 0,
  dpr: 1,
  sx: 1,
  sy: 1,
  ox: 0,
  oy: 0,
  shots: new Map(), // agent key -> world position where its shooting star started
  perf: { ring: new Float32Array(150), ball: new Float32Array(150), ballT: 0, n: 0 }, // ball = ms a frame spent drawing the planets' turning surfaces
  dec: null, // D14: { items, reach, replyAt, dev, errors } from the worker
  trayOpen: false,
  settingsOpen: false,
  busy: null,
  results: {}, // card id -> { ok, msg } of the last click
  queueOpen: null, // null = default (open in test mode, shut otherwise)
  ranAt: -1, // performance.now() of the last frame that ran (kick's wake timer)
  glide: new Map(), // bot id -> its glide between places (bots.js glide); kept across snapshots, so a new layout does not make a bot jump
  glideScale: new Map(), // bot id -> its drawn scale, easing to PARK_SCALE and back
  clearR: 0,
  aroundR: 27,
  // Concept 3 (rail.js): the system's box is the canvas less the docked rail on the right; cx is its middle on screen
  railOn: false, // the bot ring is on, so there is a rail
  docked: false,
  railW: 0,
  railOpen: false, // the sidebar's toggle
  sw: 0,
  cx: 0,
  cables: [], // [{ bot, planet, n }]: one per busy bot (rail.js cables)
  railRows: new Map() // worker id -> its row element in the rail
}

const { hash, rng } = OrbitLook // seeded hash and generator, shared with look.js (tested under node)
const clamp = (v, a, b) => Math.min(b, Math.max(a, v))
const isNeed = (a) => a && (a.state === 'blocked' || a.state === 'waiting')
const BOT_STATE = { 'needs-you': 'needs you', working: 'working', idle: 'idle', paused: 'paused' }
// Subagents (src/subagents.ts): the Claude Code subagents a session started and the Orca workers a bot started. Each is a tiny moon
// on a faint ring round the dot or bot that started it: a working one is a bright speck that goes round, a finished one turns green and
// fades over SUB_FADE_MS, then the worker stops sending it. The card of the parent lists them by description.
const SUB_T = 24 // seconds a lap (the fastest thing in the sky, so it reads as busy; a still sky leaves them where they are)
const SUB_FADE_MS = 90 * 1000 // src/subagents.ts FINISHED_SHOW_MS
const SUB_MAX_DRAWN = 8 // more than this draws 8 and the card says how many
// A bot's workers (concept 3): one cable from the bot to its planet with a count badge; the rail draws each worker as an astronaut
// (bots.js drawAstronaut) at RAIL_ASTRO px. ASTRO_PX is the room a parked bot leaves between itself and its planet for the cable.
const ASTRO_PX = 16
const RAIL_ASTRO = 26
const BADGE_R = 12
const FONT_BADGE = 13
const astroCol = (st) => (st === 'needs-you' ? COL.hot : st === 'done' ? COL.grn : COL.cyan) // the agent colours: working, needs you, done

// ---------------------------------------------------------------- colour

const COL = {
  cyan: [127, 220, 255],
  hot: [255, 162, 87],
  grn: [150, 235, 172],
  fg1: [233, 238, 248],
  fg2: [152, 164, 189],
  line: [150, 180, 255],
  lilac: [190, 168, 250],
  gold: [255, 214, 150] // a bot's home (Orbit 1.2): its dock arc, the lane to a second bound project, its name, the rail's "home of"
}
const rgba = (c, a) => 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')'
const mixc = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t))
const darkOf = (c) => mixc(c, [12, 20, 60], 0.78) // the shadow side of a planet

// A body grows with the things orbiting it on a gentle, capped curve: 1 thing = 22% of the way from RMIN to RMAX, 2 = 39%, 4 = 63%, 8 = 86%, never past RMAX.
const grow = (n, rmin, rmax) => rmin + (rmax - rmin) * (1 - Math.exp(-n / 4))

// ---------------------------------------------------------------- sprites (drawn once, then copied)

let caches = { glow: new Map(), surf: new Map(), shade: new Map(), map: new Map() }
function sprite(w, h, fn) {
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.ceil(w * S.dpr))
  c.height = Math.max(1, Math.ceil(h * S.dpr))
  const x = c.getContext('2d')
  x.scale(S.dpr, S.dpr)
  fn(x)
  c.cw = w
  c.ch = h
  return c
}
function makeCanvas(w, h) {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c
}
function glow(r, col, peak) {
  const key = r + '|' + col.join(',') + '|' + peak
  let s = caches.glow.get(key)
  if (s) return s
  s = sprite(2 * r, 2 * r, (x) => {
    const gr = x.createRadialGradient(r, r, 0, r, r, r)
    gr.addColorStop(0, rgba(col, peak))
    gr.addColorStop(0.3, rgba(col, peak * 0.4))
    gr.addColorStop(0.65, rgba(col, peak * 0.1))
    gr.addColorStop(1, rgba(col, 0))
    x.fillStyle = gr
    x.fillRect(0, 0, 2 * r, 2 * r)
  })
  s.r = r
  caches.glow.set(key, s)
  return s
}
function putGlow(s, x, y, scale, alpha) {
  const d = s.r * 2 * scale
  g.globalAlpha = alpha
  g.drawImage(s, x - d / 2, y - d / 2, d, d)
  g.globalAlpha = 1
}
// A planet is two layers (2026-12-11, variety + spin): a surface strip that turns, and a shade sprite that does not.
// The strip is one texture of the planet's marks (look.js) laid out by longitude and by height up the sphere. Each frame it is mapped
// onto the disc a pixel column at a time (longitude = asin of the column's offset from the center), so a mark slows and squashes
// toward the edge like a real turning ball. The shade (lit side, terminator, rim) is drawn over it, turned toward the sun.
const SURF_W = 1.5 // the strip is 1.5 turns wide (the first half repeated), so a column's source never has to wrap
function makeSurface(look, r) {
  const th = 2 * r // strip height = the ball's height; the strip is a turn (pi * th) wide, so a mark is round at the equator
  const tw = Math.PI * th
  const s = sprite(tw * SURF_W, th, (x) => {
    const tone = { second: look.second, light: look.light, dark: look.dark }
    x.fillStyle = rgba(look.base, 1)
    x.fillRect(0, 0, tw * SURF_W, th)
    for (let k = -1; k < 2; k++) {
      // each mark is drawn at its place, one turn on and one turn back, so the strip is seamless where a mark crosses either join
      const ox = k * tw
      for (const m of look.marks) {
        x.fillStyle = rgba(tone[m.tone], m.a)
        if (m.type === 'band') {
          if (k === 0) x.fillRect(0, th / 2 + (m.y - m.h / 2) * (th / 2), tw * SURF_W, m.h * (th / 2))
        } else if (m.type === 'cap') {
          if (k === 0) {
            const e = (th / 2) * m.edge
            x.beginPath()
            if (m.side > 0) x.rect(0, 0, tw * SURF_W, th / 2 - e)
            else x.rect(0, th / 2 + e, tw * SURF_W, th / 2 - e)
            x.fill()
          }
        } else {
          const cx = m.x * tw + ox
          const cy = th / 2 + m.y * (th / 2)
          const rx = m.rx * (th / 2)
          const ry = m.ry * (th / 2)
          x.beginPath()
          x.ellipse(cx, cy, rx, ry, 0, 0, TAU)
          x.fill()
          if (m.ring) {
            x.strokeStyle = rgba(look.light, Math.min(0.9, m.a + 0.2))
            x.lineWidth = Math.max(0.6, th / 60)
            x.beginPath()
            x.ellipse(cx - rx * 0.12, cy - ry * 0.12, rx, ry, 0, Math.PI * 0.95, Math.PI * 1.9)
            x.stroke()
          }
        }
      }
    }
  })
  s.tw = tw
  s.th = th
  return s
}
// The ball's light as an overlay: a highlight toward the sun, a dark limb, the terminator and a thin rim. It is drawn lit from +x and
// turned toward the sun when used (ported from the old makeBall, whose gradient was a flat colour).
function makeShade(r, base, rim) {
  const dark = darkOf(base)
  const pad = Math.ceil(r * 0.5)
  const s = sprite(2 * (r + pad), 2 * (r + pad), (x) => {
    const c = r + pad
    x.save()
    x.beginPath()
    x.arc(c, c, r, 0, TAU)
    x.clip()
    const gr = x.createRadialGradient(c + r * 0.5, c - r * 0.1, r * 0.05, c + r * 0.15, c, r * 1.3)
    gr.addColorStop(0, 'rgba(255,255,255,0.34)')
    gr.addColorStop(0.49, 'rgba(255,255,255,0)')
    gr.addColorStop(0.5, rgba(dark, 0))
    gr.addColorStop(1, rgba(dark, 1))
    x.fillStyle = gr
    x.fillRect(0, 0, 2 * c, 2 * c)
    const tg = x.createLinearGradient(c + r, 0, c - r, 0)
    tg.addColorStop(0, 'rgba(2,4,10,0)')
    tg.addColorStop(0.42, 'rgba(2,4,10,0)')
    tg.addColorStop(0.72, 'rgba(2,4,10,0.6)')
    tg.addColorStop(1, 'rgba(2,4,10,0.94)')
    x.fillStyle = tg
    x.fillRect(0, 0, 2 * c, 2 * c)
    x.restore()
    if (rim) {
      x.strokeStyle = rgba(mixc(base, [255, 255, 255], 0.4), 0.55)
      x.lineWidth = 1.2
      x.beginPath()
      x.arc(c, c, r - 0.6, -1.05, 1.05)
      x.stroke()
    }
  })
  s.c = r + pad
  s.r0 = r
  return s
}
// Radius in px is bucketed (strip: steps of 4, shade: even) so a zoom does not build a sprite for every frame.
function planetSprites(id, look, r) {
  const bs = Math.max(4, Math.round(r / 4) * 4)
  const bh = Math.max(3, Math.round(r / 2) * 2)
  const ks = id + '|' + bs
  const kh = id + '|' + bh
  let surf = caches.surf.get(ks)
  if (!surf) {
    if (caches.surf.size > 60) caches.surf.clear()
    surf = makeSurface(look, bs)
    caches.surf.set(ks, surf)
  }
  let shade = caches.shade.get(kh)
  if (!shade) {
    if (caches.shade.size > 160) caches.shade.clear()
    shade = makeShade(bh, look.base, true)
    caches.shade.set(kh, shade)
  }
  return { surf, shade }
}
// The strip mapped onto the disc at one turn, tilted, into the planet's own small canvas (b.map). The map is redrawn only when the
// turn has moved a third of a pixel at the equator (a planet turns 1 px in 1.6 to 6 s, so that is every 0.5 s or so), not every frame;
// the other frames copy it with one drawImage. spin is in radians.
function remap(b, surf, rb, idx, step) {
  const pad = 1
  const size = 2 * rb + 2 * pad
  let m = caches.map.get(b.pid) // keyed by project id, not on the body: layout() rebuilds the bodies on every snapshot
  const px = Math.ceil(size * S.dpr)
  if (!m || m.cv.width !== px) {
    m = { cv: document.createElement('canvas'), rb: 0, idx: NaN }
    m.cv.width = px
    m.cv.height = px
    m.x = m.cv.getContext('2d')
    caches.map.set(b.pid, m)
  }
  const x = m.x
  const cols = Math.max(4, Math.round(2 * rb)) // one column a CSS pixel
  const pw = surf.width / surf.cw // strip pixels per logical unit
  const turnPx = surf.tw * pw // one turn of the strip, in its pixels
  const spin = idx * step
  x.setTransform(S.dpr, 0, 0, S.dpr, 0, 0)
  x.clearRect(0, 0, size, size)
  x.save()
  x.translate(rb + pad, rb + pad)
  x.rotate(b.look.tilt)
  x.beginPath()
  x.arc(0, 0, rb, 0, TAU)
  x.clip()
  let l0 = -Math.PI / 2
  for (let i = 0; i < cols; i++) {
    const l1 = Math.asin(-1 + (2 * (i + 1)) / cols)
    // minus: the face turns left to right, like a planet turning prograde seen with north up
    const sx = (((((l0 - spin) / TAU) % 1) + 1) % 1) * turnPx
    const sw = ((l1 - l0) / TAU) * turnPx
    x.drawImage(surf, sx, 0, sw, surf.height, -rb + (2 * rb * i) / cols, -rb, (2 * rb) / cols + 0.6, 2 * rb) // +0.6: columns overlap, so no seams show
    l0 = l1
  }
  x.restore()
  m.rb = rb
  m.idx = idx
  return m
}
// One planet: the turning surface, then the shade turned toward the sun.
function drawPlanetBall(b, r, x, y, sunAng, spin, alpha) {
  const tb = performance.now()
  const { surf, shade } = planetSprites(b.pid, b.look, r)
  const rb = Math.max(4, Math.round(r / 2) * 2)
  const step = 0.35 / rb
  const idx = Math.floor(spin / step)
  let m = caches.map.get(b.pid)
  if (!m || m.rb !== rb || m.idx !== idx || m.cv.width !== Math.ceil((2 * rb + 2) * S.dpr)) m = remap(b, surf, rb, idx, step)
  const k = r / rb
  g.save()
  g.globalAlpha = alpha
  g.translate(x, y)
  g.drawImage(m.cv, -(rb + 1) * k, -(rb + 1) * k, (2 * rb + 2) * k, (2 * rb + 2) * k)
  g.rotate(sunAng)
  const ks = r / shade.r0
  g.drawImage(shade, -shade.c * ks, -shade.c * ks, shade.cw * ks, shade.ch * ks)
  g.restore()
  g.globalAlpha = 1
  S.perf.ballT += performance.now() - tb
}

// ---------------------------------------------------------------- backdrop: nebula and three star layers

let back = null
function starLayer(n, szMin, szMax, aMin, aMax, pad, seed, tint) {
  const r = rng(seed)
  return sprite(S.w + 2 * pad, S.h + 2 * pad, (x) => {
    for (let i = 0; i < n; i++) {
      const px = r() * (S.w + 2 * pad)
      const py = r() * (S.h + 2 * pad)
      const sz = szMin + r() * (szMax - szMin)
      const c = r() < 0.18 ? tint : [225, 235, 255]
      x.fillStyle = rgba(c, aMin + r() * (aMax - aMin))
      x.beginPath()
      x.arc(px, py, sz, 0, TAU)
      x.fill()
    }
  })
}
function buildBackdrop() {
  const W = S.w
  const H = S.h
  const area = (W * H) / (500 * 760)
  const bg = sprite(W + 160, H + 160, (x) => {
    const gr = x.createLinearGradient(0, 0, 0, H + 160)
    gr.addColorStop(0, '#060a17')
    gr.addColorStop(0.55, '#080d1e')
    gr.addColorStop(1, '#04060c')
    x.fillStyle = gr
    x.fillRect(0, 0, W + 160, H + 160)
    const r = rng(21)
    x.filter = 'blur(' + Math.round(26 * Math.max(0.6, W / 500)) + 'px)'
    x.globalCompositeOperation = 'screen'
    const pal = [[185, 154, 255], [127, 220, 255], [90, 110, 230], [255, 162, 87], [70, 160, 200]]
    for (let i = 0; i < 46; i++) {
      const c = pal[Math.floor(r() * (i % 9 === 0 ? 5 : 3))]
      const px = r() * (W + 160)
      const py = r() * (H + 160)
      x.fillStyle = rgba(c, 0.035 + r() * 0.045)
      x.beginPath()
      x.ellipse(px, py, (50 + r() * 120) * (W / 500), (14 + r() * 36) * (W / 500), -0.5 + r() * 0.5, 0, TAU)
      x.fill()
    }
    x.filter = 'none'
    x.globalCompositeOperation = 'source-over'
    for (let i = 0; i < 9000 * area; i++) {
      x.fillStyle = 'rgba(255,255,255,' + r() * 0.035 + ')'
      x.fillRect(r() * (W + 160), r() * (H + 160), 1, 1)
    }
    if (S.scenery) OrbitScenery.deepSky(x, W + 160, H + 160, rng) // a distant galaxy and nebula clouds (the extra scenery)
  })
  const far = starLayer(Math.round(260 * area), 0.3, 0.6, 0.2, 0.45, 14, 31, COL.cyan)
  const mid = starLayer(Math.round(80 * area), 0.6, 1.05, 0.4, 0.75, 30, 32, COL.lilac)
  // No near layer of large soft glow stars any more (concept 3, 2026-12-18): on a big monitor they read as moons.
  back = { bg, far, mid, twinkle: OrbitScenery.twinkleStars(W + 60, H + 60, rng) }
}

// ---------------------------------------------------------------- size and projection

function resize() {
  const r = cv.getBoundingClientRect()
  const a = app.getBoundingClientRect()
  const dpr = Math.min(2, window.devicePixelRatio || 1)
  const w = Math.max(80, Math.round(r.width))
  const h = Math.max(80, Math.round(r.height))
  S.ox = r.left - a.left
  S.oy = r.top - a.top
  if (w === S.w && h === S.h && dpr === S.dpr) return
  S.w = w
  S.h = h
  S.dpr = dpr
  cv.width = Math.round(w * dpr)
  cv.height = Math.round(h * dpr)
  g.setTransform(dpr, 0, 0, dpr, 0, 0)
  if (refit() && S.snap) showRail()
  caches = { glow: new Map(), surf: new Map(), shade: new Map(), map: new Map() }
  OrbitScenery.clearCache()
  buildBackdrop()
  kick()
}
// How the sky fits (rail.js fit): a tall sidebar keeps its old ellipse, taller than wide (the mockup's K = 1.28), and the rail behind a
// toggle; a landscape panel fills its system box at the view angle, with the rail docked on the right from RAIL_MIN px. Runs on a resize,
// a new view angle and the bot ring turning on or off. Returns true when the rail docked or undocked.
function refit() {
  if (!S.w) return false
  const f = OrbitRail.fit(S.w, S.h, OrbitTilt.project(0, 1, S.tilt).y, S.railOn)
  const moved = f.docked !== S.docked
  S.docked = f.docked
  S.railW = f.railW
  S.sw = S.w - f.railW
  S.cx = f.cx
  S.sx = f.sx
  S.sy = f.sy
  return moved
}
const sxOf = () => S.sx * S.cam.k
const syOf = () => S.sy * S.cam.k
const scrX = (x) => S.cx + (x - S.cam.x) * sxOf()
const scrY = (y) => S.h / 2 + OrbitTilt.project(0, y - S.cam.y, S.tilt).y * syOf()
const ryOf = (r) => OrbitTilt.project(0, r, S.tilt).y * syOf() // an orbit's half-height on screen
const depthOf = (b) => OrbitTilt.project(b.x, b.y, S.tilt).z // larger is nearer the viewer
const rpx = (size) => size * sxOf() // a size in px; circles stay circles

// ---------------------------------------------------------------- layout

function layout(snap) {
  S.bodies = []
  S.byId = new Map()
  S.rings = []

  const add = (b) => {
    S.bodies.push(b)
    S.byId.set(b.id, b)
    return b
  }
  const wtRings = [] // worktree rings (kind 'ring'): hoverable, never a dot
  // Turn one planSystem result into bodies: one dot per agent, on its ring or straight round the parent.
  const addSystem = (parent, plan, project) => {
    const ringOf = new Map()
    for (const r of plan.rings) {
      const ring = { id: r.id, kind: 'ring', parent, r: r.orbitR, name: r.name, branch: r.branch, project, agents: r.agents, x: 0, y: 0, size: 0 }
      ringOf.set(r.id, ring)
      wtRings.push(ring)
      S.byId.set(ring.id, ring)
    }
    for (const d of plan.dots) {
      const a = d.agent
      const id = 'a:' + a.key
      const b = { id, kind: 'moonlet', parent, size: 2.9, agent: a, name: a.task || a.title || a.agent, branch: d.branch, worktree: d.worktree, project, ring: d.ring ? ringOf.get(d.ring) : null, x: 0, y: 0 }
      b.phase0 = (d.slot / d.n) * TAU + ((hash(id) % 100) / 100) * 0.3
      b.orbitR = d.orbitR
      b.T = MOON_T0 + (hash(id) % MOON_TV)
      add(b)
    }
  }

  // The sun (when there is one). It grows with its own agents, on the same capped curve as the planets.
  // The center is a setting (snap.sun): the label comes from the worker, and with mode 'none' the sun is only an undrawn anchor at 0,0
  // (size 0, never hit-tested) so every planet still has something to orbit.
  const sunInfo = snap.sun || { mode: 'none', label: '', project: '' }
  const noSun = sunInfo.mode === 'none'
  // A worker a bot started is drawn once, as an astronaut by its planet (bots.js withoutAstronauts): its worktree is not also dots here.
  // The planet still grows with it, so the astronauts count toward its size.
  const own = OrbitBots.withoutAstronauts(snap.planets, snap.inner, snap.bots)
  const innerN = own.inner.reduce((n, m) => n + m.agents.length, 0) + (own.extra.get('sun') || 0)
  const sunSize = noSun ? 0 : grow(innerN, 11, 21)
  const sun = add({ id: 'sun', kind: 'sun', hidden: noSun, mode: sunInfo.mode, parent: null, size: sunSize, agent: snap.sunAgent, name: sunInfo.label, label: sunInfo.label, project: sunInfo.project, branch: null, x: 0, y: 0, orbitR: 0, T: 1, phase0: 0, count: innerN })

  // the sun project's agents orbit the sun directly (one worktree) or on one ring per worktree (D21)
  const sunPlan = OrbitSystem.planSystem(own.inner, sunSize + 8) // +8: clear of the sun's bloom, so the dots read
  addSystem(sun, sunPlan, sunInfo.project)

  // planets: every sidebar-visible project (D7, changed 2026-12-11), busy or idle. The worker sorts them by name, so a project keeps
  // its ring and its starting angle whether it is busy or idle: a ring by rank, an angle by rank on the golden angle, a lap by id.
  // An idle one is small and dim and has no dots; a busy one grows with its agents.
  const n = snap.planets.length
  const firstR = noSun ? 44 : Math.max(sunSize + 17, sunPlan.outerR + 9) + 34
  const step = n > 1 ? Math.min(18, (REACH - 8 - firstR) / (n - 1)) : 0
  own.planets.forEach((p, i) => {
    const agents = p.moons.reduce((s, m) => s + m.agents.length, 0) + (own.extra.get('p:' + p.id) || 0)
    const idle = !p.live
    const size = idle ? IDLE_SIZE : grow(agents, 9, 19)
    const look = OrbitLook.planetLook(p.id) // colours, pattern, tilt and spin from a hash of the project id (look.js)
    const planet = add({ id: 'p:' + p.id, kind: 'planet', parent: sun, size, name: p.name, idle, rank: i, look, color: look.base, pid: p.id, count: agents, orbitR: firstR + i * step, T: PLANET_T0 + (hash(p.id) % (PLANET_T1 - PLANET_T0 + 1)), phase0: (i * 2.399963) % TAU, x: 0, y: 0 })
    // a live planet with no agent plans no dot and no ring: it is drawn live-but-quiet (rule 4)
    addSystem(planet, OrbitSystem.planSystem(p.moons, size), p.name)
  })

  // Orca bots (the `bots` setting): stations and satellites on one ring outside the bezel, apart from the planets. snap.bots is
  // missing while the worker and the panel are on different versions, and empty when the setting is off: then nothing is added.
  // Orbit 1.2 (concept 2, "Docked at home"): a bot's home is its first bound project the sky draws (the worker names each one's body,
  // null when hidden or unchecked); it docks there and keeps no rim seat. Its other drawn bound projects get a dotted gold lane.
  const drawnHome = (id) => !!id && (id === 'sun' ? !noSun : !!S.byId.get(id) && S.byId.get(id).kind === 'planet')
  const boundTo = (x) => [...new Set((Array.isArray(x.projects) ? x.projects : []).map((q) => q && q.planet).filter(drawnHome))]
  const homeOf = (x) => boundTo(x)[0] || null
  const botPlan = OrbitBots.planBots(snap.bots, REACH, hash, homeOf)
  const botById = new Map((snap.bots || []).map((x) => [x.id, x]))
  // Each bot's place comes from its state (bots.js placeOf): the outer ring (orbitR, T, phase0 below), the clearing, round it, or parked
  // by a planet; place() puts it there each frame. Its workers are not drawn in the sky (concept 3): one cable runs from it to the planet
  // it parks by, with how many it has out, and the rail names each worker (rail.js).
  S.clearR = noSun ? 0 : Math.max(sunSize, sunPlan.outerR) + 8 // the least distance from the middle a bot in the clearing keeps
  S.aroundR = Math.max(OrbitBots.AROUND_R, S.clearR + 22)
  for (const it of botPlan.items) {
    const bot = botById.get(it.id)
    const bound = boundTo(bot)
    add({ id: 'bot:' + it.id, kind: 'bot', parent: sun, size: it.hit, hit0: it.hit, botSize: it.size, scale: 1, bot, name: bot.name, home: bound[0] || null, lanes: bound.slice(1), orbitR: it.orbitR, T: it.T, phase0: (it.slot / it.n) * TAU + 0.6, x: 0, y: 0 })
  }
  const drawn = (id) => {
    const at = id === 'sun' ? (noSun ? null : sun) : S.byId.get(id)
    return !!at && (at.kind === 'planet' || at.kind === 'sun')
  }
  // stuck workers (the slack cable): working with no progress for the gear's "Stuck after" (rail.js quietOf), judged when a snapshot lands
  // and again each STUCK_TICK_MS (a worker can go quiet with no new snapshot)
  const now = Date.now()
  const after = stuckAfterMs(snap)
  S.cables = OrbitRail.cables(snap.bots, drawn, now, after)
  S.rail = OrbitRail.cards(snap.bots, (id) => (drawn(id) ? (id === 'sun' ? sun.name || 'the sun' : S.byId.get(id).name) : null), now, after)
  S.stuck = OrbitRail.stuckBots(snap.bots, now, after)

  // faint rings: the planets' own orbits round the sun (the bezel is drawn on its own), and the worktree rings added by addSystem
  const seen = new Set()
  for (const b of S.bodies) {
    if (b.kind !== 'planet') continue
    const key = b.parent.id + '|' + b.orbitR
    if (seen.has(key)) continue
    seen.add(key)
    S.rings.push({ id: 'o:' + b.id, kind: 'orbit', parent: b.parent, r: b.orbitR, idle: !!b.idle })
  }
  S.rings.push(...wtRings)
  if (botPlan.ring) S.rings.push({ id: 'o:bots', kind: 'orbit', parent: sun, r: botPlan.ring.r, idle: false })

  // constellation links: the agents of one project (the sun's system counts as one), in order
  S.links = []
  const sysOf = (root) => S.bodies.filter((b) => b.kind === 'moonlet' && rootOf(b) === root)
  for (const root of [sun, ...S.bodies.filter((b) => b.kind === 'planet')]) {
    const list = sysOf(root)
    for (let i = 0; i < list.length - 1; i++) S.links.push([list[i], list[i + 1], root])
  }
  announce(snap)
}
function rootOf(b) {
  // the planet a moonlet belongs to, or the sun for the sun project's own agents
  for (let p = b; p; p = p.parent) if (p.kind === 'planet') return p
  return S.byId.get('sun')
}

// ---------------------------------------------------------------- frame

function pos(b) {
  if (!b.parent) return
  const ang = b.phase0 + (S.reduced ? 0 : (TAU * S.t) / b.T)
  b.x = b.parent.x + Math.cos(ang) * b.orbitR
  b.y = b.parent.y + Math.sin(ang) * b.orbitR
}

// Every body's place for this clock. The planets take their orbit slots, then the force field (field.js) pushes apart any whose
// keep-out circles overlap, then the agents are placed round their planet's final spot. The sun stays the fixed center (D17).
// Bots (bots.js placeOf): the ones in the clearing and round it join the field, so they keep apart from each other and from the planets;
// then a parked bot takes its spot beside its planet's final place, a resting one its ring slot, and astronauts float by their planets.
// dt: seconds since the last frame, for a bot's glide between places (0 on a snapshot; reduced motion jumps).
function place(dt) {
  const planets = []
  for (const b of S.bodies) if (b.kind === 'planet') {
    pos(b)
    planets.push(b)
  }
  const bots = S.bodies.filter((b) => b.kind === 'bot')
  const inner = []
  const byPlace = (k) => bots.filter((b) => OrbitBots.placeOf(b.bot, b.home) === k)
  const centre = byPlace('clearing')
  const u = sxOf()
  const keepB = (b) => OrbitBots.keepOf(b.bot.kind, b.botSize, u)
  const keep = centre.reduce((m, b) => Math.max(m, keepB(b)), 0)
  const cs = OrbitBots.centreSpots(centre.length, S.clearR ? S.clearR + keep : 0, keep)
  centre.forEach((b, i) => (setBot(b, 'clearing:' + i + '/' + centre.length, cs[i], 1, dt), inner.push(b)))
  const around = byPlace('around')
  // round the clearing: outside the clearing's bots (their spots plus their keep), and never inside AROUND_R
  const clearOut = cs.reduce((m, c) => Math.max(m, Math.hypot(c.x, c.y)), 0) + keep
  const aroundR = Math.max(S.aroundR, centre.length ? clearOut + around.reduce((m, b) => Math.max(m, keepB(b)), 0) * 1.3 : 0)
  const as = OrbitBots.aroundSpots(around.length, aroundR)
  around.forEach((b, i) => (setBot(b, 'around:' + i + '/' + around.length, as[i], 1, dt), inner.push(b)))
  const ky = OrbitTilt.project(0, S.sy / S.sx, S.tilt).y // the sky is drawn taller than wide (and the view angle flattens it); the field measures on screen so its circles are circles
  const field = [...planets.map((b) => ({ x: b.x, y: b.y, r: b.size })), ...inner.map((b) => ({ x: b.x, y: b.y, r: keepB(b) }))]
  const push = OrbitField.separate(field, { ky, center: { x: 0, y: 0 } })
  ;[...planets, ...inner].forEach((b, i) => {
    b.x += push[i].dx
    b.y += push[i].dy
  })
  const sun = S.byId.get('sun')
  // Parked bots, in order: each keeps its whole drawing on the panel and off the parked bots before it (both measured on screen,
  // unzoomed, with the tilt), and its wings off the other planets when it can. scr(x, y): a world spot on the unzoomed screen.
  const scr = (x, y) => [S.cx + x * S.sx, S.h / 2 + OrbitTilt.project(0, y, S.tilt).y * S.sy]
  const parked = [] // [screen x, screen y, drawn reach in px] of the bots parked so far this frame
  for (const b of bots) {
    const where = OrbitBots.placeOf(b.bot, b.home)
    if (where === 'clearing' || where === 'around') continue
    const p = where === 'parked' ? S.byId.get(OrbitBots.parkPlanet(b.bot)) : where === 'docked' ? S.byId.get(b.home) : null
    if (p) {
      // a docked bot at rest is drawn smaller; docked and busy (its halo and pill on the dock), or parked, at PARK_SCALE
      const scale = where === 'docked' && !OrbitBots.isBusy(b.bot.state) && OrbitBots.liveAstronauts(b.bot).length === 0 ? OrbitBots.DOCK_SCALE : OrbitBots.PARK_SCALE
      const reach = b.hit0 * scale
      // its whole drawing (wings, and the halo while busy), measured unzoomed so a zoom does not move it round
      const ext = OrbitBots.drawnReachOf(b.bot.kind, b.botSize * scale, S.sx, OrbitBots.isBusy(b.bot.state)) * S.sx
      // parked: its cable and count badge run in the open between it and the planet. Docked: no cable runs to its home (a cable means work
      // away), so it sits close, its drawing just clear of the planet.
      const room = OrbitBots.PARK_GAP + (where === 'docked' ? Math.max(0, ext / S.sx - reach) : cableRoom(b, p, u))
      const wings = OrbitBots.spanOf(b.bot.kind, b.botSize * scale) * S.sx
      const others = planets.filter((q) => q !== p).map((q) => [...scr(q.x, q.y), q.size * S.sx])
      // first the panel's edge, then another parked bot, must be clear (PARK_HARD ranks a spot that fails one behind every spot that
      // does not); a planet under its wings is the least fault
      const over = (x, y) => {
        const [sx, sy] = scr(x, y)
        const edge = Math.max(ext - sx, sx + ext - S.sw, ext - sy, sy + ext - S.h)
        const clash = parked.reduce((m, q) => Math.max(m, ext + q[2] - Math.hypot(sx - q[0], sy - q[1])), -Infinity)
        const onPlanet = others.reduce((m, q) => Math.max(m, wings + q[2] - Math.hypot(sx - q[0], sy - q[1])), -Infinity)
        if (edge > 0) return 2 * PARK_HARD + edge
        if (clash > 0) return PARK_HARD + clash
        return onPlanet
      }
      const at = OrbitBots.parkSpot({ x: p.x, y: p.y, r: p.size }, reach, over, room)
      parked.push([...scr(at.x, at.y), ext])
      setBot(b, (where === 'docked' ? 'dock:' : 'park:') + p.id, at, scale, dt)
    } else {
      const ang = b.phase0 + (S.reduced ? 0 : (TAU * S.t) / b.T)
      setBot(b, 'rim', { x: sun.x + Math.cos(ang) * b.orbitR, y: sun.y + Math.sin(ang) * b.orbitR }, OrbitBots.RIM_SCALE, dt)
    }
  }
  for (const b of S.bodies) if (b.kind !== 'planet' && b.kind !== 'bot') pos(b)
  // a busy planet's own agents sit on the side away from its bot's cable, so a person's sessions and a bot's crew never mix
  const away = new Map()
  for (const c of S.cables) {
    const p = S.byId.get(c.planet)
    const o = S.byId.get('bot:' + c.bot)
    if (p && o && !away.has(p)) away.set(p, o)
  }
  if (away.size) awayFromCables(away)
}
// away: planet (or sun) body -> the bot whose cable runs to it. Its agents fan over at most AWAY_SPAN on the far side, each on its own
// orbit radius (its worktree ring, if any), with a slow sway under full motion; they no longer go round the planet.
const AWAY_SPAN = Math.PI * 0.8
function awayFromCables(away) {
  const groups = new Map()
  for (const b of S.bodies) if (b.kind === 'moonlet' && away.has(b.parent)) {
    if (!groups.has(b.parent)) groups.set(b.parent, [])
    groups.get(b.parent).push(b)
  }
  for (const [p, list] of groups) {
    const o = away.get(p)
    const base = Math.atan2(p.y - o.y, p.x - o.x)
    const n = list.length
    const span = Math.min(AWAY_SPAN, 0.6 * (n - 1))
    const sway = S.reduced ? 0 : 0.12 * Math.sin((TAU * S.t) / 40 + (hash(p.id) % 100) / 16)
    list.forEach((b, i) => {
      const a = base + sway + (n === 1 ? 0 : -span / 2 + (i * span) / (n - 1))
      b.x = p.x + Math.cos(a) * b.orbitR
      b.y = p.y + Math.sin(a) * b.orbitR
    })
  }
}
// The world room a parked bot leaves past its hit radius so that, on screen, its cable's badge (on its busy ring, where the cable leaves
// it, as in the Designer's mock) clears the planet by CABLE_PAD px of bare cable (enough to read as a cable), in any direction at the view angle (the screen scale is
// least straight up or down). Never less than the room it left before (an astronaut's height), so the sidebar keeps its spacing.
const CABLE_PAD = 6 // px; CABLE_PAD_BIG with the rail docked, where there is room for a cable that reads from across the room
const CABLE_PAD_BIG = 22
function ringPx(b, u) {
  return (OrbitBots.keepOf(b.bot.kind, b.botSize * (b.scale || 1), u) / 1.2) * u // its busy ring's radius on screen (keepOf less its margin)
}
function cableRoom(b, p, u) {
  const m = Math.min(S.sx, S.sy * OrbitTilt.project(0, 1, S.tilt).y) * (S.cam.k || 1)
  const scale = OrbitBots.PARK_SCALE
  const ring = (OrbitBots.keepOf(b.bot.kind, b.botSize * scale, u) / 1.2) * u
  const need = (p.size * u + ring + BADGE_R + (S.docked ? CABLE_PAD_BIG : CABLE_PAD)) / m
  return Math.max(OrbitBots.ASTRO_OUT + (ASTRO_PX * 1.2) / u, need - p.size - b.hit0 * scale)
}
const PARK_HARD = 1e4 // parkSpot's over: past the edge ranks after on another parked bot, which ranks after only on a planet
// A bot's place this frame: it glides toward target (bots.js glide), and its drawn size eases to scale (1; PARK_SCALE parked; RIM_SCALE
// resting on the rim).
function setBot(b, key, target, scale, dt) {
  const g = OrbitBots.glide(S.glide.get(b.id) || null, key, target, dt, S.reduced)
  S.glide.set(b.id, g)
  b.x = g.x
  b.y = g.y
  const prev = S.glideScale.get(b.id)
  b.scale = prev == null || S.reduced ? scale : prev + (scale - prev) * (1 - Math.exp(-(dt || 0) * 2.5))
  S.glideScale.set(b.id, b.scale)
  b.size = b.hit0 * b.scale
  b.where = key.split(':')[0]
}

function opacityOf(b, now) {
  if (b.kind === 'moonlet') {
    const a = b.agent
    return a.state === 'done' ? clamp(1 - (now - a.since) / DONE_FADE_MS, 0.12, 1) : 1
  }
  if (b.kind === 'ring') {
    // a worktree ring fades with its agents
    let m = 0
    for (const c of S.bodies) if (c.ring === b) m = Math.max(m, opacityOf(c, now))
    return m || 1
  }
  return 1
}

function inSystem(b, root) {
  for (let p = b; p; p = p.parent) if (p === root) return true
  return b.id === 'sun'
}

// A frame is asked of requestAnimationFrame, which a hidden page never runs: Orca's headless `plugin shot` captures the panel in a hidden
// window, so the DOM header filled in but the canvas stayed empty sky (with apply's first resize(), which the ResizeObserver never gave). If no frame has run WAKE_MS after a kick, a timer draws one
// (timers still run, throttled, in a hidden page). A visible panel's frame always comes first, so the timer then does nothing.
const WAKE_MS = 200
function kick() {
  const asked = performance.now()
  if (!S.raf) {
    S.last = 0
    S.raf = requestAnimationFrame(frame)
  }
  setTimeout(() => {
    if (S.ranAt >= asked) return
    if (S.raf) cancelAnimationFrame(S.raf)
    S.raf = 0
    S.lastDraw = 0 // past the frame cap: this frame must draw
    frame(performance.now())
  }, WAKE_MS)
}

function frame(ts) {
  S.raf = 0
  if (!S.snap || !S.w) return // nothing laid out yet
  const target = camTarget()
  const moving = Math.abs(target.k - S.cam.k) > 0.001 || Math.abs(target.x - S.cam.x) > 0.01 || Math.abs(target.y - S.cam.y) > 0.01
  // Full motion draws at the mockup's 30 fps budget; a still frame draws only while something changed.
  if (!S.reduced && S.lastDraw && ts - S.lastDraw < 1000 / FPS - 3) {
    S.raf = requestAnimationFrame(frame)
    return
  }
  const dt = S.last ? Math.min(0.1, (ts - S.last) / 1000) : 0
  S.last = ts
  S.lastDraw = ts
  S.ranAt = performance.now() // a frame that draws (one held back by the frame cap does not count for kick's wake timer)
  S.dt = dt
  const t0 = performance.now()
  S.perf.ballT = 0
  const frozen = S.hoverId || S.pinnedId
  if (!S.reduced && !frozen && S.clock == null) S.t += dt
  place(dt)

  const c = S.cam
  const a = S.reduced ? 1 : 1 - Math.exp(-dt * 5)
  c.x += (target.x - c.x) * a
  c.y += (target.y - c.y) * a
  c.k += (target.k - c.k) * a

  render(performance.now() / 1000)
  placeBadge()
  const P = S.perf
  P.ball[P.n % 150] = P.ballT
  P.ring[P.n++ % 150] = performance.now() - t0

  if (S.reduced) {
    if (moving) S.raf = requestAnimationFrame(frame)
  } else {
    S.raf = requestAnimationFrame(frame)
  }
  if (S.hoverId || S.pinnedId) placeCard()
}

function camTarget() {
  const z = S.zoomId && S.byId.get(S.zoomId)
  return z ? { x: z.x, y: z.y, k: z.kind === 'planet' && z.count > 0 ? 3.2 : 2.4 } : { x: 0, y: 0, k: 1 }
}

function drift(t, amp, per, ph) {
  return S.reduced ? 0 : amp * Math.sin((TAU * t) / per + ph)
}

function render(t) {
  const W = S.w
  const SW = S.sw // the system's box: labels and names stay left of a docked rail
  const H = S.h
  const z = S.zoomId && S.byId.get(S.zoomId)
  const now = Date.now()
  const still = S.reduced
  const u = (sxOf() / 1.49) // px scale relative to the mockup's 500 px canvas
  g.clearRect(0, 0, W, H)
  g.globalAlpha = 1
  g.globalCompositeOperation = 'source-over'
  if (back) {
    g.drawImage(back.bg, -80 + drift(t, 10, 160, 0), -80 + drift(t, 8, 190, 2), back.bg.cw, back.bg.ch)
    g.drawImage(back.far, -14 + drift(t, 6, 150, 0), -14 + drift(t, 4, 170, 1), back.far.cw, back.far.ch)
    g.drawImage(back.mid, -30 + drift(t, 14, 150, 1), -30 + drift(t, 9, 170, 0), back.mid.cw, back.mid.ch)
    if (S.scenery) {
      OrbitScenery.twinkle({ g, make: makeCanvas, dpr: S.dpr, stars: back.twinkle, dx: -30 + drift(t, 14, 150, 1), dy: -30 + drift(t, 9, 170, 0), t, still: S.reduced })
      const m = S.reduced ? null : OrbitScenery.meteorAt(S.clock != null ? S.clock : t, W, H, hash) // a held clock (screenshots) holds it too
      if (m) OrbitScenery.meteor(g, m)
    }
  }
  const pulse = still ? 0.6 : 0.5 + 0.5 * Math.sin((TAU * t) / 5)
  const breathe = still ? 0 : Math.sin((TAU * t) / 10)
  const dimmed = (b) => (z && !inSystem(b, z) ? 0.25 : 1)

  const sun = S.byId.get('sun')
  const sx0 = scrX(sun.x)
  const sy0 = scrY(sun.y)

  // faint orbits, then the bezel: a bare decorative ring with small degree ticks (nothing sits on it)
  g.lineWidth = 1
  for (const r of S.rings) {
    if (r.kind === 'ring') {
      // a worktree ring (D21): faint, fades with its agents, brightens while it or one of its agents is hovered or pinned
      const hot = S.hoverId === r.id || S.pinnedId === r.id || [S.hoverId, S.pinnedId].some((id) => id && S.byId.get(id) && S.byId.get(id).ring === r)
      g.strokeStyle = rgba(COL.line, (hot ? 0.5 : 0.14) * opacityOf(r, now) * dimmed(r.parent))
      g.lineWidth = hot ? 1.2 : 1
    } else {
      g.strokeStyle = rgba(COL.line, r.parent === sun ? (r.idle ? 0.04 : 0.085) : 0.06)
      g.lineWidth = 1
    }
    ell(scrX(r.parent.x), scrY(r.parent.y), r.r * sxOf(), ryOf(r.r))
    g.stroke()
  }
  if (S.scenery) {
    // an asteroid belt between two planet orbits, and a soft trail behind each busy planet, both on the plane
    const bt = OrbitScenery.beltOf(S.bodies.filter((b) => b.kind === 'planet').map((b) => b.orbitR))
    if (bt) OrbitScenery.belt({ g, make: makeCanvas, dpr: S.dpr, cx: sx0, cy: sy0, R: bt.r * sxOf(), W: bt.w * sxOf(), flat: ryOf(1) / sxOf(), t: S.t, still: S.reduced, alpha: z ? 0.35 : 1 })
    for (const b of S.bodies) {
      if (b.kind !== 'planet' || b.idle) continue
      const ang = b.phase0 + (S.reduced ? 0 : (TAU * S.t) / b.T)
      OrbitScenery.trail({ g, cx: sx0, cy: sy0, rx: b.orbitR * sxOf(), ry: ryOf(b.orbitR), ang, col: b.color, alpha: dimmed(b) })
    }
  }
  g.lineWidth = 1
  {
    const rx = REACH * sxOf()
    const ry = ryOf(REACH)
    g.strokeStyle = 'rgba(152,164,189,.3)'
    g.lineWidth = 0.8
    ell(sx0, sy0, rx, ry)
    g.stroke()
    for (let d = 0; d < 360; d += 5) {
      const an = (d * Math.PI) / 180
      const big = d % 30 === 0
      const k = 1 - (big ? 6 : 3) / Math.max(rx, 1)
      g.strokeStyle = 'rgba(152,164,189,' + (big ? 0.4 : 0.2) + ')'
      g.lineWidth = 0.6
      g.beginPath()
      g.moveTo(sx0 + Math.cos(an) * rx * k, sy0 + Math.sin(an) * ry * (1 - (big ? 6 : 3) / Math.max(ry, 1)))
      g.lineTo(sx0 + Math.cos(an) * rx, sy0 + Math.sin(an) * ry)
      g.stroke()
    }
  }

  // Draw order. Top-down: the sun, the links, then planets, agents and bots, each planet's name with it. At a view angle the plane
  // has a near and a far side: the links, then every body (the sun too) from far to near, then every name over all of them.
  const tilted = S.tilt > 0
  const bodies = S.bodies.filter((b) => b.kind !== 'sun')
  const drawBody = (b) => {
    if (b.kind === 'planet') {
      drawPlanet(b)
      if (!tilted) drawName(b)
    } else if (b.kind === 'moonlet') drawMoonlet(b)
    else if (b.kind === 'bot') drawBotBody(b)
    else if (b.kind === 'sun') drawSun()
  }

  // Where each busy bot's label goes, decided before the planet names so a name moves out of a label's way (bot labels carry state).
  // Under the bot; when that lands on another bot's label (two side by side in the clearing) or on its astronauts, above it, then
  // further down, then further up.
  const botLabs = new Map()
  S.botLabs = botLabs // where they went this frame (tests read it)
  // each cable's count badge: bot labels and planet names keep off it
  const cableAt = cableSpots()
  const dockAt = dockSpots()
  const badgeBoxes = cableAt.map((c) => [c.bx - BADGE_R - 2, c.by - BADGE_R - 2, 2 * BADGE_R + 4, 2 * BADGE_R + 4])
  {
    const placed = []
    const badges = badgeBoxes
    const over = (r, q) => r[0] < q[0] + q[2] + 4 && r[0] + r[2] + 4 > q[0] && r[1] < q[1] + q[3] + 2 && r[1] + r[3] + 2 > q[1]
    // planets, and every bot off the ring but this one, as the boxes of their drawn discs: a label keeps off them as off another label
    const bodyBoxes = (self) => S.bodies.filter((o) => o !== self && (o.kind === 'planet' || (o.kind === 'bot' && o.where && o.where !== 'rim'))).map((o) => {
      const r = o.kind === 'planet' ? rpx(o.size) + 2 : rpx(OrbitBots.spanOf(o.bot.kind, o.botSize * (o.scale || 1)))
      return [scrX(o.x) - r, scrY(o.y) - r, 2 * r, 2 * r]
    })
    for (const b of S.bodies) {
      if (b.kind !== 'bot') continue
      const nSub = OrbitBots.moonSubs(b.bot).filter((x) => x.state === 'working').length // a worker drawn as an astronaut is not counted twice
      const nAstro = OrbitBots.liveAstronauts(b.bot).length
      const busy = b.bot.state === 'working' || b.bot.state === 'needs-you'
      const dock = b.where === 'dock' // a docked bot's label is gold: its pill's rim while busy, its plain name at rest
      const plain = !busy && !nSub && !nAstro
      if (plain && !dock) continue
      // an idle bot whose workers or subagents still run is labelled in the working colour: its turn is over, its work is not
      const st = busy ? b.bot.state : 'working'
      const need = st === 'needs-you'
      const subTxt = nSub + (nSub === 1 ? ' subagent' : ' subagents')
      const head = b.name.length > 18 ? b.name.slice(0, 17) + '…' : b.name
      const txt = plain ? head : busy ? head + ' · ' + (need ? 'needs you' : 'working') + (b.bot.since ? ' ' + fmtClock(b.bot.since) : '') + (nSub ? ' · ' + subTxt : '') : nSub ? head + ' · ' + subTxt + ' working' : head + ' · ' + nAstro + (nAstro === 1 ? ' worker' : ' workers') + ' out'
      g.font = (plain ? '500 ' : '600 ') + FONT_BOT + 'px ' + SANS // set only when a label is placed: a sky with no busy bot draws exactly as before
      const tw = g.measureText(txt).width
      const pw = tw + (plain ? 4 : 16)
      const ph = FONT_BOT + 9
      const cx = scrX(b.x)
      const below = scrY(b.y) + rpx(b.size) * 1.9 + FONT_BOT + 4
      const above = scrY(b.y) - rpx(b.size) * 1.9 - 8
      const xAt = (dx) => clamp(cx + dx, pw / 2 + LABEL_EDGE, SW - pw / 2 - LABEL_EDGE) // the whole pill on the panel
      const rectAt = ([xx, yy]) => [xx - pw / 2, yy - FONT_BOT - 2, pw, ph]
      const boxes = [...placed, ...badges, ...bodyBoxes(b)]
      const off = (at) => at[1] - FONT_BOT - 2 + ph > H - LABEL_EDGE || at[1] - FONT_BOT - 2 < LABEL_EDGE
      // how much of the label lands on things (area): 0 is clear
      const cover = (at) => {
        const r = rectAt(at)
        let a = 0
        for (const q of boxes) a += Math.max(0, Math.min(r[0] + r[2] + 4, q[0] + q[2]) - Math.max(r[0] - 4, q[0])) * Math.max(0, Math.min(r[1] + r[3] + 2, q[1] + q[3]) - Math.max(r[1] - 2, q[1]))
        return a
      }
      // under the bot, above it, slid left or right, then further down or up; the first spot that lands on nothing wins, and in a crowded
      // sky the one that covers least
      const ys = [below, above, below + ph + 4, above - ph - 4, below + 2 * (ph + 4), above - 2 * (ph + 4), below + 3 * (ph + 4), above - 3 * (ph + 4)]
      const tries = ys.flatMap((yy) => [0, -pw * 0.4, pw * 0.4, -pw * 0.8, pw * 0.8].map((dx) => [xAt(dx), yy])).filter((t) => !off(t))
      let at = null
      let least = Infinity
      for (const t of tries) {
        const c = cover(t)
        if (c < least) (least = c), (at = t)
        if (c === 0) break
      }
      at = at ?? [xAt(0), clamp(below, FONT_BOT + 2 + LABEL_EDGE, H - LABEL_EDGE - ph + FONT_BOT + 2)] // a panel too short for any try
      const x = at[0]
      const y = at[1]
      placed.push(rectAt(at))
      botLabs.set(b.id, { txt, x, y, pw, ph, need, col: dock && !need ? COL.gold : OrbitBots.BEAM[st], al: dimmed(b), dock, plain })
    }
  }
  // Planet names: a busy planet's name always shows; an idle one's shows when it does not land on a name already placed (the sun's,
  // then the busy ones, then the rest in sorted order), and fades in and out rather than blinking. Hover always shows it.
  g.font = '500 ' + FONT_PLANET + 'px ' + SANS
  const taken = [...[...botLabs.values()].map((L) => [L.x - L.pw / 2, L.y - FONT_BOT - 2, L.pw, L.ph])] // a name keeps off a bot's label
  if (!sun.hidden) {
    g.font = '500 ' + FONT_SUN + 'px ' + SANS
    const sunLabelW = g.measureText(sun.label).width
    const sunLabelY = sy0 + rpx(sun.size) + FONT_SUN + 6
    taken.push([clamp(sx0, sunLabelW / 2 + 6, SW - sunLabelW / 2 - 6) - sunLabelW / 2, sunLabelY - FONT_SUN, sunLabelW, FONT_SUN + 4])
  }
  g.font = '500 ' + FONT_PLANET + 'px ' + SANS
  const hits = (r) => taken.some((q) => r[0] < q[0] + q[2] + 4 && r[0] + r[2] + 4 > q[0] && r[1] < q[1] + q[3] && r[1] + r[3] > q[1])
  // a bot off the ring is in the way of a name too, out to its wing tips (spanOf), not just its hub
  const discs = S.bodies.filter((b) => b.kind === 'planet' || (b.kind === 'bot' && b.where && b.where !== 'rim')).map((b) => ({ b, x: scrX(b.x), y: scrY(b.y), r: b.kind === 'bot' ? rpx(OrbitBots.spanOf(b.bot.kind, b.botSize * (b.scale || 1))) : rpx(b.size) + 2 }))
  // does a name's box land on another planet's disc? (a planet's own name never sits on its own disc)
  const onPlanet = (q, self) => discs.some((d) => d.b !== self && q[0] < d.x + d.r && q[0] + q[2] > d.x - d.r && q[1] < d.y + d.r && q[1] + q[3] > d.y - d.r)
  const planetsByPrio = S.bodies.filter((b) => b.kind === 'planet').sort((p, q) => (q.idle ? 0 : 1) - (p.idle ? 0 : 1) || p.rank - q.rank)
  for (const b of planetsByPrio) {
    const x = scrX(b.x)
    const y = scrY(b.y)
    const r = rpx(b.size)
    b.label = b.name.length > 22 ? b.name.slice(0, 21) + '…' : b.name
    const tw = g.measureText(b.label).width
    // The name goes under its planet. When that spot is taken by another name or sits on another planet, it tries above the
    // planet, then to its right, then to its left, then a row further down or up, and keeps the first free one.
    const slots = [
      [clamp(x, tw / 2 + 6, SW - tw / 2 - 6), y + r + FONT_PLANET + 6],
      [clamp(x, tw / 2 + 6, SW - tw / 2 - 6), y - r - 6],
      [clamp(x + r + 6 + tw / 2, tw / 2 + 6, SW - tw / 2 - 6), y + FONT_PLANET / 3],
      [clamp(x - r - 6 - tw / 2, tw / 2 + 6, SW - tw / 2 - 6), y + FONT_PLANET / 3],
      // a row further down, then up: a busy planet's own astronauts can fill the four spots round it
      [clamp(x, tw / 2 + 6, SW - tw / 2 - 6), y + r + 2 * FONT_PLANET + 10],
      [clamp(x, tw / 2 + 6, SW - tw / 2 - 6), y - r - FONT_PLANET - 10]
    ]
    const rectOf = ([lx, ly]) => [lx - tw / 2, ly - FONT_PLANET, tw, FONT_PLANET + 4]
    // a name never runs off the panel's top or bottom edge; zoomed into one planet the camera crops the sky on purpose, and names go with it
    const inside = (r) => !!S.zoomId || (r[1] >= 0 && r[1] + r[3] <= H)
    const free = (sl) => inside(rectOf(sl)) && !hits(rectOf(sl)) && !onPlanet(rectOf(sl), b)
    const slot = slots.find(free) || slots.find((sl) => inside(rectOf(sl))) || slots[0]
    b.lx = slot[0]
    b.ly = slot[1]
    const rect = rectOf(slot)
    const show = !b.idle || b.id === S.hoverId || free(slot)
    if (show) taken.push(rect)
    const dk = still ? 1 : 1 - Math.exp(-S.dt * 2.5)
    b.labA = b.labA == null ? (show ? 1 : 0) : b.labA + ((show ? 1 : 0) - b.labA) * dk
  }
  // planets: atmosphere, then the lit ball turned toward the sun (the name is drawName)
  const drawPlanet = (b) => {
    const x = scrX(b.x)
    const y = scrY(b.y)
    const r = rpx(b.size)
    const al = dimmed(b) * (b.idle ? IDLE_DIM : 1)
    g.globalCompositeOperation = 'lighter'
    putGlow(glow(Math.round(r * 1.9), b.color, b.idle ? 0.2 : 0.3), x, y, 1, al)
    g.globalCompositeOperation = 'source-over'
    // each planet turns on its own axis, one turn in 100 s or slower (look.period); reduced motion draws it still, textured
    const spin = b.look.spin0 + (S.reduced ? 0 : (TAU * S.t) / b.look.period)
    const light = Math.atan2(sy0 - y, sx0 - x)
    const ring = S.scenery && b.look.ring ? { g, make: makeCanvas, dpr: S.dpr, id: b.pid, ring: b.look.ring, r, x, y, tilt: b.look.tilt, tones: { light: b.look.light, second: b.look.second }, alpha: al } : null
    if (ring) OrbitScenery.ring({ ...ring, front: false })
    if (S.scenery) OrbitScenery.air({ g, make: makeCanvas, dpr: S.dpr, x, y, r, col: b.look.light, light, alpha: al * (b.idle ? 0.6 : 0.85) })
    drawPlanetBall(b, r, x, y, light, spin, al)
    if (ring) OrbitScenery.ring({ ...ring, front: true })
  }
  const drawName = (b) => {
    const la = dimmed(b) * b.labA * (b.idle ? 0.75 : 1)
    if (la < 0.02) return
    g.font = '500 ' + FONT_PLANET + 'px ' + SANS
    g.textAlign = 'center'
    g.textBaseline = 'alphabetic'
    g.fillStyle = 'rgba(4,7,16,' + 0.55 * la + ')'
    g.fillText(b.label, b.lx + 0.8, b.ly + 0.8) // a soft shadow keeps it readable over stars
    g.fillStyle = rgba(COL.fg1, 0.82 * la)
    g.fillText(b.label, b.lx, b.ly)
  }
  // a parent's subagents: tiny moons on a faint ring of radius r px round x, y (see SUB_T)
  const drawSubs = (x, y, r, subs, al, seed) => {
    if (!subs || !subs.length) return
    const list = subs.slice(0, SUB_MAX_DRAWN)
    const n = list.length
    g.strokeStyle = rgba(COL.fg1, 0.4 * al) // a dashed ring: reads on the night sky and on the sun's bloom alike
    g.lineWidth = 1
    g.setLineDash([2, 3])
    g.beginPath()
    g.arc(x, y, r, 0, TAU)
    g.stroke()
    g.setLineDash([])
    const spin = still ? 0 : (TAU * S.t) / SUB_T
    list.forEach((sub, i) => {
      const ang = spin + seed + (i / n) * TAU
      const px = x + Math.cos(ang) * r
      const py = y + Math.sin(ang) * r
      const done = sub.state === 'finished'
      const fa = done ? Math.max(0, 1 - (now - sub.since) / SUB_FADE_MS) : 1
      if (fa <= 0) return
      const col = done ? COL.grn : sub.kind === 'worker' ? COL.lilac : COL.cyan
      g.globalCompositeOperation = 'lighter'
      putGlow(glow(8, col, 0.8), px, py, 1, (done ? 0.45 : 0.75 + (still ? 0 : 0.2 * pulse)) * al * fa)
      g.globalCompositeOperation = 'source-over'
      g.fillStyle = rgba(mixc(col, [255, 255, 255], done ? 0.3 : 0.6), al * fa)
      g.strokeStyle = rgba([8, 12, 32], 0.85 * al * fa) // a dark rim, so a speck never melts into a bright glow behind it
      g.lineWidth = 1.2
      g.beginPath()
      g.arc(px, py, done ? 2 : 2.6, 0, TAU)
      g.fill()
      g.stroke()
    })
  }
  // agents: small lit orbs; amber ones hang an aurora curtain; a finishing one throws a shooting star
  const drawMoonlet = (b) => {
    const a = b.agent
    const x = scrX(b.x)
    const y = scrY(b.y)
    const need = isNeed(a)
    const col = need ? COL.hot : a.state === 'done' ? COL.grn : COL.cyan
    const al = opacityOf(b, now) * dimmed(b)
    g.globalCompositeOperation = 'lighter'
    const gl = need ? glow(30, COL.hot, 0.9) : a.state === 'done' ? glow(14, COL.grn, 0.85) : glow(14, COL.cyan, 0.8)
    putGlow(gl, x, y, (need ? 0.8 + 0.4 * pulse : 1) * Math.max(0.8, u), need ? (0.5 + 0.4 * pulse) * al : 0.7 * al)
    g.globalCompositeOperation = 'source-over'
    if (need) {
      amber(x, y - 3, Math.max(1, u * 1.35), t, pulse, still, al)
      g.strokeStyle = rgba(COL.hot, (0.55 - pulse * 0.25) * al) // a soft ring that reads against the sun's bloom
      g.lineWidth = 1
      g.beginPath()
      g.arc(x, y, 6 + 5 * pulse, 0, TAU)
      g.stroke()
    }
    g.fillStyle = rgba(mixc(col, [255, 255, 255], 0.5), al)
    g.beginPath()
    g.arc(x, y, Math.max(2.2, rpx(b.size) * (need ? 1.1 : 1)), 0, TAU)
    g.fill()
    if (!still && a.state === 'done' && now - a.since < SHOT_MS) shootingStar(b, x, y, (now - a.since) / SHOT_MS, sx0, sy0)
    else if (a.state !== 'done') S.shots.delete(b.agent.key)
    drawSubs(x, y, Math.max(2.2, rpx(b.size)) + 5, a.subs, opacityOf(b, now) * dimmed(b), (hash(b.id) % 100) / 16)
  }
  // an Orca bot: a station (several chats) or a satellite (one chat), lit from the middle like the planets (bots.js)
  const drawBotBody = (b) => {
    const x = scrX(b.x)
    const y = scrY(b.y)
    OrbitBots.drawBot(g, { x, y, u: sxOf() * (b.scale || 1), kind: b.bot.kind, state: b.bot.state, chats: b.bot.chats, alpha: dimmed(b), pulse, t: S.t, still, light: Math.atan2(sy0 - y, sx0 - x), make: makeCanvas, dpr: S.dpr })
    drawSubs(x, y, Math.max(10, rpx(b.size) * 1.25), OrbitBots.moonSubs(b.bot), dimmed(b), (hash(b.id) % 100) / 16) // its workers are astronauts, not moons
  }
  // A busy bot's cable (concept 3): one lilac line from its hull to its planet's edge, with a badge on it that says how many workers it
  // has out (rail.js cables). The rail names them. Drawn after the bodies' planets and before the bots, so the bot sits on its end.
  const drawCables = () => {
    for (const c of cableAt) {
      const al = dimmed(c.o)
      g.strokeStyle = rgba(COL.lilac, (c.slack ? SLACK_ALPHA : 0.8) * al)
      g.lineWidth = Math.max(2, 1.6 * u)
      g.beginPath()
      g.moveTo(c.hx, c.hy)
      if (c.slack) {
        g.save()
        g.setLineDash([6 * u + 2, 5 * u + 2])
        g.quadraticCurveTo(c.cx, c.cy, c.px, c.py)
        g.stroke()
        g.restore()
        continue
      }
      g.lineTo(c.px, c.py)
      g.stroke()
    }
  }
  // Orbit 1.2 (concept 2): each docked bot sits on a short gold arc round its home planet (an arc of the circle it docks on), and a dotted
  // gold lane runs from it to each other bound project the sky draws, with a small gold dot where it lands. Drawn with the cables.
  const drawDocks = () => {
    for (const d of dockAt) {
      const al = dimmed(d.o)
      g.strokeStyle = rgba(COL.gold, 0.62 * al)
      g.lineWidth = 1.8
      g.beginPath()
      g.arc(d.px, d.py, d.r, d.a - DOCK_ARC, d.a + DOCK_ARC)
      g.stroke()
      for (const l of d.lanes) {
        g.save()
        g.setLineDash([2 * u + 1, 5 * u + 2])
        g.lineCap = 'round'
        g.strokeStyle = rgba(COL.gold, 0.42 * al)
        g.lineWidth = 1.6 * u + 0.3
        g.beginPath()
        g.moveTo(d.x, d.y)
        g.lineTo(l.x, l.y)
        g.stroke()
        g.restore()
        g.fillStyle = rgba(COL.gold, 0.72 * al)
        g.beginPath()
        g.arc(l.x, l.y, 2.4 * u + 0.6, 0, TAU)
        g.fill()
      }
    }
  }
  // the count badges go over the bots (a station's wheel would cover one on its ring) and under every label
  const drawBadges = () => {
    for (const c of cableAt) {
      const al = dimmed(c.o)
      g.fillStyle = 'rgba(10,12,28,' + 0.92 * al + ')'
      g.strokeStyle = rgba(COL.cyan, 0.9 * al)
      g.lineWidth = 1.5
      g.beginPath()
      g.arc(c.bx, c.by, BADGE_R, 0, TAU)
      g.fill()
      g.stroke()
      g.font = '600 ' + FONT_BADGE + 'px ' + SANS
      g.textAlign = 'center'
      g.textBaseline = 'middle'
      g.fillStyle = 'rgba(223,247,255,' + al + ')'
      g.fillText(String(c.n), c.bx, c.by + 0.5)
      g.textBaseline = 'alphabetic'
      if (c.dot) amberDot(c.bx + BADGE_R * 0.74, c.by - BADGE_R * 0.74, al)
    }
    // a docked bot has no cable (its workers are at home): a stuck one there puts the amber dot on the dock, by the bot
    for (const d of dockAt) if (d.stuck) amberDot(d.x + d.ring * 0.7, d.y + d.ring * 0.7, dimmed(d.o))
  }
  // The clearing: while a bot needs you it sits in the middle of the sky, on a faint amber clearing (Orbit 1.3: calm, no red). None there: empty sky.
  const drawClearing = () => {
    const there = S.bodies.filter((b) => b.kind === 'bot' && b.where === 'clearing')
    if (!there.length) return
    let r = 0
    for (const b of there) r = Math.max(r, Math.hypot(scrX(b.x) - sx0, scrY(b.y) - sy0) + rpx(OrbitBots.keepOf(b.bot.kind, b.botSize, sxOf())) * 2.2)
    r = Math.max(r, rpx(24))
    const cg = g.createRadialGradient(sx0, sy0, 0, sx0, sy0, r)
    cg.addColorStop(0, 'rgba(255,184,92,' + 0.08 * (z ? 0.35 : 1) + ')')
    cg.addColorStop(0.55, 'rgba(255,184,92,' + 0.04 * (z ? 0.35 : 1) + ')')
    cg.addColorStop(1, 'rgba(255,184,92,0)')
    g.fillStyle = cg
    g.beginPath()
    g.arc(sx0, sy0, r, 0, TAU)
    g.fill()
  }
  // A working or needs-you bot carries a label under it, in its colour: name, state and how long ("Scout · working 4m"). Drawn over
  // every body, so nothing hides it, at any view angle. Idle and paused bots have none (the card names them). Placed by botLabs above.
  const drawBotLabel = (b) => {
    const L = botLabs.get(b.id)
    if (!L) return
    if (L.plain) {
      // a docked bot at rest: its name in gold, no pill (concept 2)
      g.font = '500 ' + FONT_BOT + 'px ' + SANS
      g.textAlign = 'center'
      g.textBaseline = 'alphabetic'
      g.fillStyle = rgba(COL.gold, 0.88 * L.al)
      g.fillText(L.txt, L.x, L.y + 1)
      return
    }
    g.font = '600 ' + FONT_BOT + 'px ' + SANS
    g.fillStyle = 'rgba(6,8,20,' + 0.82 * L.al + ')'
    g.strokeStyle = rgba(L.col, (L.need ? 0.6 + 0.4 * pulse : 0.85) * L.al)
    g.lineWidth = L.need ? 1.6 : 1.2
    g.beginPath()
    g.roundRect(L.x - L.pw / 2, L.y - FONT_BOT - 2, L.pw, L.ph, L.ph / 2)
    g.fill()
    g.stroke()
    g.textAlign = 'center'
    g.textBaseline = 'alphabetic'
    g.fillStyle = rgba(L.need ? [255, 214, 218] : [236, 228, 255], L.al)
    g.fillText(L.txt, L.x, L.y + 1)
  }
  // thin links between the agents of one project; a finishing agent's link fades with it
  const drawLinks = () => {
    for (const [a, b, root] of S.links) {
      const f = Math.min(a.agent.state === 'done' ? opacityOf(a, now) : 1, b.agent.state === 'done' ? opacityOf(b, now) : 1)
      const col = root.kind === 'planet' ? root.color : COL.cyan
      g.strokeStyle = rgba(col, 0.34 * f * dimmed(a))
      g.lineWidth = 0.7
      g.beginPath()
      g.moveTo(scrX(a.x), scrY(a.y))
      g.lineTo(scrX(b.x), scrY(b.y))
      g.stroke()
    }
  }

  // sun: bloom, core and a long soft flare; amber when the sun's own agent needs you
  const sr = rpx(sun.size)
  const sa = dimmed(sun)
  const drawSun = () => {
    if (sun.hidden) return
    g.globalCompositeOperation = 'lighter'
    putGlow(glow(Math.round(sr * 13), COL.cyan, 0.34), sx0, sy0, 1 + 0.05 * breathe, 0.9 * sa)
    putGlow(glow(Math.round(sr * 5.5), [215, 246, 255], 0.75), sx0, sy0, 1 + 0.04 * breathe, sa)
    g.save()
    g.translate(sx0, sy0)
    g.scale(1, 0.055)
    putGlow(glow(Math.round(sr * 12), [190, 235, 255], 0.5), 0, 0, 1.5 + 0.06 * breathe, 0.55 * sa)
    g.restore()
    g.globalCompositeOperation = 'source-over'
    if (S.scenery) OrbitScenery.corona({ g, make: makeCanvas, dpr: S.dpr, x: sx0, y: sy0, sr, t: S.t, still, alpha: sa })
    const core = sunCore(sr)
    g.globalAlpha = sa
    g.drawImage(core, sx0 - sr, sy0 - sr, sr * 2, sr * 2)
    g.globalAlpha = 1
    if (isNeed(sun.agent)) amber(sx0, sy0 - sr * 0.4, u * 1.2, t, pulse, still)
    if (sun.agent) drawSubs(sx0, sy0, sr * 1.35 + 6, sun.agent.subs, sa, 0)
  }

  if (!tilted) {
    drawSun()
    drawLinks()
    drawClearing()
    bodies.filter((b) => b.kind === 'planet').forEach(drawBody)
    drawDocks()
    drawCables()
    for (const kind of ['moonlet', 'bot']) bodies.filter((b) => b.kind === kind).forEach(drawBody)
    drawBadges()
  } else {
    drawClearing()
    drawLinks()
    // the cables lie on the plane under every body (a nearer planet covers one, as it covers an orbit), then the bodies far to near; a
    // stable sort keeps the kind order (planet, agent, bot) among bodies at one depth
    drawDocks()
    drawCables()
    const order = { sun: 0, planet: 1, moonlet: 2, bot: 3 }
    const list = S.bodies.filter((b) => b.kind in order).sort((p, q) => order[p.kind] - order[q.kind])
    list.map((b) => [b, depthOf(b)]).sort((p, q) => p[1] - q[1]).forEach(([b]) => drawBody(b))
    drawBadges()
    bodies.filter((b) => b.kind === 'planet').forEach(drawName)
  }
  bodies.filter((b) => b.kind === 'bot').forEach(drawBotLabel)

  if (!sun.hidden) {
    g.font = '500 ' + FONT_SUN + 'px ' + SANS
    g.textAlign = 'center'
    g.textBaseline = 'alphabetic'
    const sunTxt = sun.label
    const sunW = g.measureText(sunTxt).width
    const sunX = clamp(sx0, sunW / 2 + 6, SW - sunW / 2 - 6)
    if (S.scenery) {
      // the corona reaches under the name: a soft dark backing keeps it readable (the plain sky never needed one)
      const sh = glow(40, [3, 5, 12], 1)
      g.save()
      g.translate(sunX, sy0 + sr + 6 + FONT_SUN * 0.62)
      g.scale((sunW + 40) / 52, (FONT_SUN + 12) / 52) // the sprite's dense middle (about 52 of its 80 px) spans the name
      g.globalAlpha = sa
      g.drawImage(sh, -40, -40, 80, 80)
      g.restore()
      g.globalAlpha = 1
    }
    g.fillStyle = 'rgba(4,7,16,' + 0.6 * sa + ')'
    g.fillText(sunTxt, sunX + 0.8, sy0 + sr + FONT_SUN + 6.8)
    g.fillStyle = rgba(COL.fg1, 0.9 * sa)
    g.fillText(sunTxt, sunX, sy0 + sr + FONT_SUN + 6)
  }

  // hover and pinned ring
  const hit = S.byId.get(S.pinnedId || S.hoverId)
  if (hit && hit.kind !== 'ring') {
    g.strokeStyle = 'rgba(127,220,255,.8)'
    g.lineWidth = 1
    g.beginPath()
    g.arc(scrX(hit.x), scrY(hit.y), Math.max(5, rpx(hit.size) + 3), 0, TAU)
    g.stroke()
  }
}
// Where each docked bot's arc and lanes go on screen this frame (Orbit 1.2): the arc is centred on its home planet through the bot,
// DOCK_ARC either side of it; each lane runs from the bot to the edge of another bound planet. Kept on S.dockAt for the tests.
const DOCK_ARC = 0.62
function dockSpots() {
  const out = []
  for (const o of S.bodies) {
    if (o.kind !== 'bot' || o.where !== 'dock') continue
    const p = S.byId.get(o.home)
    if (!p) continue
    const x = scrX(o.x)
    const y = scrY(o.y)
    const px = scrX(p.x)
    const py = scrY(p.y)
    const lanes = []
    for (const id of o.lanes || []) {
      const q = S.byId.get(id)
      if (!q) continue
      const qx = scrX(q.x)
      const qy = scrY(q.y)
      const len = Math.hypot(qx - x, qy - y) || 1
      const edge = rpx(q.size) + 6
      lanes.push({ planet: id, x: qx - ((qx - x) / len) * edge, y: qy - ((qy - y) / len) * edge })
    }
    // stuck: its stuck workers no cable shows (rail.js stuckBots less the ones on its cable), for the amber dot on the dock
    const onCable = S.cables.filter((c) => c.bot === o.bot.id).reduce((n, c) => n + (c.stuck || 0), 0)
    const stuck = Math.max(0, (S.stuck || []).filter((w) => w.bot === o.bot.id).length - onCable)
    out.push({ bot: o.bot.id, planet: o.home, o, x, y, px, py, r: Math.hypot(x - px, y - py), a: Math.atan2(y - py, x - px), lanes, stuck, ring: ringPx(o, sxOf()) })
  }
  S.dockAt = out
  return out
}
// Where each cable runs on screen this frame: from the bot's hull (the wheel's rim, or the satellite's box) to its planet's edge, and its
// count badge on the bot's busy ring. Kept on S.cableAt for the tests.
// The slack cable (stuck-1, 2026-12-19): when every worker on a cable is stuck it sags (a curve SLACK_SAG of its length below the line),
// dashes and dims; when any is, its badge wears a small amber dot. All of it is still: nothing here reads the clock or the motion setting.
const SLACK_SAG = 0.16
const SLACK_MIN_PX = 6
const SLACK_ALPHA = 0.42
const STUCK_DOT = 3.4
const STUCK_TICK_MS = 30 * 1000
const stuckAfterMs = (snap) => {
  const m = Number(snap && snap.settings && snap.settings.stuckAfter)
  return (Number.isFinite(m) && m > 0 ? m : 20) * 60 * 1000
}
const amberDot = (x, y, al) => {
  g.fillStyle = rgba(COL.hot, 0.95 * al)
  g.beginPath()
  g.arc(x, y, STUCK_DOT, 0, TAU)
  g.fill()
}
function cableSpots() {
  const out = []
  for (const c of S.cables) {
    const p = S.byId.get(c.planet)
    const o = S.byId.get('bot:' + c.bot)
    if (!p || !o) continue
    const ox = scrX(o.x)
    const oy = scrY(o.y)
    const px = scrX(p.x)
    const py = scrY(p.y)
    const len = Math.hypot(px - ox, py - oy) || 1
    const ux = (px - ox) / len
    const uy = (py - oy) / len
    const hull = rpx(o.botSize || 3) * (o.scale || 1) * (o.bot.kind === 'station' ? 0.95 : 0.8)
    const edge = rpx(p.size) + 3
    const hx = ox + ux * hull
    const hy = oy + uy * hull
    const ex = px - ux * edge
    const ey = py - uy * edge
    // the badge sits on the bot's busy ring where the cable leaves it (the Designer's mock), so it reads as the bot's count
    const ring = ringPx(o, sxOf())
    // a slack cable hangs below the straight line (screen down), by SLACK_SAG of its length at the middle
    const slack = c.stuck > 0 && c.stuck === c.n
    const sag = slack ? Math.max(SLACK_MIN_PX, Math.hypot(ex - hx, ey - hy) * SLACK_SAG) : 0 // a short cable still visibly droops
    out.push({ ...c, o, p, hx, hy, px: ex, py: ey, bx: ox + ux * ring, by: oy + uy * ring, slack, dot: c.stuck > 0, cx: (hx + ex) / 2, cy: (hy + ey) / 2 + sag * 2 })
  }
  S.cableAt = out
  return out
}
const ell = (x, y, rx, ry) => {
  g.beginPath()
  g.ellipse(x, y, Math.max(0.1, rx), Math.max(0.1, ry), 0, 0, TAU)
}
let sunSprite = null
function sunCore(r) {
  const b = Math.max(8, Math.round(r / 2) * 2)
  if (sunSprite && sunSprite.b === b) return sunSprite
  sunSprite = sprite(b * 2, b * 2, (x) => {
    const gr = x.createRadialGradient(b, b, 0, b, b, b - 1)
    gr.addColorStop(0, '#ffffff')
    gr.addColorStop(0.5, '#e3f8ff')
    gr.addColorStop(1, '#7fdcff')
    x.fillStyle = gr
    x.beginPath()
    x.arc(b, b, b - 1, 0, TAU)
    x.fill()
  })
  sunSprite.b = b
  return sunSprite
}
// The aurora curtain: about 28 gradient strips leaning and swaying above an agent that needs you.
// The aurora curtain hung from an agent that needs you: 28 thin strands that sway. Each strand fades out at its own top (its own
// gradient, 0 to -h): with one shared gradient to a fixed height, a short strand ended while still bright, and the strand tops made a
// hard stepped edge that read as a broken sprite (2026-12-16). Strands overlap a little, so no dark gaps stripe the curtain.
function amber(x, y, scale, t, pulse, still, alpha) {
  const al = alpha == null ? 1 : alpha
  g.save()
  g.globalCompositeOperation = 'lighter'
  g.translate(x, y)
  g.scale(scale, scale)
  for (let i = 0; i < 28; i++) {
    const w = still ? 0 : Math.sin(t * 0.8 + i * 0.3) + 0.6 * Math.sin(t * 0.5 + i * 0.5)
    const h = 36 + 16 * w + 8 * Math.sin(i * 0.38)
    const lean = still ? 0 : 4 * Math.sin(t * 0.6 + i * 0.25)
    const x0 = (i - 14) * 2.4
    const gr = g.createLinearGradient(0, 0, lean, -h)
    gr.addColorStop(0, 'rgba(255,196,120,.85)')
    gr.addColorStop(0.4, 'rgba(255,120,80,.38)')
    gr.addColorStop(1, 'rgba(185,154,255,0)')
    g.fillStyle = gr
    g.globalAlpha = Math.min(1, (0.42 + (still ? 0.08 : 0.12 * Math.sin(t * 0.7 + i * 0.5))) * (1 - Math.abs(i - 13.5) / 16) * al * 0.8)
    g.beginPath()
    g.moveTo(x0 - 1.7, 0)
    g.lineTo(x0 + 1.7, 0)
    g.lineTo(x0 + 2.4 + lean, -h)
    g.lineTo(x0 - 2.4 + lean, -h)
    g.fill()
  }
  g.restore()
}
// A shooting star leaves a finishing agent, away from the sun, for its first 3.5 s (not drawn under reduced motion).
function shootingStar(b, x, y, u, sx0, sy0) {
  let s0 = S.shots.get(b.agent.key)
  if (!s0) {
    s0 = [x, y]
    S.shots.set(b.agent.key, s0)
  }
  let dx = s0[0] - sx0
  let dy = s0[1] - sy0
  const L = Math.hypot(dx, dy) || 1
  dx /= L
  dy /= L
  const rx = dx * Math.cos(0.4) - dy * Math.sin(0.4)
  const ry = dx * Math.sin(0.4) + dy * Math.cos(0.4)
  const k = S.sx / 1.49
  const d = 210 * k * (1 - (1 - u) * (1 - u))
  const hx = s0[0] + rx * d
  const hy = s0[1] + ry * d
  const tl = 54 * k * (1 - u * 0.5)
  const lg = g.createLinearGradient(hx, hy, hx - rx * tl, hy - ry * tl)
  lg.addColorStop(0, 'rgba(235,255,240,' + 0.95 * (1 - u) + ')')
  lg.addColorStop(1, 'rgba(150,235,172,0)')
  g.strokeStyle = lg
  g.lineWidth = 2
  g.lineCap = 'round'
  g.beginPath()
  g.moveTo(hx, hy)
  g.lineTo(hx - rx * tl, hy - ry * tl)
  g.stroke()
  g.fillStyle = 'rgba(245,255,248,' + (1 - u) + ')'
  g.beginPath()
  g.arc(hx, hy, 1.9, 0, TAU)
  g.fill()
}

// The amber count by the sun is a real button, so a keyboard and a screen reader reach it.
const badge = $('sun-badge')
function placeBadge() {
  const sun = S.byId.get('sun')
  if (!sun || badge.hidden) return
  const r = rpx(sun.size)
  badge.style.transform = 'translate(' + Math.round(S.ox + scrX(sun.x) + r * 0.8 + 6) + 'px,' + Math.round(S.oy + scrY(sun.y) - r * 0.8 - 28) + 'px)'
}

// ---------------------------------------------------------------- card

// ", 2 working" after the bot count in the status line (needs-you bots are in the "need you" count already)
function botBusy(bots) {
  const n = bots.filter((b) => b.state === 'working').length
  return n ? ', ' + n + ' working' : ''
}
function fmtClock(since) {
  return fmtSpan(Date.now() - since)
}
function fmtSpan(ms) {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return s + 's'
  const m = Math.floor(s / 60)
  if (m < 60) return m + 'm'
  const h = Math.floor(m / 60)
  return h + 'h ' + (m % 60) + 'm'
}
const OUTCOME = { success: 'finished', failure: 'failed', cancellation: 'cancelled', superseded: 'superseded', interruption: 'interrupted', unconfirmed: 'finished, unconfirmed' }
const STATE_LABEL = { working: 'working', blocked: 'blocked, needs you', waiting: 'waiting, needs you', done: 'done' }

// The ticket an agent works on: the key from its title ("Testing · ABC-123"), else its branch or worktree,
// plus the words after the key in the branch ("ABC-477_complete-form" -> "ABC-477 complete form"). The tracker's summary is not read here.
// A key with one digit ("UTF-8", "GPT-4") counts only in the branch name, where a ticket key is the usual reason for it.
const STORY_KEY = /(?<![A-Za-z0-9])[A-Z][A-Z0-9]{1,9}-\d+(?!\d)/g
function storyOf(a, b) {
  for (const src of [a && a.title, b.branch, b.worktree, a && a.task]) {
    if (!src) continue
    const m = [...String(src).matchAll(STORY_KEY)].find((x) => src === b.branch || /-\d{2,}$/.test(x[0]))
    if (!m) continue
    const after = String(src).slice(m.index + m[0].length).replace(/^[\s_\-:·]+/, '')
    const slug = src === (a && a.title) || src === (a && a.task) ? '' : after.split('/')[0].replace(/[_-]+/g, ' ').trim()
    return slug ? m[0] + ' ' + slug : m[0]
  }
  return null
}

function cardHtml(b) {
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
  // its subagents (and a bot's workers), one line each: description, then working with its time, or finished
  const subsHtml = (subs) => {
    if (!subs || !subs.length) return ''
    const li = subs.map((x) => '<li class="' + (x.state === 'finished' ? 'fin' : 'run') + '"><span class="d">' + esc(x.label) + '</span> <span class="w">' + (x.kind === 'worker' ? 'worker · ' : '') + (x.state === 'finished' ? 'finished' : 'working <span data-clock="' + x.since + '">' + fmtClock(x.since) + '</span>') + '</span></li>')
    return '<ul class="subs">' + li.join('') + '</ul>'
  }
  const row = (k, v) => (v ? '<dt>' + k + '</dt><dd>' + esc(v) + '</dd>' : '')
  if (b.kind === 'sun' || b.kind === 'moonlet') {
    const a = b.agent
    if (!a && b.kind === 'sun' && b.mode === 'project') return '<h3>' + esc(b.name) + '</h3><div class="st"><b>project</b> · ' + b.count + (b.count === 1 ? ' agent' : ' agents') + '</div>'
    if (!a) return '<h3>' + esc(b.kind === 'sun' ? b.name.replace(/ offline$/, '') : 'Agent') + '</h3><div class="st"><b>not running</b></div>'
    const need = isNeed(a)
    const st = (b.kind === 'sun' ? '' : '') + STATE_LABEL[a.state]
    let title = b.kind === 'sun' ? a.task || b.name : a.task || a.title || a.agent + ' agent'
    const story = b.kind === 'sun' ? null : storyOf(a, b)
    // A role title like "Code Reviewer" says what the agent is, not what it works on: add the ticket.
    if (story && !title.includes(story.split(' ')[0])) title = title + ' · ' + story
    let state = '<b>' + st + '</b> · <span data-clock="' + a.since + '">' + fmtClock(a.since) + '</span>'
    if (a.state === 'done') state = '<b>' + (a.outcome ? OUTCOME[a.outcome] : 'done') + '</b> · ' + '<span data-clock="' + a.since + '">' + fmtClock(a.since) + '</span> ago'
    return '<h3>' + esc(title) + '</h3><div class="st ' + (need ? 'need' : a.state) + '">' + state + '</div><dl>' + row('ticket', story) + row('agent', a.agent) + row('phase', a.phase) + row('worktree', b.worktree) + row('branch', b.branch) + row('project', b.project) + '</dl>' + subsHtml(a.subs) + (b.pinNote ? '<div class="note">' + esc(b.pinNote) + '</div>' : '')
  }
  if (b.kind === 'bot') {
    const x = b.bot
    let st = '<b>' + BOT_STATE[x.state] + '</b>'
    if (x.since && (x.state === 'working' || x.state === 'needs-you')) st += ' · <span data-clock="' + x.since + '">' + fmtClock(x.since) + '</span>'
    else if (x.state !== 'paused') st += x.lastActivityAt ? ' · last message <span data-clock="' + x.lastActivityAt + '">' + fmtClock(x.lastActivityAt) + '</span> ago' : ' · no chat activity yet'
    const n = x.chats
    const note = b.pinNote ? b.pinNote : x.chat ? 'Click to open its chat.' : 'No open chat to show.'
    return '<h3>' + esc(x.name) + '</h3><div class="st bot-' + x.state + '">' + st + '</div><dl>' + row('for', x.purpose) + row('agent', x.agent) + row('projects', (x.projects || []).map((q) => (q.name || 'a removed project') + (q.planet ? '' : ' (not in the sky)')).join(', ')) + row('chats', n + (n === 1 ? ' chat · satellite' : ' chats · station')) + '</dl>' + subsHtml(x.subs) + '<div class="note">' + esc(note) + '</div>'
  }
  if (b.kind === 'ring') {
    const n = b.agents
    return '<h3>' + esc(b.name) + '</h3><div class="st"><b>worktree</b> · ' + n + (n === 1 ? ' agent' : ' agents') + '</div><dl>' + row('branch', b.branch) + row('project', b.project) + '</dl>'
  }
  if (b.kind === 'planet') {
    if (b.idle) return '<h3>' + esc(b.name) + '</h3><div class="st"><b>project</b> · no live agents</div>'
    // its own agents (the dots) and the workers bots have out on it (the rail's card): the planet grows with both
    const card = (S.rail || []).find((c) => c.planet === b.id)
    const out = card ? card.workers.filter((w) => w.state !== 'done').length : 0
    const own = b.count - (card ? card.workers.length : 0)
    return '<h3>' + esc(b.name) + '</h3><div class="st"><b>project</b> · ' + own + (own === 1 ? ' agent' : ' agents') + (out ? ' · ' + out + (out === 1 ? ' worker' : ' workers') + ' out' : '') + '</div><div class="note">Click to zoom into this system.</div>'
  }
  return '<h3>' + esc(b.name) + '</h3><div class="st"><b>project</b> · no live agents</div>'
}

function showCard(b, pinned) {
  card.innerHTML = cardHtml(b)
  card.hidden = false
  card.classList.toggle('pinned', !!pinned)
  placeCard()
}
function hideCard() {
  card.hidden = true
}
// The card keeps its whole box in the sky: left of a docked rail (S.sw), else the whole panel (the sidebar's rail opens over the sky,
// and the card sits above it). It is never wider than the sky, so its lines wrap or end in an ellipsis inside it (orbit.css .card).
const CARD_MAX_W = 290 // px, as orbit.css .card: the inline max-width set below replaces the stylesheet's, so it repeats the cap
function placeCard() {
  if (card.hidden) return
  const box = app.getBoundingClientRect()
  const skyW = S.docked ? Math.min(box.width, S.sw) : box.width
  card.style.maxWidth = Math.min(CARD_MAX_W, Math.max(120, skyW - 12)) + 'px'
  const cw = card.offsetWidth
  const ch = card.offsetHeight
  let x = S.pointer.x - box.left + 14
  let y = S.pointer.y - box.top + 14
  if (x + cw > skyW - 6) x = S.pointer.x - box.left - cw - 14
  if (y + ch > box.height - 6) y = S.pointer.y - box.top - ch - 14
  card.style.left = clamp(x, 6, Math.max(6, skyW - cw - 6)) + 'px'
  card.style.top = clamp(y, 6, Math.max(6, box.height - ch - 6)) + 'px'
}
setInterval(() => {
  if (card.hidden) return
  card.querySelectorAll('[data-clock]').forEach((n) => (n.textContent = fmtClock(Number(n.dataset.clock))))
}, 1000)

// ---------------------------------------------------------------- input

// The canvas has no elements to hit, so a pointer is matched to the nearest drawn body in screen space.
function hitTest(px, py) {
  const box = cv.getBoundingClientRect()
  const x = px - box.left
  const y = py - box.top
  const rank = { moonlet: 0, bot: 1, planet: 2, sun: 3 }
  // every body as drawn: its projected place, drawn radius and depth; pick.js passes over one that a nearer body covers here
  const cands = []
  for (const b of S.bodies) {
    if (b.hidden) continue
    cands.push({ x: scrX(b.x), y: scrY(b.y), r: rpx(b.size), reach: Math.max(9, rpx(b.size) + 3), rank: rank[b.kind], z: depthOf(b), ref: b })
  }
  const won = OrbitPick.pick(cands, x, y, S.tilt > 0)
  let best = won ? won.ref : null
  if (best) return best
  // no body under the pointer: a worktree ring (D21) answers within 5 px of its line, the nearest one wins
  const z = S.zoomId && S.byId.get(S.zoomId)
  let ringD = 5
  for (const r of S.rings) {
    if (r.kind !== 'ring' || (z && !inSystem(r.parent, z))) continue
    const rx = r.r * sxOf()
    const ry = ryOf(r.r)
    const nx = (x - scrX(r.parent.x)) / rx
    const ny = (y - scrY(r.parent.y)) / ry
    const d = Math.abs(Math.hypot(nx, ny) - 1) * Math.min(rx, ry)
    if (d < ringD) {
      best = r
      ringD = d
    }
  }
  return best
}
cv.addEventListener('pointermove', (ev) => {
  S.pointer.x = ev.clientX
  S.pointer.y = ev.clientY
  const b = hitTest(ev.clientX, ev.clientY)
  const id = b ? b.id : null
  cv.style.cursor = b ? 'pointer' : 'default'
  if (id !== S.hoverId) {
    S.hoverId = id
    if (b && !S.pinnedId) showCard(b, false)
    else if (!b && !S.pinnedId) hideCard()
    kick()
  } else if (b) placeCard()
})
cv.addEventListener('pointerleave', () => {
  S.hoverId = null
  if (!S.pinnedId) hideCard()
  kick()
})
cv.addEventListener('click', async (ev) => {
  const b = hitTest(ev.clientX, ev.clientY)
  S.pointer.x = ev.clientX
  S.pointer.y = ev.clientY
  if (!b) {
    if (S.pinnedId) unpin()
    else if (S.zoomId) zoom(null)
    return
  }
  if (b.kind === 'bot') {
    // Open the bot's chat. The worker runs `orca bot chats open` for the chat it read last; the panel only names the bot.
    try {
      const r = await orca.plugin.request('orbit.bot.open', { id: b.bot.id })
      pinCard(b, r && r.ok ? 'Opened its chat.' : (r && r.message) || 'Could not open its chat.', r && r.ok ? 1400 : 0)
    } catch (e) {
      pinCard(b, 'Could not open its chat: ' + (e.code || e.message))
    }
  } else if (b.kind === 'planet') {
    zoom(b.id)
  } else if (b.kind === 'sun' && S.zoomId) {
    zoom(null)
  } else if ((b.kind === 'moonlet' || b.kind === 'sun') && b.agent && b.agent.terminalId) {
    // D5: focus its terminal pane. terminal.focus is a worker call, so the worker makes it. A worker in the rail makes the same call.
    try {
      const r = await orca.plugin.request('orbit.focus', { terminalId: b.agent.terminalId })
      if (r && r.focused) return pinCard(b, 'Focused its terminal pane.', 1400)
      pinCard(b, 'Orca did not move to the pane (a newer focus request won).')
    } catch (e) {
      pinCard(b, 'Could not focus the pane: ' + (e.code || e.message))
    }
  } else if (b.kind === 'sun' && !b.agent) {
    pinCard(b, '')
  } else if (b.kind === 'moonlet' || b.kind === 'sun') {
    pinCard(b, 'No terminal pane to focus: this agent runs in a chat, so the card is all there is.')
  } else {
    pinCard(b, '')
  }
})
function pinCard(b, note, autoMs) {
  b.pinNote = note
  S.pinnedId = b.id
  showCard(b, true)
  kick()
  if (autoMs) setTimeout(() => S.pinnedId === b.id && unpin(), autoMs)
}
function unpin() {
  S.pinnedId = null
  if (!S.hoverId) hideCard()
  kick()
}
function zoom(id) {
  S.zoomId = id
  $('back').hidden = !id
  unpin()
  hideCard()
  kick()
}
$('back').addEventListener('click', () => zoom(null))
addEventListener('keydown', (e) => {
  const typing = e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName || '')
  if ((e.key === 'd' || e.key === 'D') && !e.metaKey && !e.ctrlKey && !e.altKey && !typing) return toggleDecide()
  if (!e.metaKey && !e.ctrlKey && !e.altKey && !typing && decideKey(e)) return e.preventDefault()
  if (e.key === 'Escape' && S.decideOpen) return toggleDecide(false)
  if (e.key === 'Escape' && (S.onlyKind || S.onlyAway)) return filterSky(null)
  if (e.key === 'Escape' && S.settingsOpen) return toggleSettings(false)
  if (e.key === 'Escape' && S.trayOpen) return toggleTray(false)
  if (e.key === 'Escape') return S.pinnedId ? unpin() : S.zoomId && zoom(null)
})
badge.addEventListener('click', () => toggleTray())
new ResizeObserver(resize).observe(cv)

// Real frame time of the running panel, once every 30 s, into the plugin log (orca plugin logs local.orbit-panel).
setInterval(() => {
  const P = S.perf
  const k = Math.min(P.n, 150)
  if (!k || document.hidden) return
  const a = Array.from(P.ring.subarray(0, k)).sort((x, y) => x - y)
  const mean = a.reduce((s, v) => s + v, 0) / k
  const ball = Array.from(P.ball.subarray(0, k)).reduce((s2, v) => s2 + v, 0) / k
  orca.plugin.request('orbit.perf', { mean, ball, p95: a[Math.floor(k * 0.95)], frames: k, w: S.w, h: S.h, dpr: S.dpr, reduced: S.reduced }).catch(() => {})
}, 30000)

// ---------------------------------------------------------------- D14: the "needs you" tray
// One card per open question: plain text and one button per option. A click asks the worker to type
// "<thread> › <question> → <option>" into the answer agent's terminal.
// The amber count is ACTIVE + the answer agent's reply lines; the queue's QUEUED lines sit in their own group and are not counted.

const trayEl = $('tray')
const trayBtn = $('tray-btn')
const asking = () => (S.dec ? S.dec.items.filter((d) => d.source !== 'queued') : [])
const queued = () => (S.dec ? S.dec.items.filter((d) => d.source === 'queued') : [])

function setBadge() {
  const n = asking().length
  const sun = S.byId.get('sun')
  badge.hidden = n === 0 || trayOff() || !!(sun && sun.hidden) // with no sun the header chip is the one door to the tray
  badge.querySelector('.dec-num').textContent = String(n)
  badge.setAttribute('aria-label', n + (n === 1 ? ' question waits' : ' questions wait') + ' for you. Open them.')
  placeBadge()
}

const trayOff = () => !!(S.snap && S.snap.settings && S.snap.settings.tray === false)
function decisionsChanged() {
  setBadge()
  const a = asking().length
  const q = queued().length
  if (trayOff() && S.trayOpen) toggleTray(false)
  trayBtn.hidden = a + q === 0 || trayOff()
  trayBtn.classList.toggle('quiet', a === 0)
  trayBtn.textContent = a ? '● ' + a + (a === 1 ? ' question' : ' questions') : q + ' queued'
  trayBtn.setAttribute('aria-expanded', String(S.trayOpen))
  if (S.trayOpen) renderTray()
}

function toggleTray(open) {
  S.trayOpen = open === undefined ? !S.trayOpen : open
  if (S.trayOpen && S.settingsOpen) {
    S.settingsOpen = false
    setEl.hidden = true
    gearBtn.setAttribute('aria-expanded', 'false')
  }
  trayEl.hidden = !S.trayOpen
  trayBtn.setAttribute('aria-expanded', String(S.trayOpen))
  if (S.trayOpen) {
    hideCard()
    renderTray()
    const x = trayEl.querySelector('.tray-x')
    if (x) x.focus({ preventScroll: true })
  } else trayBtn.focus({ preventScroll: true })
}
trayBtn.addEventListener('click', () => toggleTray())

const hhmm = (iso) => (iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '')

function el(tag, cls, text, parent) {
  const n = document.createElement(tag)
  if (cls) n.className = cls
  if (text !== undefined && text !== null) n.textContent = text
  if (parent) parent.appendChild(n)
  return n
}

function qcard(d, reach) {
  const c = el('article', 'qcard' + (d.source === 'queued' ? ' queued' : ''))
  const thread = [d.project, d.thread].filter(Boolean).join(' › ')
  if (thread) el('div', 'thread', thread, c)
  el('p', 'q', d.question, c)
  const box = el('div', 'opts', null, c)
  const busy = S.busy === d.id
  d.options.forEach((o) => {
    const b = el('button', 'opt' + (d.sent && d.sent.option === o ? ' chosen' : ''), o, box)
    b.type = 'button'
    b.disabled = busy || reach.target === 'none'
    b.addEventListener('click', () => answerClick(d, o))
  })
  const r = S.results[d.id]
  if (d.sent) {
    const when = new Date(d.sent.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    const where = d.sent.target === 'test' ? 'the test terminal' : 'the answer agent’s prompt'
    el('div', 'res', (d.sent.submitted ? 'Sent to ' : 'Typed into ') + where + ' at ' + when + (d.sent.submitted ? '.' : '. Press Enter there to send it.'), c)
  } else if (r && !r.ok) el('div', 'res bad', r.msg, c)
  else if (d.source === 'reply' && d.marker) el('div', 'res', 'Asked in the agent’s reply' + (S.dec.replyAt ? ' at ' + hhmm(S.dec.replyAt) : '') + '.', c)
  return c
}

function renderTray() {
  const dec = S.dec
  trayEl.textContent = ''
  const head = el('div', 'tray-head', null, trayEl)
  el('h2', '', 'Needs you', head)
  const x = el('button', 'tray-x', 'Close', head)
  x.type = 'button'
  x.addEventListener('click', () => toggleTray(false))
  if (!dec) return void el('div', 'tray-empty', 'Reading the questions…', trayEl)
  if (dec.reach.target === 'test') el('div', 'tray-note dev', 'Test mode: every click goes to a test terminal, not the answer agent.', trayEl)
  else if (dec.reach.target === 'none' && dec.reach.why) el('div', 'tray-note', dec.reach.why, trayEl)
  if (dec.errors && dec.errors.length) el('div', 'tray-note', dec.errors.join(' '), trayEl)
  const list = el('div', 'tray-list', null, trayEl)
  const a = asking()
  const q = queued()
  if (!a.length) el('div', 'tray-empty', 'Nothing is waiting on you right now.', list)
  a.forEach((d) => list.appendChild(qcard(d, dec.reach)))
  if (q.length) {
    const g = el('details', 'qgroup', null, list)
    g.open = S.queueOpen === null ? !!dec.dev : S.queueOpen
    const sum = el('summary', '', 'Queued, not yet promoted (' + q.length + ')', g)
    // Only a click on the summary records the person's choice; setting g.open above also fires "toggle".
    sum.addEventListener('click', () => (S.queueOpen = !g.open))
    const stack = el('div', 'stack', null, g)
    q.forEach((d) => stack.appendChild(qcard(d, dec.reach)))
  }
}

async function answerClick(d, option) {
  S.busy = d.id
  delete S.results[d.id]
  renderTray()
  try {
    const r = await orca.plugin.request('orbit.answer', { id: d.id, option })
    S.results[d.id] = { ok: !!r.ok, msg: r.message }
  } catch (e) {
    S.results[d.id] = { ok: false, msg: 'Could not send: ' + (e.code || e.message) }
  }
  S.busy = null
  try {
    S.dec = (await orca.plugin.request('orbit.snapshot', {})).decisions || S.dec
  } catch (e) {}
  decisionsChanged()
}

// ---------------------------------------------------------------- settings (the control panel)
// Settings live in the worker's config file (orbit.config.set, orbit.motion.set); this view only sends a change and then draws what the
// next snapshot says, so the file stays the source of truth. A change applies live: the worker rebuilds the sky and posts it.

const setEl = $('settings')
const gearBtn = $('gear')
const SET = { sig: '', checks: new Map(), center: null, agent: null, label: null, adapter: null, answer: null, queue: null, hint: null, still: null, stillNote: null, stuckAfter: null, tray: null, msg: null, reload: null, body: null }
const angleText = (v) => (Math.round(Number(v) || 0) === 0 ? '0° · top-down' : Math.round(Number(v)) + '°')

function setMsg(text, bad) {
  if (!SET.msg) return
  SET.msg.textContent = text || ''
  SET.msg.classList.toggle('bad', !!bad)
}
async function sendConfig(patch) {
  try {
    await orca.plugin.request('orbit.config.set', patch)
    setMsg('')
  } catch (e) {
    setMsg('Could not save: ' + (e.code || e.message), true)
  }
}

function toggleSettings(open) {
  S.settingsOpen = open === undefined ? !S.settingsOpen : open
  setEl.hidden = !S.settingsOpen
  gearBtn.setAttribute('aria-expanded', String(S.settingsOpen))
  if (S.settingsOpen) {
    if (S.trayOpen) {
      S.trayOpen = false
      trayEl.hidden = true
      trayBtn.setAttribute('aria-expanded', 'false')
    }
    hideCard()
    SET.sig = ''
    renderSettings()
    const x = setEl.querySelector('.tray-x')
    if (x) x.focus({ preventScroll: true })
  } else gearBtn.focus({ preventScroll: true })
}
gearBtn.addEventListener('click', () => toggleSettings())

// A text box with a visible name above it (a placeholder disappears once something is typed); hiding the box hides the name too.
const field = (parent, name, placeholder) => {
  el('span', 'set-lab', name, parent)
  const input = el('input', 'set-text', null, parent)
  input.type = 'text'
  input.placeholder = placeholder
  input.setAttribute('aria-label', name)
  return input
}
const showField = (input, on) => {
  input.hidden = !on
  if (input.previousElementSibling) input.previousElementSibling.hidden = !on
}
const centerKind = (c) => (c === 'none' || c.startsWith('project:') ? (c === 'none' ? 'none' : c) : 'agent')
function centerHint(st) {
  const c = st.center
  if (st.centerHidden) return 'The center project is unchecked above, so nothing sits in the middle.'
  if (c === 'none') return 'Nothing in the middle: every project is a planet.'
  if (c.startsWith('project:')) return 'That project is the sun. Its agents orbit it, and it has no planet.'
  return 'The project where an agent with this title runs is the sun (add @project to name the project). Until one runs, nothing is.'
}

function renderSettings() {
  if (!S.settingsOpen) return
  const snap = S.snap
  if (!snap || !snap.projects || !snap.settings) {
    setEl.textContent = ''
    const head = el('div', 'tray-head', null, setEl)
    el('h2', '', 'Settings', head)
    return void el('div', 'tray-empty', 'Reading the settings…', setEl)
  }
  const st = snap.settings
  const rows = snap.projects
  const sig = JSON.stringify(rows.map((r) => [r.id, r.name, r.run]))
  if (sig !== SET.sig) buildSettings(rows)
  // the controls follow the snapshot, except the one a person is typing in
  for (const r of rows) {
    const box = SET.checks.get(r.id)
    if (box) box.checked = r.shown
  }
  const ck = centerKind(st.center)
  if (SET.center.value !== ck) SET.center.value = ck
  showField(SET.agent, ck === 'agent')
  if (ck === 'agent' && document.activeElement !== SET.agent) SET.agent.value = st.center
  SET.hint.textContent = centerHint(st)
  showField(SET.label, ck !== 'none')
  if (document.activeElement !== SET.label) SET.label.value = st.centerLabel || ''
  SET.adapter.hidden = !st.tray
  if (document.activeElement !== SET.answer) SET.answer.value = st.answerTitle || ''
  if (document.activeElement !== SET.queue) SET.queue.value = st.queuePath || ''
  SET.still.checked = S.motion === 'reduced'
  SET.stillNote.textContent = stillNote()
  if (!S.tiltDragging) {
    SET.tilt.value = String(Math.round(Number(st.tilt) || 0))
    SET.tiltOut.textContent = angleText(SET.tilt.value)
  }
  SET.scenery.checked = st.scenery !== false
  SET.labelSize.value = LABEL_SIZES[st.labelSize] ? st.labelSize : 'default'
  SET.tray.checked = st.tray
  SET.bots.checked = !!st.bots
  if (document.activeElement !== SET.stuckAfter) SET.stuckAfter.value = String(st.stuckAfter || 20)
  SET.botsNote.textContent = st.bots ? st.botsNote || 'Reading the bots…' : ''
  const shown = rows.filter((r) => r.shown).length
  SET.count.textContent = shown + ' of ' + rows.length + ' shown'
}

function buildSettings(rows) {
  const keepScroll = SET.body ? SET.body.scrollTop : 0
  SET.sig = JSON.stringify(rows.map((r) => [r.id, r.name, r.run]))
  SET.checks = new Map()
  setEl.textContent = ''
  const head = el('div', 'tray-head', null, setEl)
  el('h2', '', 'Settings', head)
  const x = el('button', 'tray-x', 'Close', head)
  x.type = 'button'
  x.addEventListener('click', () => toggleSettings(false))
  const body = el('div', 'set-body', null, setEl)
  SET.body = body

  // projects
  const sp = el('div', 'set-sec', null, body)
  const ph = el('div', 'set-row', null, sp)
  el('h3', 'set-h', 'Projects', ph)
  SET.count = el('span', 'set-msg', '', ph)
  el('p', 'set-hint', 'An unchecked project is not drawn, and its agents do not count in the header.', sp)
  const all = el('button', 'set-btn', 'Show all', sp)
  all.type = 'button'
  all.addEventListener('click', () => sendConfig({ hiddenProjects: [] }))
  const box = (r, parent) => {
    const lab = el('label', 'set-check', null, parent)
    const input = el('input', '', null, lab)
    input.type = 'checkbox'
    input.checked = r.shown
    input.addEventListener('change', () => sendConfig({ projectShown: { id: r.id, shown: input.checked } }))
    el('span', '', r.name, lab)
    SET.checks.set(r.id, input)
  }
  rows.filter((r) => !r.run).forEach((r) => box(r, sp))
  const runs = rows.filter((r) => r.run)
  if (runs.length) {
    const grp = el('details', 'set-group', null, sp)
    el('summary', '', 'Scratch runs (' + runs.length + ')', grp)
    runs.forEach((r) => box(r, grp))
  }

  // center
  const sc = el('div', 'set-sec', null, body)
  el('h3', 'set-h', 'Center', sc)
  const sel = el('select', 'set-select', null, sc)
  sel.setAttribute('aria-label', 'What sits in the middle')
  const opt = (v, t) => {
    const o = el('option', '', t, sel)
    o.value = v
  }
  opt('none', 'Nothing in the middle')
  rows.filter((r) => !r.run).forEach((r) => opt('project:' + r.id, 'Project: ' + r.name))
  opt('agent', 'An agent title…')
  SET.center = sel
  const agent = field(sc, 'Agent title', 'Title, or title@project')
  showField(agent, false)
  SET.agent = agent
  const label = field(sc, 'Label under the sun', 'Optional')
  label.addEventListener('change', () => sendConfig({ centerLabel: label.value.trim() }))
  SET.label = label
  SET.hint = el('p', 'set-hint', '', sc)
  sel.addEventListener('change', () => {
    if (sel.value === 'agent') {
      showField(agent, true)
      agent.focus()
    } else sendConfig({ center: sel.value })
  })
  agent.addEventListener('change', () => sendConfig({ center: agent.value.trim() || 'none' }))

  // motion: the Still sky switch. On saves motion "reduced" (one still frame); off saves "auto" (follow the system). "full" (move even
  // when the system asks for reduced motion) is left to the orbit.motion.set request (DEVELOP.md).
  const sm = el('div', 'set-sec', null, body)
  el('h3', 'set-h', 'Motion', sm)
  const stlab = el('label', 'set-check', null, sm)
  const still = el('input', '', null, stlab)
  still.type = 'checkbox'
  still.addEventListener('change', async () => {
    await setMotion(still.checked ? 'reduced' : 'auto')
  })
  el('span', '', 'Still sky', stlab)
  el('p', 'set-hint', 'Draws one still frame: no orbits, spin, drift, twinkle, shooting stars or pulses. A new wait still turns amber and a finished agent green, where they are. Off, the sky moves unless your system asks for reduced motion.', sm)
  SET.stillNote = el('p', 'set-hint', '', sm)
  SET.still = still

  // view: the angle the plane is seen from, and the extra scenery
  const sv = el('div', 'set-sec', null, body)
  el('h3', 'set-h', 'View', sv)
  const vrow = el('div', 'set-row', null, sv)
  const vlab = el('label', 'set-lab', 'View angle', vrow)
  vlab.htmlFor = 'set-tilt'
  SET.tiltOut = el('span', 'set-msg', '', vrow)
  const tilt = el('input', 'set-range', null, sv)
  tilt.type = 'range'
  tilt.id = 'set-tilt'
  tilt.min = '0'
  tilt.max = String(OrbitTilt.MAX_DEG)
  tilt.step = '1'
  // while it is dragged the sky follows at once; the setting is saved when it is let go
  tilt.addEventListener('input', () => {
    S.tiltDragging = true
    S.tilt = OrbitTilt.radOf(tilt.value)
    refit()
    SET.tiltOut.textContent = angleText(tilt.value)
    tilt.setAttribute('aria-valuetext', angleText(tilt.value))
    kick()
  })
  tilt.addEventListener('change', async () => {
    await sendConfig({ tilt: Number(tilt.value) })
    S.tiltDragging = false
  })
  SET.tilt = tilt
  el('p', 'set-hint', 'Top-down at 0°. Turn it up to tip the solar system toward you, like an orrery on a table: orbits flatten into ellipses and nearer bodies pass in front.', sv)
  const slab = el('label', 'set-check', null, sv)
  const scenery = el('input', '', null, slab)
  scenery.type = 'checkbox'
  scenery.addEventListener('change', () => sendConfig({ scenery: scenery.checked }))
  el('span', '', 'Extra scenery', slab)
  el('p', 'set-hint', 'A galaxy and nebula clouds far off, an asteroid belt, planet rings and air, orbit trails, a sun corona, twinkling stars and now and then a shooting star. Off draws the plain sky.', sv)
  SET.scenery = scenery
  const lrow = el('div', 'set-row', null, sv)
  const llab = el('label', 'set-lab', 'Label size', lrow)
  llab.htmlFor = 'set-labels'
  const ls = el('select', 'set-select', null, sv)
  ls.id = 'set-labels'
  for (const [k, t] of [['small', 'Small'], ['default', 'Default'], ['large', 'Large']]) {
    const o = el('option', '', t, ls)
    o.value = k
  }
  ls.addEventListener('change', () => sendConfig({ labelSize: ls.value }))
  el('p', 'set-hint', 'The names of planets, the sun and bots in the sky, the hover card and the rows of the Out working rail. Default is 15 px planet names; small is 13, large 19. Labels stay inside the panel at every size.', sv)
  SET.labelSize = ls

  // tray
  const stt = el('div', 'set-sec', null, body)
  el('h3', 'set-h', 'Questions', stt)
  const lab = el('label', 'set-check', null, stt)
  const tray = el('input', '', null, lab)
  tray.type = 'checkbox'
  tray.addEventListener('change', () => sendConfig({ tray: tray.checked }))
  el('span', '', 'Show the needs-you tray', lab)
  el('p', 'set-hint', 'An optional adapter: it reads open questions from an agent’s replies and from a queue file, and types an answer to that agent.', stt)
  const adapter = el('div', 'set-sec', null, stt)
  SET.adapter = adapter
  const answer = field(adapter, 'Answer agent title', 'Its replies hold the questions')
  answer.addEventListener('change', () => sendConfig({ answerTitle: answer.value.trim() }))
  SET.answer = answer
  const queue = field(adapter, 'Queue file path', 'Optional')
  queue.addEventListener('change', () => sendConfig({ queuePath: queue.value.trim() }))
  SET.queue = queue
  SET.tray = tray

  // bots
  const sb = el('div', 'set-sec', null, body)
  el('h3', 'set-h', 'Bots', sb)
  const blab = el('label', 'set-check', null, sb)
  const bots = el('input', '', null, blab)
  bots.type = 'checkbox'
  bots.addEventListener('change', () => sendConfig({ bots: bots.checked }))
  el('span', '', 'Show Orca bots', blab)
  el('p', 'set-hint', 'A bot with several chats is a station, a bot with one chat a satellite, on a ring outside the planets. Click one to open its chat. It asks the orca command line tool every 45 seconds or so; with no tool, the ring stays empty. A working bot gets a bright ring, ripples and a label with how long; one waiting on you wears a steady amber ring and says needs you: Orca reports it blocked or waiting on a person, or its last reply ended asking you something (a red line or a question) and you have not answered yet.', sb)
  SET.botsNote = el('p', 'set-msg', '', sb)
  SET.bots = bots
  // stuck workers (the slack cable): how long a working worker may show no progress before its cable goes slack
  const srow = el('div', 'set-row', null, sb)
  el('label', 'set-lab', 'Stuck after', srow)
  const stuckAfter = el('input', 'set-text set-num', null, srow)
  stuckAfter.type = 'number'
  stuckAfter.min = '5'
  stuckAfter.max = '240'
  stuckAfter.step = '5'
  stuckAfter.setAttribute('aria-label', 'Stuck after, in minutes')
  stuckAfter.addEventListener('change', () => sendConfig({ stuckAfter: Number(stuckAfter.value) }))
  el('span', 'set-msg', 'min', srow)
  SET.stuckAfter = stuckAfter
  el('p', 'set-hint', 'While you were away: when Orbit has not been on screen for 15 minutes or more, a card on top of the rail says what changed meanwhile, one line per kind (finished, failed in red, new waits, went idle, and a worker still stuck, listed once). Click a line to show only those in the sky. × or a minute folds it to one line until you are next away.', sb)
  el('p', 'set-hint', 'A worker that is working but has written nothing to its session (no message, no tool call) and changed no status for this long counts as stuck: its bot\'s cable sags and dashes, an amber dot sits on its count (or on the dock of a bot at home), its row tops its card in the rail with "no progress 42m", and the scoreboard says how many. Nothing moves or blinks. 5 to 240 minutes; 20 by default.', sb)
  el('p', 'set-hint', 'Decide now (D): a click on an option shows "Handing «option» to <bot>… undo" for 6 s, then hands your choice to that bot (Orbit reads the item again first, and sends it once) and you stay where you are. Undo in those 6 s sends nothing; closing the drawer or the panel does not cancel it. A round from the keys: with the drawer open, 1, 2, 3… pick an option on the focused wait, → or Enter moves to the next, ← back, Esc closes; no key opens a chat. "Open chat ↗" on a card is the only thing in the drawer that opens a chat. Orbit never types into a terminal.', sb)

  // plugin
  const sg = el('div', 'set-sec', null, body)
  el('h3', 'set-h', 'Plugin', sg)
  const rl = el('button', 'set-btn', 'Reload plugin', sg)
  rl.type = 'button'
  rl.addEventListener('click', async () => {
    rl.disabled = true
    setMsg('Reloading…')
    try {
      await orca.plugin.request('orbit.reload', {})
      location.reload()
    } catch (e) {
      rl.disabled = false
      setMsg('Could not reload: ' + (e.code || e.message), true)
    }
  })
  el('p', 'set-hint', 'Reads the settings file again, clears what the worker remembers and redraws. It does not restart the worker: Orca has no call for that.', sg)
  SET.reload = rl
  SET.msg = el('p', 'set-msg', '', sg)
  SET.msg.setAttribute('role', 'status')
  body.scrollTop = keepScroll
}

// ---------------------------------------------------------------- the Out-working rail (concept 3, rail.js)
// One card per project with workers out: a small planet in its own colours, the project's name, which bots sent them and for how long,
// then one row per worker: an astronaut in its state colour, the task name and the state. A click on a row takes you to that worker
// (railGo: its terminal pane as a click on an agent dot, else its workspace, else its bot's chat). Docked on the right of a big panel; in the sidebar it opens over the sky from the header.
const railEl = $('rail')
const railBtn = $('rail-btn')
const ROW_STATE = { working: 'working', 'needs-you': 'needs you', done: 'done' }
function planetThumb(id) {
  const c = document.createElement('canvas')
  c.className = 'planet-thumb'
  const px = 52
  c.width = px * S.dpr
  c.height = px * S.dpr
  const x = c.getContext('2d')
  x.scale(S.dpr, S.dpr)
  const look = id === 'sun' ? { light: [215, 246, 255], base: COL.cyan } : OrbitLook.planetLook(id.slice(2))
  const gr = x.createRadialGradient(px * 0.38, px * 0.36, px * 0.04, px / 2, px / 2, px * 0.46)
  gr.addColorStop(0, rgba(mixc(look.light, [255, 255, 255], 0.25), 1))
  gr.addColorStop(0.55, rgba(look.base, 1))
  gr.addColorStop(1, rgba(darkOf(look.base), 1))
  x.fillStyle = gr
  x.beginPath()
  x.arc(px / 2, px / 2, px * 0.42, 0, TAU)
  x.fill()
  return c
}
function astroIcon(w) {
  const c = document.createElement('canvas')
  c.width = 26 * S.dpr
  c.height = 30 * S.dpr
  const x = c.getContext('2d')
  x.scale(S.dpr, S.dpr)
  OrbitBots.drawAstronaut(x, 13, 17, RAIL_ASTRO, 0.15 * (hash(w.id) % 2 ? 1 : -1), astroCol(w.state), -2.4, true, hash(w.id))
  return c
}
function showRail() {
  const out = OrbitRail.workersOut(S.rail || [])
  railBtn.hidden = !S.railOn || S.docked
  railBtn.textContent = 'Out working' + (out ? ' · ' + out : '')
  railBtn.setAttribute('aria-expanded', String(S.railOpen))
  railEl.hidden = !S.railOn || !(S.docked || S.railOpen)
  railEl.classList.toggle('over', !S.docked)
  railEl.style.width = S.docked ? S.railW + 'px' : Math.min(380, Math.max(240, S.w - 24)) + 'px'
}
function renderRail() {
  const cs = S.rail || []
  S.railRows = new Map()
  showRail()
  const bots = new Set(cs.flatMap((c) => c.bots))
  const out = OrbitRail.workersOut(cs)
  $('rail-sum').textContent = out ? out + (out === 1 ? ' worker' : ' workers') + ' from ' + bots.size + (bots.size === 1 ? ' bot' : ' bots') : ''
  const list = $('rail-list')
  list.textContent = ''
  if (!cs.length) {
    const p = document.createElement('p')
    p.className = 'rail-empty'
    p.textContent = 'No workers out. When a bot starts one, it shows here.'
    list.appendChild(p)
    return
  }
  const L = OrbitRail.layout(cs)
  const inner = document.createElement('div')
  inner.className = 'rail-in'
  inner.style.height = L.h + 'px'
  list.appendChild(inner)
  cs.forEach((c, k) => {
    const at = L.cards[k]
    const card = document.createElement('section')
    card.className = 'rail-card'
    card.style.top = at.y + 'px'
    card.style.height = at.h + 'px'
    card.appendChild(planetThumb(c.planet))
    const h = document.createElement('h4')
    h.textContent = c.name
    card.appendChild(h)
    // "home of <bot>" in gold for a bot bound to this planet (Orbit 1.2), "from <bot>" for the rest, then how long
    const from = document.createElement('div')
    from.className = 'from'
    const home = c.home || []
    const away = c.bots.filter((n) => !home.includes(n))
    const part = (text, cls) => {
      const s = document.createElement('span')
      if (cls) s.className = cls
      s.textContent = text
      from.appendChild(s)
    }
    if (home.length) part('home of ' + home.join(', '), 'home')
    if (home.length && away.length) part(' · ')
    if (away.length) part('from ' + away.join(', '))
    part(c.since ? ' · working ' + fmtClock(c.since) : ' · done')
    card.appendChild(from)
    c.workers.forEach((w, i) => {
      const row = document.createElement('button')
      row.type = 'button'
      const stuck = w.quiet !== undefined
      row.className = 'rail-row ' + w.state + (stuck ? ' stuck' : '')
      row.style.top = at.rows[i].y - at.y + 'px'
      row.dataset.card = c.planet
      row.dataset.id = w.id
      row.title = w.label + ' · from ' + w.bot + ' · click: ' + RAIL_GO[railGo(w)](w)
      row.appendChild(astroIcon(w))
      const task = document.createElement('span')
      task.className = 'task'
      task.textContent = w.label
      row.appendChild(task)
      const st = document.createElement('span')
      st.className = 'state'
      st.textContent = stuck ? 'no progress ' + fmtSpan(w.quiet) : ROW_STATE[w.state] || w.state
      row.appendChild(st)
      row.addEventListener('click', () => focusWorker(w))
      card.appendChild(row)
      S.railRows.set(w.id, row)
    })
    inner.appendChild(card)
  })
}
// Where a click on a rail row goes: the worker's terminal pane; with none (a chat worker: Orca lists no terminal for it) its workspace,
// where its chat tab is (orbit.reveal, workspace.open); with no workspace either, or one Orca does not show, its bot's chat
// (orbit.bot.open). The row's hint (its title) says which before the click.
const railGo = (w) => (w.terminalId ? 'pane' : w.workspaceId ? 'workspace' : 'chat')
const RAIL_GO = {
  pane: () => 'focus its terminal pane',
  workspace: () => 'show its workspace, where its chat tab is',
  chat: (w) => 'open ' + w.bot + "'s chat"
}
async function focusWorker(w) {
  const note = $('rail-note')
  if (!w.terminalId) {
    if (!w.workspaceId) return openWorkerBot(w)
    try {
      const r = await orca.plugin.request('orbit.reveal', { workspaceId: w.workspaceId })
      if (r && r.opened) return void (note.textContent = w.label + ' runs as a chat, not a terminal: showed its workspace, where its chat tab is.')
    } catch {}
    return openWorkerBot(w)
  }
  try {
    const r = await orca.plugin.request('orbit.focus', { terminalId: w.terminalId })
    note.textContent = r && r.focused ? 'Focused ' + w.label + '.' : (r && r.message) || 'Orca did not move to the pane (a newer focus request won).'
  } catch (e) {
    note.textContent = 'Could not focus the pane: ' + (e.code || e.message)
  }
}
async function openWorkerBot(w) {
  const note = $('rail-note')
  try {
    const r = await orca.plugin.request('orbit.bot.open', { id: w.botId })
    note.textContent = r && r.ok ? w.label + ' has no terminal pane or workspace to show: opened ' + w.bot + "'s chat." : (r && r.message) || 'Could not open ' + w.bot + "'s chat."
  } catch (e) {
    note.textContent = 'Could not open ' + w.bot + "'s chat: " + (e.code || e.message)
  }
}
railBtn.addEventListener('click', () => {
  S.railOpen = !S.railOpen
  showRail()
})

// ---------------------------------------------------------------- since you left (the away card; away.js, src/away.ts)
// The panel tells the worker it is visible (orbit.seen) when it loads, when it is shown again and every SEEN_MS while shown. After 15 min
// or more with no word from it the worker answers with the card: "While you were away · 2h 14m" on top of the rail, one line per kind of
// change; a click on a line shows only those bots and workers in the sky (again, or Esc, for everyone). × or a minute folds it to one line
// ("Since 9:41 · 3 done · 1 failed · 2 new waits") until the next absence; a click on that line opens it again. Red only on failed.
const awayEl = $('away')
const SEEN_MS = 30 * 1000
const AWAY_OPEN_MS = 60 * 1000
async function seen(extra) {
  if (document.hidden) return
  try {
    const r = await orca.plugin.request('orbit.seen', extra || {})
    if (r && 'away' in r) setAway(r.away)
  } catch (e) {
    // an older worker (or the AIOS port) has no orbit.seen: no card
  }
}
function setAway(card) {
  const fresh = !!card && (!S.away || S.away.to !== card.to)
  S.away = card || null
  if (fresh) {
    S.awayOpen = !card.folded
    if (S.awayOpen) setTimeout(() => foldAway(), AWAY_OPEN_MS)
  }
  if (!card) S.onlyAway = null
  renderAway()
}
function foldAway() {
  if (!S.away || !S.awayOpen) return
  S.awayOpen = false
  seen({ fold: true })
  renderAway()
}
function filterAway(line) {
  const same = S.onlyAway && S.onlyAway.kind === line.kind
  S.onlyKind = null
  S.onlyAway = same ? null : { kind: line.kind, keys: new Set([...line.filters, ...line.keys]) }
  if (S.raw) apply(S.raw)
}
function renderAway() {
  const card = S.away
  awayEl.hidden = !card
  if (!card) {
    railEl.style.paddingTop = ''
    return
  }
  const stuck = S.raw ? OrbitRail.stuckBots(S.raw.bots, Date.now(), stuckAfterMs(S.raw)) : []
  const lines = OrbitAway.withStuck(card, stuck)
  const kids = []
  if (S.awayOpen) {
    const head = el('div', 'away-head')
    el('span', 'away-title', 'While you were away · ' + OrbitAway.span(card.to - card.from), head)
    kids.push(head)
    const x = el('button', 'away-x', '×')
    x.type = 'button'
    x.setAttribute('aria-label', 'Fold to one line')
    x.addEventListener('click', () => foldAway())
    kids.push(x)
    for (const l of lines) {
      const b = el('button', 'away-line ' + l.kind + (S.onlyAway && S.onlyAway.kind === l.kind ? ' on' : ''))
      b.type = 'button'
      el('b', '', String(l.n), b)
      el('span', 'what', OrbitAway.what(l), b)
      el('span', 'names', l.labels.join(', '), b)
      b.title = l.labels.join('\n')
      b.addEventListener('click', () => filterAway(l))
      kids.push(b)
    }
    kids.push(el('div', 'away-hint', S.onlyAway ? 'click the line again (or Esc) to show everyone' : 'click a line to show only those in the sky'))
  } else {
    const f = el('button', 'away-fold')
    f.type = 'button'
    f.title = 'While you were away · ' + OrbitAway.span(card.to - card.from) + ': click to open'
    OrbitAway.foldParts(lines, card.from).forEach((p, i) => {
      if (i) el('span', 'sep', ' · ', f)
      el('span', typeof p === 'string' ? 'since' : 'part ' + p.kind, typeof p === 'string' ? p : p.text, f)
    })
    el('span', 'chev', ' ›', f)
    f.addEventListener('click', () => {
      S.awayOpen = true
      renderAway()
    })
    kids.push(f)
  }
  awayEl.replaceChildren(...kids)
  awayEl.classList.toggle('folded', !S.awayOpen)
  // on top of the rail: as wide as the rail, and the rail's own head moves down under it
  const w = S.docked ? S.railW : Math.min(380, Math.max(240, S.w - 24))
  awayEl.style.width = w - 28 + 'px'
  awayEl.classList.toggle('over', !S.docked)
  railEl.style.paddingTop = 14 + awayEl.offsetHeight + 12 + 'px'
}
if (document.addEventListener) document.addEventListener('visibilitychange', () => seen())
setInterval(() => seen(), SEEN_MS)
seen()

// ---------------------------------------------------------------- data

function announce(snap) {
  const planets = snap.planets.length // every planet drawn, busy or idle
  // D21: the count is the dots on screen (one per agent) plus the sun's agent when it runs, never a second source
  // A bot's worker is no agent dot (concept 3): it is counted as a worker out, and named in the rail.
  const agents = S.bodies.filter((b) => b.kind === 'moonlet').length + (snap.sunAgent ? 1 : 0)
  const out = OrbitRail.workersOut(S.rail || [])
  const st = $('status')
  st.textContent = agents + (agents === 1 ? ' agent' : ' agents') + ' · ' + planets + (planets === 1 ? ' project' : ' projects') + (snap.bots && snap.bots.length ? ' · ' + snap.bots.length + (snap.bots.length === 1 ? ' bot' : ' bots') + botBusy(snap.bots) : '') + (out ? ' · ' + out + (out === 1 ? ' worker' : ' workers') + ' out' : '') + (snap.needs ? ' · ' + snap.needs + ' need you' : '') + (snap.notes && snap.notes.length ? ' · ' + snap.notes.join(', ') : '')
  st.classList.toggle('need', snap.needs > 0)
  // Nothing to draw (no project, no sun, no bot): say how to get something on the sky instead of an empty panel.
  const empty = planets === 0 && !(snap.sun && snap.sun.mode !== 'none') && !(snap.inner && snap.inner.length) && !snap.sunAgent && !(snap.bots && snap.bots.length)
  $('empty').hidden = !empty
  $('sr').textContent = st.textContent + (empty ? '. ' + $('empty').textContent : '')
}

// ---------------------------------------------------------------- the decide-now drawer (Orbit 1.3; panel/decide.js draws it)
// Closed: a slim amber edge tab on the left of the sky with the count, no glow and no pulse. D or a click toggles it. Open: about 30% of
// the sky wide on a big panel, never under DECIDE_MIN_W (the sidebar keeps a 40 px strip of sky), as tall as its content.
const decideUi = { expanded: new Set(), busy: null, msg: {}, pending: new Map(), flying: new Set(), handed: new Map(), focus: null, win: null, still: false }
const DECIDE_MIN_W = 320 // 30% of a 1110 px panel's sky is too narrow for a card's buttons
// Undo over ask (docs/DESIGN.md): a pick waits out a grace window before it goes, so it can be taken back. A handoff cannot be recalled
// once Orca delivers it, so the window is the undo. It is not a draft: closing the drawer leaves the timer running, and closing the panel
// (pagehide) sends every pick still in its window at once.
const DECIDE_GRACE_MS = 6000
const pendKey = (key, qi) => key + '|' + qi
// Sends go one at a time through the existing path (the worker reads the item again and sends once).
let decideChain = Promise.resolve()
function sendDecide(key, qi, label) {
  const pk = pendKey(key, qi)
  decideUi.flying.add(pk) // queued or in flight: still answered, until the worker says it was not sent
  decideChain = decideChain.then(async () => {
    decideUi.busy = key
    decideUi.msg[key] = 'Reading the item again…'
    renderDecide()
    try {
      const r = await orca.plugin.request('orbit.decide.choose', { key, qi, label })
      decideUi.msg[key] = (r && r.message) || ''
      if (r && r.sent) decideUi.handed.set(pendKey(key, qi), r.sent) // shown as handed before the next snapshot says so
    } catch (e) {
      decideUi.msg[key] = 'Nothing was sent: ' + (e.message || e.code || 'the worker did not answer') + '.'
    }
    decideUi.flying.delete(pk)
    decideUi.busy = null
    renderDecide()
  })
  return decideChain
}
// The window is over (or the panel is going): the pick goes out, unless it was undone.
function fireDecide(pk) {
  const p = decideUi.pending.get(pk)
  if (!p) return
  decideUi.pending.delete(pk)
  clearTimeout(p.timer)
  sendDecide(p.key, p.qi, p.label)
}
function pickDecide(it, qi, label) {
  const pk = pendKey(it.key, qi)
  if (!S.snap || !S.snap.decide || S.snap.decide.readOnly || decideUi.pending.has(pk) || (it.sent && it.sent[String(qi)])) return
  const timer = setTimeout(() => fireDecide(pk), DECIDE_GRACE_MS)
  decideUi.pending.set(pk, { key: it.key, qi, label, bot: it.bot, timer })
  decideUi.msg[it.key] = ''
  if (S.decideRound) S.decideRound.decided.set(it.key, Date.now())
  renderDecide()
}
function undoDecide(it, qi) {
  const pk = pendKey(it.key, qi)
  const p = decideUi.pending.get(pk)
  if (!p) return
  decideUi.pending.delete(pk)
  clearTimeout(p.timer)
  const R = S.decideRound
  if (R && !it.questions.some((_, i) => decideUi.pending.has(pendKey(it.key, i)) || decideUi.handed.has(pendKey(it.key, i)))) R.decided.delete(it.key)
  renderDecide()
}
// ---- a decide round (docs/DESIGN.md: round, stay where you are, small win, fold): the drawer opens on the oldest open wait; 1, 2, 3…
// pick an option of its first open question (the same undo window as a click), → or Enter the next wait, ← the one before, Esc closes.
// No key opens a chat, focuses a terminal or moves Orca's focus. When nothing in the drawer is left open the round ends with one quiet
// line, "3 decided in 1m 40s", that folds after DECIDE_WIN_MS; under still sky it does not rise.
const DECIDE_WIN_MS = 8000
const chosen = (it, qi) => !!((it.sent && it.sent[String(qi)]) || [decideUi.pending, decideUi.flying, decideUi.handed].some((m) => m.has(pendKey(it.key, qi))))
const firstOpenQi = (it) => it.questions.findIndex((_, qi) => !chosen(it, qi))
const decideList = () => OrbitDecide.oldestFirst(decideItems())
const decideFocused = () => decideList().find((it) => it.key === decideUi.focus) || null
function decideMove(d) {
  const list = decideList()
  const i = list.findIndex((it) => it.key === decideUi.focus)
  const next = list[Math.max(0, Math.min(list.length - 1, i + d))]
  if (next) decideUi.focus = next.key
  renderDecide()
}
function decidePickKey(n) {
  const it = decideFocused()
  const qi = it ? firstOpenQi(it) : -1
  const label = qi >= 0 ? it.questions[qi].options[n - 1] : undefined
  if (label !== undefined) pickDecide(it, qi, label)
}
const span = (ms) => {
  const t = Math.max(0, Math.round(ms / 1000))
  const m = Math.floor(t / 60)
  return m ? m + 'm' + (t % 60 ? ' ' + (t % 60) + 's' : '') : t + 's'
}
// The small win, or null. Shown once all is answered; an undo takes it back; once folded the round is over.
function roundWin(items) {
  const R = S.decideRound
  if (!R || R.done || !R.decided.size) return null
  if (!items.every((it) => firstOpenQi(it) < 0)) {
    clearTimeout(R.foldTimer)
    R.foldTimer = null
    return null
  }
  if (!R.foldTimer) R.foldTimer = setTimeout(() => ((R.done = true), (R.foldTimer = null), renderDecide()), DECIDE_WIN_MS)
  return R.decided.size + ' decided in ' + span(Math.max(...R.decided.values()) - R.start)
}
// the round's keys, while the drawer is open (orbit.js's one keydown listener calls this first); true when the key was ours
function decideKey(e) {
  if (!S.decideOpen || (S.snap && S.snap.decide && S.snap.decide.readOnly)) return false
  if (/^[1-9]$/.test(e.key)) return decidePickKey(Number(e.key)), true
  if (e.key === 'ArrowRight' || (e.key === 'Enter' && !(e.target && e.target.tagName === 'BUTTON'))) return decideMove(1), true
  if (e.key === 'ArrowLeft') return decideMove(-1), true
  return false
}
addEventListener('pagehide', () => [...decideUi.pending.keys()].forEach(fireDecide))
const decideItems = () => (S.snap && S.snap.decide && S.snap.decide.on !== false && S.snap.decide.items) || []
function toggleDecide(open) {
  const want = open === undefined ? !S.decideOpen : !!open
  const was = !!S.decideOpen
  S.decideOpen = want && decideItems().length > 0
  if (S.decideOpen && !was) {
    // a new round: on the oldest open wait (renderDecide picks it)
    S.decideRound = { start: Date.now(), decided: new Map(), done: false, foldTimer: null }
    decideUi.focus = null
  }
  if (!S.decideOpen && S.decideRound) {
    clearTimeout(S.decideRound.foldTimer)
    S.decideRound = null
  }
  renderDecide()
}
function renderDecide() {
  const items = decideItems()
  const tab = $('decide-tab')
  const box = $('decide')
  if (!items.length) S.decideOpen = false
  tab.hidden = !items.length || !!S.decideOpen
  $('decide-n').textContent = String(items.length)
  tab.setAttribute('aria-expanded', S.decideOpen ? 'true' : 'false')
  box.hidden = !S.decideOpen
  if (!S.decideOpen) return
  const live = new Set(items.map((i) => i.key))
  for (const k of [...decideUi.expanded]) if (!live.has(k)) decideUi.expanded.delete(k)
  for (const k of [...decideUi.handed.keys()]) if (!live.has(k.slice(0, k.lastIndexOf('|')))) decideUi.handed.delete(k)
  if (!live.has(decideUi.focus)) {
    const list = OrbitDecide.oldestFirst(items)
    decideUi.focus = (list.find((it) => firstOpenQi(it) >= 0) || list[0]).key
  }
  decideUi.win = roundWin(items)
  decideUi.still = !!S.reduced
  const sky = S.docked ? S.sw : S.w
  const room = Math.max(0, sky - 40) // a strip of sky always shows beside the drawer
  box.style.width = Math.round(S.w >= OrbitRail.RAIL_MIN || S.docked ? Math.min(room, Math.max(DECIDE_MIN_W, sky * 0.3)) : room) + 'px'
  OrbitDecide.render(box, S.snap.decide, decideUi, {
    close: () => toggleDecide(false),
    expand: (it) => {
      decideUi.expanded.add(it.key)
      renderDecide()
    },
    choose: (it, qi, label) => pickDecide(it, qi, label),
    undo: (it, qi) => undoDecide(it, qi),
    open: (it) => openDecideChat(it)
  }, Date.now())
}
// the only control in the drawer that navigates ("Open chat ↗", never a key): the same call as a click on the bot in the sky
async function openDecideChat(it) {
  if (!it || S.snap.decide.readOnly) return
  try {
    const r = await orca.plugin.request('orbit.bot.open', { id: it.botId })
    decideUi.msg[it.key] = r && r.ok ? '' : (r && r.message) || 'Could not open its chat.'
  } catch (e) {
    decideUi.msg[it.key] = 'Could not open its chat: ' + (e.message || e.code || 'the worker did not answer') + '.'
  }
  renderDecide()
}
$('decide-tab').addEventListener('click', () => toggleDecide(true))
// A pointer press anywhere outside the open drawer (and its edge tab) closes it. That press's click is swallowed in the capture phase,
// so the click that closes never also opens a bot's chat, focuses a terminal or presses a button: a stray close does not act.
let decideSwallow = false
addEventListener('pointerdown', (ev) => {
  decideSwallow = false
  if (!S.decideOpen || ev.button > 0) return
  if ($('decide').contains(ev.target) || $('decide-tab').contains(ev.target)) return
  decideSwallow = true
  toggleDecide(false)
}, true)
// a press that ends in a drag has no click: drop the flag once the release is done, so a later keyboard click is not eaten
addEventListener('pointerup', () => decideSwallow && setTimeout(() => (decideSwallow = false), 0), true)
addEventListener('click', (ev) => {
  if (!decideSwallow) return
  decideSwallow = false
  ev.stopPropagation()
  ev.preventDefault()
}, true)

// ---------------------------------------------------------------- the scoreboard (Orbit 1.3; panel/score.js counts)
// One quiet line, right-aligned in the header: counts in grey, only the dots coloured. Hover a count to list who; click it to show only
// them in the sky (click again, or Esc, to show everyone). A red phrase shows only when a data source stops answering (snapshot.sources).
const SCORE_KINDS = ['working', 'waiting', 'failing', 'stuck']
function renderScore(raw) {
  S.who = OrbitScore.who(raw)
  // stuck workers (the slack cable): "N stuck" in amber, only above 0; a click shows only their bots
  const stuck = OrbitRail.stuckBots(raw.bots, Date.now(), stuckAfterMs(raw))
  S.stuckKey = JSON.stringify(stuck.map((w) => w.id))
  S.who.stuck = stuck.map((w) => ({ key: 'bot:' + w.bot, label: w.label + ' · ' + w.name + ' · ' + fmtSpan(w.quiet) }))
  $('score-stuck').hidden = S.who.stuck.length === 0
  for (const k of SCORE_KINDS) {
    const b = $('score-' + k)
    const n = S.who[k].length
    b.textContent = n + ' ' + k
    b.classList.toggle('some', n > 0)
    b.classList.toggle('on', S.onlyKind === k)
    b.setAttribute('aria-pressed', S.onlyKind === k ? 'true' : 'false')
    b.title = n ? (S.onlyKind === k ? 'Click to show everyone' : 'Click to show only these in the sky') : 'None ' + k
  }
  const down = raw.sources && raw.sources.down
  $('score-down').hidden = !down
  $('score-down').textContent = down || ''
}
function showScoreList(kind) {
  const list = $('score-list')
  const rows = (S.who && S.who[kind]) || []
  if (!rows.length) return hideScoreList()
  const kids = [el('div', 'score-list-head', kind === 'waiting' ? 'Waiting on you' : kind === 'failing' ? 'Failed' : kind === 'stuck' ? 'No progress for ' + Math.round(stuckAfterMs(S.raw) / 60000) + ' min or more' : 'Working')]
  for (const r of rows.slice(0, 12)) kids.push(el('div', 'score-list-row', r.label))
  if (rows.length > 12) kids.push(el('div', 'score-list-more', '+' + (rows.length - 12) + ' more'))
  kids.push(el('div', 'score-list-hint', S.onlyKind === kind ? 'click: show everyone' : 'click: show only these in the sky'))
  if (list.replaceChildren) list.replaceChildren(...kids)
  list.hidden = false
}
function hideScoreList() {
  $('score-list').hidden = true
}
function filterSky(kind) {
  S.onlyKind = S.onlyKind === kind || !kind ? null : kind
  S.onlyAway = null
  if (S.raw) apply(S.raw)
}
for (const k of SCORE_KINDS) {
  const b = $('score-' + k)
  b.addEventListener('mouseenter', () => showScoreList(k))
  b.addEventListener('focus', () => showScoreList(k))
  b.addEventListener('mouseleave', hideScoreList)
  b.addEventListener('blur', hideScoreList)
  b.addEventListener('click', () => {
    if (!(S.who && S.who[k].length) && S.onlyKind !== k) return
    filterSky(k)
    showScoreList(k)
  })
}

// A worker goes quiet with no new snapshot: look again every STUCK_TICK_MS; redraw when who is stuck changed, or to bring the minutes up to
// date while someone is.
setInterval(() => {
  if (!S.raw) return
  const ids = OrbitRail.stuckBots(S.raw.bots, Date.now(), stuckAfterMs(S.raw)).map((w) => w.id)
  if (ids.length || JSON.stringify(ids) !== S.stuckKey) apply(S.raw)
}, STUCK_TICK_MS)
function apply(raw) {
  S.raw = raw
  renderScore(raw)
  if (S.onlyKind && !S.who[S.onlyKind].length) S.onlyKind = null // nobody left to show: everyone again
  // a scoreboard count or an away-card line (S.onlyAway) shows only its own in the sky
  const keys = S.onlyAway ? S.onlyAway.keys : S.onlyKind ? new Set(S.who[S.onlyKind].map((r) => r.key)) : null
  const snap = keys ? OrbitScore.only(raw, keys) : raw
  const hoverId = S.hoverId
  const pinned = S.pinnedId
  S.snap = snap
  // A hidden page never runs the ResizeObserver (its callbacks come with a rendering update, as animation frames do), so the canvas would
  // keep no size and frame() would draw nothing: size it here on the first snapshot. A visible panel's observer keeps it up to date after.
  if (!S.w) resize()
  if (snap.decisions) S.dec = snap.decisions
  const view = snap.settings || {}
  if (!S.tiltDragging) S.tilt = OrbitTilt.radOf(view.tilt) // missing (an older worker) = top-down
  S.railOn = view.bots === true
  refit() // the view angle and the bot ring both change how the sky fits
  setScenery(view.scenery !== false) // missing = on
  setLabelSize(view.labelSize)
  layout(snap)
  renderRail()
  renderAway()
  // positions need a first pass before anything draws, otherwise bodies flash at 0,0
  place(0)
  S.hoverId = S.byId.has(hoverId) ? hoverId : null
  S.pinnedId = S.byId.has(pinned) ? pinned : null
  if (S.zoomId && !S.byId.has(S.zoomId)) zoom(null)
  const keep = S.byId.get(S.pinnedId || S.hoverId)
  if (keep) showCard(keep, !!S.pinnedId)
  else hideCard()
  applyHold()
  decisionsChanged()
  renderDecide()
  renderSettings()
  kick()
}

// The extra scenery (the `scenery` setting, on unless set false). The deep sky is baked into the backdrop, so a change rebuilds it.
function setScenery(on) {
  if (S.scenery === on) return
  S.scenery = on
  if (S.w) buildBackdrop()
  kick()
}

// The "Label size" setting: the sky's label fonts (LABEL_SIZES), and a mark on the app (data-labels) that orbit.css sizes the hover card
// and the rail's rows by. Missing or unknown = default.
function setLabelSize(k) {
  const key = LABEL_SIZES[k] ? k : 'default'
  const f = LABEL_SIZES[key]
  if (FONT_PLANET === f.planet && FONT_SUN === f.sun && FONT_BOT === f.bot && app.dataset.labels === key) return
  FONT_PLANET = f.planet
  FONT_SUN = f.sun
  FONT_BOT = f.bot
  app.dataset.labels = key
  if (S.pinnedId || S.hoverId) placeCard()
  kick()
}

// The Still sky switch saves the motion setting; the sky stills at once, without waiting for the worker's orbit.motion post.
async function setMotion(motion) {
  try {
    const r = await orca.plugin.request('orbit.motion.set', { motion })
    S.motion = r && typeof r.motion === 'string' ? r.motion : motion
    setReduced()
    setMsg('')
  } catch (e) {
    setMsg('Could not save: ' + (e.code || e.message), true)
    setReduced() // puts the switch back as it was
  }
}
// Under the switch: why the sky is still with the switch off (the system asks), or that it moves against the system's ask ("full").
function stillNote() {
  const mq = matchMedia('(prefers-reduced-motion: reduce)').matches
  if (S.motion === 'auto' && mq) return 'Your system asks for reduced motion, so the sky is still with this off too.'
  if (S.motion === 'full' && mq) return 'Full motion is set (orbit.motion.set), so the sky moves although your system asks for reduced motion.'
  return ''
}

function setReduced() {
  const mq = matchMedia('(prefers-reduced-motion: reduce)').matches
  S.reduced = S.motion === 'reduced' || (S.motion === 'auto' && mq)
  app.classList.toggle('reduced', S.reduced)
  kick()
  if (SET.still) {
    SET.still.checked = S.motion === 'reduced'
    SET.stillNote.textContent = stillNote() // the system's ask can change while the panel is open
  }
}
matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', setReduced)

// Screenshots only (orbit.hover.set): `orca plugin shot` cannot move a pointer over an html panel, so this holds the hover card open on a
// body named by id or name, the pointer at x, y px in the sky (x 'rail': just left of the rail; missing: the body's own spot). null lets go.
function holdHover(h) {
  S.hold = h && (h.id || h.name) ? h : null
  if (!S.hold) {
    if (!S.pinnedId) hideCard()
    S.hoverId = null
  }
  applyHold()
  kick()
}
function applyHold() {
  const h = S.hold
  if (!h || S.pinnedId) return
  const b = S.bodies.find((x) => x.id === h.id || x.name === h.name || (x.bot && x.bot.name === h.name))
  if (!b) return
  const r = cv.getBoundingClientRect()
  const x = h.x === 'rail' ? (S.docked ? S.sw : S.w) - 12 : typeof h.x === 'number' ? h.x : scrX(b.x)
  S.pointer.x = r.left + x
  S.pointer.y = r.top + (typeof h.y === 'number' ? h.y : scrY(b.y))
  S.hoverId = b.id
  showCard(b, false)
}

async function resync() {
  try {
    apply(await orca.plugin.request('orbit.snapshot', { full: true }))
  } catch (e) {
    $('status').textContent = "can't reach Orca: " + (e.code || e.message)
  }
}

;(async () => {
  orca.plugin.on('orbit.snapshot', (snap) => apply(snap))
  orca.plugin.on('orbit.tray', (m) => toggleTray(!!m.open))
  orca.plugin.on('orbit.settings', (m) => toggleSettings(!!m.open))
  orca.plugin.on('orbit.decisions', (d) => {
    S.dec = d
    decisionsChanged()
  })
  orca.plugin.on('orbit.clock', (m) => {
    S.clock = typeof m.t === 'number' ? m.t : null
    if (S.clock != null) S.t = S.clock
    kick()
  })
  orca.plugin.on('orbit.hover', (m) => holdHover(m && m.hold))
  orca.plugin.on('orbit.motion', (m) => {
    S.motion = m.motion
    setReduced()
  })
  try {
    S.motion = (await orca.plugin.request('orbit.motion.get', {})).motion
  } catch (e) {}
  setReduced()
  await resync()
  try {
    holdHover((await orca.plugin.request('orbit.hover.get', {})).hold)
  } catch (e) {}
  setInterval(resync, RESYNC_MS) // slow full resync through the API, in case an event was missed
})()
