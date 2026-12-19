// One dot = one agent (D21, 2026-12-11). Pure planning for one system (the sun's, or one planet's): no DOM, no canvas, so
// test/system.test.ts can run it under node. orbit.js loads this as a classic script (window.OrbitSystem); node gets module.exports.
//
// The rule:
//   1. Only agents are dots. A worktree is never a body.
//   2. One worktree with agents: its agents orbit the planet (or the sun) directly. No ring.
//   3. Two or more worktrees with agents: each worktree is a faint ring around the planet, and its agents sit on its ring.
//      The branch / worktree name shows on hover of the ring or of an agent, never as a dot or a label.
//   4. A worktree with no agent draws nothing (no empty ring). A planet with no agent at all gets no dot and no ring;
//      the caller draws it live-but-quiet.
//
// planSystem(moons, base) -> { dots, rings, outerR }
//   moons: [{ id, name, branch, agents: [{ key, ... }] }]   (the snapshot's OrbitMoon shape)
//   base:  radius of the planet or the sun, in world units
//   dots:  one per agent: { key, agent, moonId, worktree, branch, ring: ringId | null, orbitR, slot, n }   slot/n = place on its ring, evenly spaced
//   rings: one per worktree, only when 2+ worktrees have agents: { id, moonId, name, branch, orbitR, agents }
//   outerR: radius of the outermost thing in this system (0 when it has no dots)
;(function (root) {
  'use strict'

  const FIRST = 8 // gap from the body's edge to the first ring or orbit
  const RING_STEP = 6.5 // gap between worktree rings
  const ROW = 8 // agents on one orbit before the next one out starts (the single-worktree case only)
  const ROW_STEP = 5.5

  function planSystem(moons, base) {
    const live = (moons || []).filter((m) => m.agents && m.agents.length > 0)
    const dots = []
    const rings = []
    if (live.length === 0) return { dots, rings, outerR: 0 }

    if (live.length === 1) {
      const m = live[0]
      const rows = Math.ceil(m.agents.length / ROW)
      m.agents.forEach((a, i) => {
        const row = Math.floor(i / ROW)
        const n = Math.min(ROW, m.agents.length - row * ROW)
        dots.push({ key: a.key, agent: a, moonId: m.id, worktree: m.name, branch: m.branch, ring: null, orbitR: base + FIRST + row * ROW_STEP, slot: i - row * ROW, n })
      })
      return { dots, rings, outerR: base + FIRST + (rows - 1) * ROW_STEP }
    }

    live.forEach((m, j) => {
      const r = base + FIRST + j * RING_STEP
      const id = 'r:' + m.id
      rings.push({ id, moonId: m.id, name: m.name, branch: m.branch, orbitR: r, agents: m.agents.length })
      m.agents.forEach((a, i) => dots.push({ key: a.key, agent: a, moonId: m.id, worktree: m.name, branch: m.branch, ring: id, orbitR: r, slot: i, n: m.agents.length }))
    })
    return { dots, rings, outerR: base + FIRST + (live.length - 1) * RING_STEP }
  }

  const api = { planSystem }
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.OrbitSystem = api
})(typeof window !== 'undefined' ? window : globalThis)
