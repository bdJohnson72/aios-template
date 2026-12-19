// Force layout for the vault graph: link springs, Barnes-Hut many-body repulsion, a pull to the centre.
// A classic browser script that also exports for node (test/layout.test.ts). Forces are scaled from
// Obsidian's own graph.json defaults; positions are kept between refreshes so the graph does not jump.
'use strict'
;(function (root) {
  const THETA2 = 0.81 // Barnes-Hut opening angle squared (0.9^2)

  function createLayout(n, edges, opts) {
    const o = Object.assign({ linkDistance: 30, linkStrength: 0.6, repel: 15, center: 0.05, seed: null }, opts || {})
    const x = new Float64Array(n), y = new Float64Array(n), vx = new Float64Array(n), vy = new Float64Array(n)
    const deg = new Float64Array(n)
    for (const [a, b] of edges) { deg[a]++; deg[b]++ }
    // golden-angle spiral start (deterministic), or the saved position when there is one
    for (let i = 0; i < n; i++) {
      const s = o.seed && o.seed[i]
      if (s) { x[i] = s[0]; y[i] = s[1]; continue }
      const r = 10 * Math.sqrt(i + 0.5), a = i * 2.399963
      x[i] = r * Math.cos(a); y[i] = r * Math.sin(a)
    }
    let fixed = -1 // the node being dragged: held where the pointer puts it
    let alpha = o.seed && o.seed.some(Boolean) ? 0.3 : 1

    // quadtree as flat arrays, rebuilt each tick
    let qx, qy, qm, qcx, qcy, qsize, qchild, qleaf, qcount
    function buildTree() {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
      for (let i = 0; i < n; i++) {
        if (x[i] < minX) minX = x[i]; if (x[i] > maxX) maxX = x[i]
        if (y[i] < minY) minY = y[i]; if (y[i] > maxY) maxY = y[i]
      }
      const size = Math.max(maxX - minX, maxY - minY, 1) + 1
      const cap = 4 * n + 8
      if (!qx || qx.length < cap) {
        qx = new Float64Array(cap); qy = new Float64Array(cap); qm = new Float64Array(cap)
        qcx = new Float64Array(cap); qcy = new Float64Array(cap); qsize = new Float64Array(cap)
        qchild = new Int32Array(cap * 4); qleaf = new Int32Array(cap)
      }
      qcount = 1
      qcx[0] = minX + size / 2; qcy[0] = minY + size / 2; qsize[0] = size
      qm[0] = 0; qx[0] = 0; qy[0] = 0; qleaf[0] = -1; qchild.fill(-1, 0, 4)
      for (let i = 0; i < n; i++) insert(0, i, 0)
      for (let q = qcount - 1; q >= 0; q--) if (qm[q] > 0) { qx[q] /= qm[q]; qy[q] /= qm[q] }
    }
    function quad(q, i) { return (x[i] >= qcx[q] ? 1 : 0) + (y[i] >= qcy[q] ? 2 : 0) }
    function child(q, k) {
      let c = qchild[q * 4 + k]
      if (c >= 0) return c
      if (qcount >= qm.length) return -1
      c = qcount++
      const h = qsize[q] / 4
      qcx[c] = qcx[q] + (k & 1 ? h : -h); qcy[c] = qcy[q] + (k & 2 ? h : -h); qsize[c] = qsize[q] / 2
      qm[c] = 0; qx[c] = 0; qy[c] = 0; qleaf[c] = -1; qchild.fill(-1, c * 4, c * 4 + 4)
      qchild[q * 4 + k] = c
      return c
    }
    function insert(q, i, depth) {
      // every node on the path accumulates mass * position (divided out after the build)
      qm[q] += 1; qx[q] += x[i]; qy[q] += y[i]
      const isEmptyLeaf = qm[q] === 1
      if (isEmptyLeaf) { qleaf[q] = i; return }
      if (depth > 40) return // co-located points: keep as one bucket
      const prev = qleaf[q]
      if (prev >= 0) {
        qleaf[q] = -2 // now internal
        const cp = child(q, quad(q, prev)); if (cp >= 0) insert(cp, prev, depth + 1)
      }
      const c = child(q, quad(q, i)); if (c >= 0) insert(c, i, depth + 1)
    }

    function repel(i, k) {
      const stack = [0]
      while (stack.length) {
        const q = stack.pop()
        if (qm[q] === 0) continue
        let dx = qx[q] - x[i], dy = qy[q] - y[i]
        let d2 = dx * dx + dy * dy
        const s = qsize[q]
          if (qleaf[q] === i && qm[q] === 1) continue
        if (qleaf[q] >= 0 || (s * s) / (d2 || 1e-9) < THETA2) {
          if (d2 < 1) { dx = (i % 7) - 3 || 1; dy = (i % 5) - 2 || 1; d2 = dx * dx + dy * dy }
          const m = qleaf[q] === i ? qm[q] - 1 : qm[q]
          const f = (k * m) / d2
          vx[i] -= dx * f; vy[i] -= dy * f
          continue
        }
        for (let c = 0; c < 4; c++) { const ch = qchild[q * 4 + c]; if (ch >= 0) stack.push(ch) }
      }
    }

    function tick() {
      if (n === 0) return 0
      const k = o.repel * alpha
      buildTree()
      for (let i = 0; i < n; i++) repel(i, k)
      for (const [a, b] of edges) {
        let dx = x[b] + vx[b] - x[a] - vx[a], dy = y[b] + vy[b] - y[a] - vy[a]
        const l = Math.sqrt(dx * dx + dy * dy) || 1
        // springs on hub nodes are weaker so hubs do not collapse their neighbours (d3's default bias)
        const str = o.linkStrength / Math.min(deg[a], deg[b])
        const f = ((l - o.linkDistance) / l) * alpha * str
        dx *= f; dy *= f
        const bias = deg[a] / (deg[a] + deg[b])
        vx[b] -= dx * bias; vy[b] -= dy * bias
        vx[a] += dx * (1 - bias); vy[a] += dy * (1 - bias)
      }
      for (let i = 0; i < n; i++) {
        if (i === fixed) { vx[i] = 0; vy[i] = 0; continue }
        vx[i] -= x[i] * o.center * alpha; vy[i] -= y[i] * o.center * alpha
        vx[i] *= 0.6; vy[i] *= 0.6 // velocity decay
        x[i] += vx[i]; y[i] += vy[i]
      }
      alpha += (0 - alpha) * 0.0228 // d3's decay: about 300 ticks to settle
      return alpha
    }
    return {
      x, y, tick,
      get alpha() { return alpha },
      reheat(a) { alpha = Math.max(alpha, a == null ? 0.3 : a) },
      settled() { return alpha < 0.005 },
      fix(i, px, py) { fixed = i; x[i] = px; y[i] = py; vx[i] = 0; vy[i] = 0 },
      unfix() { fixed = -1 },
    }
  }

  const api = { createLayout }
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.VaultLayout = api
})(typeof window !== 'undefined' ? window : globalThis)
