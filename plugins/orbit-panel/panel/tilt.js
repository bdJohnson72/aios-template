// The view angle (the `tilt` setting, 2026-12-12): how far the orbit plane is tipped away from a pure top-down view, like an orrery
// on a table seen from a chair. Pure: no DOM, no canvas, so test/tilt.test.ts runs it under node. orbit.js loads this as a classic
// script (window.OrbitTilt); node gets module.exports.
//
// project(x, y, a) -> { x, y, z }
//   x, y: a point on the plane, relative to the middle of the sky (y down, as on screen)
//   a:    the view angle in radians, 0 = top-down
//   y:    its height on screen, y * cos(a): an orbit becomes an ellipse that narrows as the angle grows
//   z:    its depth, y * sin(a): larger is nearer the viewer, so it draws later, over what is behind it
// Bodies stay round and the same size: only places on the plane are projected, never a radius. At a = 0 it returns y unchanged and
// z = 0, so the picture is exactly the top-down one.
;(function (root) {
  'use strict'

  const MAX_DEG = 65 // the slider's end; past this the orbits are too thin to read

  const project = (x, y, a) => ({ x, y: a ? y * Math.cos(a) : y, z: a ? y * Math.sin(a) : 0 })

  // degrees from the setting (anything else is 0) to radians, held to 0..MAX_DEG
  function radOf(deg) {
    const d = Number(deg)
    if (!Number.isFinite(d) || d <= 0) return 0
    return (Math.min(MAX_DEG, d) * Math.PI) / 180
  }

  const api = { project, radOf, MAX_DEG }
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.OrbitTilt = api
})(typeof window !== 'undefined' ? window : globalThis)
