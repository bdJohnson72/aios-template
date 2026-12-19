// Concept 3, "System plus an Out-working rail" (Designer, picked 2026-12-18). Pure: no DOM, no canvas, so test/rail.test.ts runs it
// under node. orbit.js loads it as a classic script (window.OrbitRail); node gets module.exports.
//
// A worker a bot started (the snapshot's bots[].astronauts, src/bots.ts astronautsOf) is no longer drawn in the sky. The sky shows one
// cable from each busy bot to the planet it parks by, with a count; the rail lists every worker by name, one card per project, and a
// click on a row focuses that worker's terminal. Agents (a person's own sessions) stay dots on the planet, on the side away from the cable.
;(function (root) {
  'use strict'

  const live = (a) => a && a.state !== 'done'
  const list = (b) => (b && Array.isArray(b.astronauts) ? b.astronauts : [])
  // The planets a bot is bound to (Orbit 1.2: snapshot bots[].projects, each with the body it is drawn as, or null): its home.
  const homes = (b) => new Set((b && Array.isArray(b.projects) ? b.projects : []).map((p) => p && p.planet).filter(Boolean))

  // ------------------------------------------------------------ stuck workers (the slack cable, 2026-12-19)
  // quietOf(worker, now, afterMs): how long a working worker has gone with no progress (its progressAt, src/bots.ts: the newest write to its
  // session transcript, status change or start; an older snapshot with none: its start), when that is afterMs or more; else null.
  // needs-you is the person's wait, not the worker's, and done is done: neither is ever stuck.
  function quietOf(w, now, afterMs) {
    if (!w || w.state !== 'working' || !Number.isFinite(now) || !(afterMs > 0)) return null
    const at = Number.isFinite(w.progressAt) ? w.progressAt : w.since
    if (!Number.isFinite(at)) return null
    const q = now - at
    return q >= afterMs ? q : null
  }
  // Every stuck worker with its bot (docked or not), longest quiet first: the scoreboard's "N stuck", its hover and the dock's amber dot.
  function stuckBots(bots, now, afterMs) {
    const out = []
    for (const b of Array.isArray(bots) ? bots : []) {
      for (const a of list(b)) {
        const q = quietOf(a, now, afterMs)
        if (q !== null) out.push({ bot: b.id, name: b.name, id: a.id, label: a.label, planet: a.planet, quiet: q })
      }
    }
    return out.sort((x, y) => y.quiet - x.quiet)
  }

  // cards(bots, nameOf): one card per drawn project with workers out, in the order a project first shows up among the bots (they come
  // sorted by name). nameOf(planet body id) is the project's drawn name, or null when it is not drawn: those workers have no card (they
  // stay moons round their bot, bots.js moonSubs). In a card: live workers first, then the ones that just ended, each in its bot's order.
  // since: the earliest live worker's start (null when none is live).
  // now, afterMs (optional): a stuck worker (quietOf) carries quiet and moves to the top of its card.
  function cards(bots, nameOf, now, afterMs) {
    const by = new Map()
    for (const b of Array.isArray(bots) ? bots : []) {
      for (const a of list(b)) {
        const name = nameOf(a.planet)
        if (name == null) continue
        if (!by.has(a.planet)) by.set(a.planet, { planet: a.planet, name, bots: [], home: [], workers: [], since: null })
        const c = by.get(a.planet)
        if (!c.bots.includes(b.name)) c.bots.push(b.name)
        if (homes(b).has(a.planet) && !c.home.includes(b.name)) c.home.push(b.name) // the card says "home of" for these, "from" for the rest
        const q = quietOf(a, now, afterMs)
        c.workers.push({ id: a.id, label: a.label, state: a.state, since: a.since, terminalId: a.terminalId || null, workspaceId: a.workspaceId || null, bot: b.name, botId: b.id, ...(q === null ? {} : { quiet: q }) })
      }
    }
    const out = [...by.values()]
    for (const c of out) {
      const stuck = (w) => w.quiet !== undefined
      c.workers = [...c.workers.filter(stuck), ...c.workers.filter((w) => live(w) && !stuck(w)), ...c.workers.filter((w) => !live(w))]
      for (const w of c.workers) if (live(w) && Number.isFinite(w.since) && (c.since === null || w.since < c.since)) c.since = w.since
    }
    return out
  }

  // The live workers in the cards (the header's "N workers out").
  function workersOut(cs) {
    return cs.reduce((n, c) => n + c.workers.filter(live).length, 0)
  }

  // cables(bots, drawn): one per bot with live workers on drawn planets, to the planet with most of them (a tie: the first listed, as
  // bots.js parkPlanet), n = all its live workers on drawn planets (the legend: "workers out from that bot"). Since Orbit 1.2 a cable means
  // work away from home: workers on a bot's bound projects are left out (it is docked there; its halo and pill say it is busy).
  // stuck: how many of those n are stuck (quietOf, with now and afterMs): the sky slackens the cable when all are, and puts an amber dot on
  // its badge when any is.
  function cables(bots, drawn, now, afterMs) {
    const out = []
    for (const b of Array.isArray(bots) ? bots : []) {
      const n = new Map()
      const home = homes(b)
      let stuck = 0
      for (const a of list(b)) {
        if (live(a) && drawn(a.planet) && !home.has(a.planet)) {
          n.set(a.planet, (n.get(a.planet) || 0) + 1)
          if (quietOf(a, now, afterMs) !== null) stuck++
        }
      }
      let best = null
      let total = 0
      for (const [k, v] of n) {
        total += v
        if (best === null || v > n.get(best)) best = k
      }
      if (best !== null) out.push({ bot: b.id, planet: best, n: total, stuck })
    }
    return out
  }

  // ------------------------------------------------------------ where each card and row sits (px from the top of the rail's list)
  // The panel places each card and row at these spots (absolute), so what a test checks here is what is drawn: one row per worker, at
  // its own index in its card, cards one under the other.
  const CARD_HEAD = 84 // the planet, its name and "from <bot> · working 4m"
  const ROW_H = 34
  const CARD_PAD = 12
  const CARD_GAP = 14
  function layout(cs) {
    let y = 0
    const out = []
    for (const c of cs) {
      const rows = c.workers.map((w, i) => ({ id: w.id, bot: w.bot, y: y + CARD_HEAD + i * ROW_H, h: ROW_H }))
      const h = CARD_HEAD + c.workers.length * ROW_H + CARD_PAD
      out.push({ planet: c.planet, y, h, rows })
      y += h + CARD_GAP
    }
    return { cards: out, h: Math.max(0, y - CARD_GAP) }
  }

  // ------------------------------------------------------------ how the sky fits the panel
  // VIEW: the logical width of the sky at zoom 1 (orbit.js). A sidebar keeps the fit it always had: an ellipse no wider than tall (KY_MAX
  // at most), fitted to the short side, centred, with the rail behind a toggle. A landscape panel (RAIL_MIN px or wider, or wider than
  // tall, and short for its width: h/w x 0.84 < 1; a big monitor) fills its system box edge to edge instead: the orbits stretch to the box's aspect as the plane is seen at the view angle
  // (flat = OrbitTilt.project(0, 1, tilt).y), so a tipped plane still fills the height. From RAIL_MIN px wide, with the bot ring on, the
  // rail docks on the right (RAIL_SHARE of the width, RAIL_LO to RAIL_HI px) and the system takes the rest.
  const VIEW = 336
  const KY_MAX = 1.35
  const KY_MIN = 0.5
  const RAIL_MIN = 960
  const RAIL_SHARE = 0.29
  const RAIL_LO = 340
  const RAIL_HI = 560
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v))
  function fit(w, h, flat, rail) {
    const docked = !!rail && w >= RAIL_MIN
    const railW = docked ? Math.round(clamp(w * RAIL_SHARE, RAIL_LO, RAIL_HI)) : 0
    const sw = w - railW
    const cx = sw / 2
    const tall = (h / sw) * 0.84
    const landscape = w >= RAIL_MIN || w > h // a big panel, or one wider than tall; a near-square sidebar (832 x 954) is neither
    if (tall >= 1 || !landscape) {
      const ky = Math.min(KY_MAX, Math.max(1, tall))
      const sx = Math.min(sw / VIEW, h / (VIEW * ky))
      return { docked, railW, cx, sx, sy: sx * ky }
    }
    const f = flat > 0.05 ? flat : 0.05
    const ky = clamp(h / (f * sw), KY_MIN, KY_MAX)
    const sx = Math.min(sw / VIEW, h / (VIEW * ky * f))
    return { docked, railW, cx, sx, sy: sx * ky }
  }

  const api = { cards, workersOut, cables, layout, fit, quietOf, stuckBots, RAIL_MIN }
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.OrbitRail = api
})(typeof window !== 'undefined' ? window : globalThis)
