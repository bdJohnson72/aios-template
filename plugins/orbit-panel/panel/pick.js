// Which body is under the pointer (2026-12-12). Pure: no DOM, so test/pick.test.ts runs it under node. orbit.js hands it the bodies
// as drawn (screen place, drawn radius, reach, kind rank, depth) and loads this as a classic script (window.OrbitPick).
//
// pick(cands, px, py, tilted) -> the winning candidate, or null
//   cands:  [{ x, y, r, reach, rank, z, ref }]  x, y and r in screen px; reach is how far from its centre it answers; rank orders kinds
//           (an agent dot beats a planet at the same distance); z is the depth from tilt.js (larger is nearer)
//   tilted: the view angle is above 0
// Top-down (not tilted): the nearest centre wins, an agent dot by a small margin (score = distance + 2 x rank), as before the view angle.
// Tilted: a body is passed over where a nearer body's drawn disc covers the pointer, since that nearer body is drawn over it. So the
// planet in front is picked, not the one behind it, even where the one behind has the closer centre.
;(function (root) {
  'use strict'

  function pick(cands, px, py, tilted) {
    let best = null
    let bestD = Infinity
    for (const c of cands) {
      const d = Math.hypot(c.x - px, c.y - py)
      if (d > c.reach) continue
      if (tilted && cands.some((o) => o !== c && o.z > c.z && Math.hypot(o.x - px, o.y - py) <= o.r)) continue // hidden here
      const score = d + c.rank * 2
      if (score < bestD) {
        best = c
        bestD = score
      }
    }
    return best
  }

  const api = { pick }
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.OrbitPick = api
})(typeof window !== 'undefined' ? window : globalThis)
