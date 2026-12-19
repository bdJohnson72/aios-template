// Vault Graph panel. Data comes only from the worker (graph.get / graph.changed); this file lays it out
// (layout.js) and draws it on one canvas. Wheel zooms at the pointer, drag pans, drag a dot to move it,
// hover shows the note and lights its links, click opens the note in Obsidian. The layout has no
// randomness, so the same vault settles into the same picture on every open; a rescan starts from the
// positions already on screen. (Saving positions was dropped: a panel message is capped below ~25 KB.)
'use strict'

const PALETTE = {
  concept: '#8b7cf6',
  entity: '#4fb3d9',
  source: '#5f6675',
  analysis: '#e8a33d',
  connection: '#59c28a',
  note: '#c9cbd3',
  unresolved: '#3a3d47',
  other: '#d9739b',
}
const LIGHT_OVERRIDES = { source: '#a3a8b4', note: '#5a5e6a', unresolved: '#d4d6dc' }
const MAIN_KINDS = ['concept', 'entity', 'analysis', 'connection', 'source', 'note', 'unresolved']
const LABEL_ZOOM = 1.1 // labels for every visible note past this zoom; hubs show earlier
const FRAME_BUDGET_MS = 12

const S = {
  graph: null,
  layout: null,
  kind: [], // per node: palette key
  adj: [], // per node: neighbour indexes
  hidden: new Set(),
  query: '',
  match: null, // Set of node indexes matching the search, or null
  hover: -1,
  scale: 1, tx: 0, ty: 0, // screen = world * scale + t
  w: 0, h: 0, dpr: 1,
  touched: false, // the person zoomed or panned: stop auto-fitting
  dirty: true,
  running: false,
  reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
  light: false,
  savedPos: {}, // id -> [x, y] from the last layout this session
}

const $ = (id) => document.getElementById(id)
const canvas = $('graph')
const ctx = canvas.getContext('2d')

function color(kind) {
  if (S.light && LIGHT_OVERRIDES[kind]) return LIGHT_OVERRIDES[kind]
  return PALETTE[kind] || PALETTE.other
}
const radius = (i) => 2.2 + Math.sqrt(S.graph.nodes[i].degree) * 1.5 // world units

function resize() {
  const r = canvas.getBoundingClientRect()
  S.dpr = window.devicePixelRatio || 1
  S.w = r.width; S.h = r.height
  canvas.width = Math.round(r.width * S.dpr); canvas.height = Math.round(r.height * S.dpr)
  if (!S.touched) fit()
  kick() // setting canvas.width wiped it: draw again even when the loop has stopped
}

function fit() {
  if (!S.layout || !S.graph.nodes.length) return
  const { x, y } = S.layout
  // fit the central 98% so a few far orphans do not shrink everything
  const xs = Array.from(x).sort((a, b) => a - b), ys = Array.from(y).sort((a, b) => a - b)
  const lo = Math.floor(xs.length * 0.01), hi = Math.ceil(xs.length * 0.99) - 1
  const minX = xs[lo], maxX = xs[hi], minY = ys[lo], maxY = ys[hi]
  const pad = 24
  S.scale = Math.min((S.w - pad * 2) / Math.max(maxX - minX, 1), (S.h - pad * 2) / Math.max(maxY - minY, 1))
  S.tx = S.w / 2 - ((minX + maxX) / 2) * S.scale
  S.ty = S.h / 2 - ((minY + maxY) / 2) * S.scale
  S.dirty = true
}

function visible(i) { return !S.hidden.has(S.kind[i]) }

function draw() {
  const g = S.graph
  ctx.setTransform(S.dpr, 0, 0, S.dpr, 0, 0)
  ctx.clearRect(0, 0, S.w, S.h)
  if (!g) return
  const { x, y } = S.layout
  const n = g.nodes.length
  const sx = (i) => x[i] * S.scale + S.tx, sy = (i) => y[i] * S.scale + S.ty
  const focus = S.hover >= 0 ? new Set([S.hover, ...S.adj[S.hover]]) : null
  const dimAll = !!(focus || S.match)
  const lit = (i) => (focus ? focus.has(i) : S.match ? S.match.has(i) : true)

  // edges: one path for the quiet ones, a second for the lit ones
  ctx.lineWidth = Math.max(0.4, Math.min(1.2, S.scale * 0.6))
  ctx.strokeStyle = S.light ? 'rgba(60,64,80,0.14)' : 'rgba(200,205,220,0.10)'
  if (dimAll) ctx.strokeStyle = S.light ? 'rgba(60,64,80,0.05)' : 'rgba(200,205,220,0.035)'
  ctx.beginPath()
  const litEdges = []
  for (const [a, b] of g.edges) {
    if (!visible(a) || !visible(b)) continue
    if (focus && (a === S.hover || b === S.hover)) { litEdges.push(a, b); continue }
    ctx.moveTo(sx(a), sy(a)); ctx.lineTo(sx(b), sy(b))
  }
  ctx.stroke()
  if (litEdges.length) {
    ctx.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--accent') || '#8b7cf6'
    ctx.lineWidth = Math.max(1, Math.min(2, S.scale))
    ctx.beginPath()
    for (let k = 0; k < litEdges.length; k += 2) { ctx.moveTo(sx(litEdges[k]), sy(litEdges[k])); ctx.lineTo(sx(litEdges[k + 1]), sy(litEdges[k + 1])) }
    ctx.stroke()
  }

  // nodes, batched by colour
  const byColor = new Map()
  for (let i = 0; i < n; i++) {
    if (!visible(i)) continue
    const px = sx(i), py = sy(i)
    const r = Math.max(1.2, radius(i) * S.scale)
    if (px < -r || py < -r || px > S.w + r || py > S.h + r) continue
    const key = color(S.kind[i]) + (dimAll && !lit(i) ? '|dim' : '')
    let list = byColor.get(key)
    if (!list) byColor.set(key, (list = []))
    list.push(px, py, r)
  }
  for (const [key, list] of byColor) {
    const [c, dim] = key.split('|')
    ctx.globalAlpha = dim ? 0.18 : 1
    ctx.fillStyle = c
    ctx.beginPath()
    for (let k = 0; k < list.length; k += 3) { ctx.moveTo(list[k] + list[k + 2], list[k + 1]); ctx.arc(list[k], list[k + 1], list[k + 2], 0, Math.PI * 2) }
    ctx.fill()
  }
  ctx.globalAlpha = 1

  // labels: hubs first, then everything once zoomed in; lit nodes always
  ctx.font = '13px ' + getComputedStyle(document.body).fontFamily
  ctx.textAlign = 'center'
  ctx.textBaseline = 'top'
  ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--fg-2') || '#a9abb5'
  ctx.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--bg') || '#16171b'
  ctx.lineWidth = 3.5
  ctx.lineJoin = 'round'
  const placed = []
  const order = []
  for (let i = 0; i < n; i++) if (visible(i)) order.push(i)
  order.sort((a, b) => (lit(b) - lit(a)) || g.nodes[b].degree - g.nodes[a].degree)
  let count = 0
  for (const i of order) {
    if (count > 400) break
    const isLit = dimAll && lit(i)
    const r = radius(i) * S.scale
    if (!isLit && S.scale * Math.sqrt(1 + g.nodes[i].degree) < LABEL_ZOOM * 3) continue
    if (dimAll && !lit(i)) continue
    const px = sx(i), py = sy(i) + Math.max(1.2, r) + 2
    if (px < 0 || py < 0 || px > S.w || py > S.h) continue
    const label = g.nodes[i].label.length > 32 ? g.nodes[i].label.slice(0, 31) + '…' : g.nodes[i].label
    const tw = ctx.measureText(label).width
    const box = [px - tw / 2 - 2, py - 1, px + tw / 2 + 2, py + 15]
    if (placed.some((p) => box[0] < p[2] && box[2] > p[0] && box[1] < p[3] && box[3] > p[1])) continue
    placed.push(box)
    ctx.strokeText(label, px, py) // halo in the background colour so labels read over dots and lines
    ctx.fillText(label, px, py)
    count++
  }
}

function frame() {
  if (!S.layout) { S.running = false; return } // no graph yet: apply() kicks again
  if (!S.layout.settled()) {
    const t0 = performance.now()
    do S.layout.tick()
    while (!S.layout.settled() && performance.now() - t0 < FRAME_BUDGET_MS)
    if (!S.touched) fit()
    S.dirty = true
  }
  if (S.dirty && (!S.reduced || S.layout.settled())) { draw(); S.dirty = false }
  if (!S.layout.settled() || S.dirty) setTimeout(frame, 16) // a timer, not rAF: rAF stops in a hidden window and the layout would never settle
  else S.running = false
}
function kick() {
  S.dirty = true
  if (!S.running) { S.running = true; setTimeout(frame, 0) }
}

/** The worker sends columns (src/vault.ts toWire); rebuild the node objects the drawing uses. */
function fromWire(w) {
  const nodes = w.ids.map((id, i) => {
    const ghost = id.startsWith('ghost:')
    const path = ghost ? id.slice(6) : id
    const label = path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '')
    return { id, label, kind: w.kinds[w.kind[i]], ghost, degree: 0 }
  })
  const edges = []
  for (let k = 0; k + 1 < w.edges.length; k += 2) {
    const a = w.edges[k], b = w.edges[k + 1]
    edges.push([a, b]); nodes[a].degree++; nodes[b].degree++
  }
  return { nodes, edges, notes: w.notes, ghosts: w.ghosts, at: w.at, root: w.root, filter: w.filter, truncated: w.truncated }
}

function apply(wire) {
  const snap = fromWire(wire)
  // a rescan starts from where every note already sits, so the graph does not reshuffle
  if (S.graph && S.layout) {
    S.graph.nodes.forEach((nd, i) => { S.savedPos[nd.id] = [S.layout.x[i], S.layout.y[i]] })
  }
  S.graph = snap
  const n = snap.nodes.length
  const counts = {}
  for (const nd of snap.nodes) counts[nd.kind] = (counts[nd.kind] || 0) + 1
  S.kind = snap.nodes.map((nd) => (MAIN_KINDS.includes(nd.kind) || counts[nd.kind] >= 15 ? nd.kind : 'other'))
  S.adj = Array.from({ length: n }, () => [])
  for (const [a, b] of snap.edges) { S.adj[a].push(b); S.adj[b].push(a) }
  const seed = snap.nodes.map((nd) => S.savedPos[nd.id] || null)
  S.layout = VaultLayout.createLayout(n, snap.edges, { seed })
  S.hover = -1
  renderLegend()
  applySearch()
  status()
  if (!S.touched) fit()
  kick()
}

function renderLegend() {
  const counts = {}
  S.kind.forEach((k) => { counts[k] = (counts[k] || 0) + 1 })
  const kinds = Object.keys(counts).sort((a, b) => (MAIN_KINDS.indexOf(a) + 1 || 50) - (MAIN_KINDS.indexOf(b) + 1 || 50) || counts[b] - counts[a])
  const el = $('legend')
  el.textContent = ''
  for (const k of kinds) {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = S.hidden.has(k) ? 'off' : ''
    b.setAttribute('aria-pressed', String(!S.hidden.has(k)))
    b.title = `${S.hidden.has(k) ? 'Show' : 'Hide'} ${k} notes`
    const dot = document.createElement('i')
    dot.style.background = color(k)
    b.append(dot, `${k} ${counts[k]}`)
    b.onclick = () => {
      S.hidden.has(k) ? S.hidden.delete(k) : S.hidden.add(k)
      orca.storage.set('hidden', [...S.hidden]).catch(() => {})
      renderLegend()
      kick()
    }
    el.append(b)
  }
}

function status(extra) {
  const g = S.graph
  if (!g) return
  const age = Math.round((Date.now() - g.at) / 60000)
  const parts = [`${g.notes} notes`, `${g.edges.length} links`]
  if (g.ghosts) parts.push(`${g.ghosts} unresolved`)
  if (S.match) parts.unshift(`${S.match.size} match`)
  parts.push(age < 1 ? 'scanned just now' : `scanned ${age} min ago`)
  if (g.truncated) parts.push('vault truncated')
  $('status').textContent = extra || parts.join(' · ')
  $('status').title = `${g.root}${g.filter ? ` · filter: ${g.filter}` : ''}`
}

function applySearch() {
  const q = S.query.trim().toLowerCase()
  S.match = null
  if (q && S.graph) {
    S.match = new Set()
    S.graph.nodes.forEach((nd, i) => { if (nd.label.toLowerCase().includes(q) || nd.id.toLowerCase().includes(q)) S.match.add(i) })
  }
  status()
  kick()
}

function centreOn(i) {
  const target = Math.max(S.scale, 1.6)
  S.scale = target
  S.tx = S.w / 2 - S.layout.x[i] * S.scale
  S.ty = S.h / 2 - S.layout.y[i] * S.scale
  S.touched = true
  kick()
}

// ---- pointer ----
function hit(mx, my) {
  if (!S.layout) return -1
  const wx = (mx - S.tx) / S.scale, wy = (my - S.ty) / S.scale
  let best = -1, bestD = Infinity
  const slack = 4 / S.scale
  for (let i = 0; i < S.graph.nodes.length; i++) {
    if (!visible(i)) continue
    const dx = S.layout.x[i] - wx, dy = S.layout.y[i] - wy
    const r = Math.max(radius(i), 1.2 / S.scale) + slack
    const d = dx * dx + dy * dy
    if (d < r * r && d < bestD) { best = i; bestD = d }
  }
  return best
}

function showCard(i, mx, my) {
  const card = $('card')
  if (i < 0) { card.hidden = true; return }
  const nd = S.graph.nodes[i]
  card.textContent = ''
  const t = document.createElement('div'); t.className = 't'; t.textContent = nd.label
  const m = document.createElement('div'); m.className = 'm'
  m.textContent = nd.ghost ? 'unresolved link: no note yet' : `${nd.kind} · ${nd.degree} link${nd.degree === 1 ? '' : 's'} · ${nd.id}`
  card.append(t, m)
  card.hidden = false
  const cw = card.offsetWidth, ch = card.offsetHeight
  card.style.left = Math.min(Math.max(4, mx + 12), S.w - cw - 4) + 'px'
  card.style.top = (my + 14 + ch > S.h ? my - ch - 10 : my + 14) + 'px'
}

let drag = null // { kind: 'pan' | 'node', i, x0, y0, tx0, ty0, moved }
canvas.addEventListener('pointerdown', (e) => {
  const r = canvas.getBoundingClientRect()
  const mx = e.clientX - r.left, my = e.clientY - r.top
  const i = hit(mx, my)
  drag = { kind: i >= 0 ? 'node' : 'pan', i, x0: mx, y0: my, tx0: S.tx, ty0: S.ty, moved: false }
  canvas.setPointerCapture(e.pointerId)
  canvas.classList.add('dragging')
})
canvas.addEventListener('pointermove', (e) => {
  const r = canvas.getBoundingClientRect()
  const mx = e.clientX - r.left, my = e.clientY - r.top
  if (drag) {
    if (Math.abs(mx - drag.x0) + Math.abs(my - drag.y0) > 3) drag.moved = true
    if (!drag.moved) return
    if (drag.kind === 'pan') { S.tx = drag.tx0 + mx - drag.x0; S.ty = drag.ty0 + my - drag.y0; S.touched = true }
    else { S.layout.fix(drag.i, (mx - S.tx) / S.scale, (my - S.ty) / S.scale); S.layout.reheat(0.08); S.touched = true }
    showCard(-1)
    kick()
    return
  }
  const i = hit(mx, my)
  canvas.classList.toggle('over-node', i >= 0 && !S.graph.nodes[i].ghost)
  if (i !== S.hover) { S.hover = i; kick() }
  showCard(i, mx, my)
})
canvas.addEventListener('pointerup', async (e) => {
  const d = drag
  drag = null
  canvas.classList.remove('dragging')
  if (!d) return
  if (d.kind === 'node') S.layout.unfix()
  if (d.moved || d.kind !== 'node') return
  const nd = S.graph.nodes[d.i]
  if (nd.ghost) { status(`"${nd.label}" has no note yet`); return }
  status(`opening ${nd.label} in Obsidian…`)
  try {
    const res = await orca.plugin.request('graph.open', { id: nd.id })
    status(res && res.opened ? `opened ${nd.label}` : `could not open ${nd.label}: ${(res && res.reason) || 'unknown'}`)
  } catch (err) {
    status(`could not open ${nd.label}: ${err && err.message}`)
  }
  setTimeout(() => status(), 4000)
})
canvas.addEventListener('pointerleave', () => { if (!drag && S.hover >= 0) { S.hover = -1; showCard(-1); kick() } })
canvas.addEventListener('wheel', (e) => {
  e.preventDefault()
  const r = canvas.getBoundingClientRect()
  const mx = e.clientX - r.left, my = e.clientY - r.top
  const k = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015))
  const ns = Math.min(40, Math.max(0.005, S.scale * k))
  S.tx = mx - ((mx - S.tx) * ns) / S.scale
  S.ty = my - ((my - S.ty) * ns) / S.scale
  S.scale = ns
  S.touched = true
  kick()
}, { passive: false })

$('search').addEventListener('input', (e) => { S.query = e.target.value; applySearch() })
$('search').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.target.value = ''; S.query = ''; applySearch() }
  if (e.key === 'Enter' && S.match && S.match.size) {
    const best = [...S.match].sort((a, b) => S.graph.nodes[b].degree - S.graph.nodes[a].degree)[0]
    centreOn(best)
  }
})
$('fit').onclick = () => { S.touched = false; fit(); kick() }
$('refresh').onclick = async () => {
  status('rescanning…')
  try { apply(await orca.plugin.request('graph.get', { force: true })) } catch (err) { status(`rescan failed: ${err && err.message}`) }
}

new ResizeObserver(resize).observe(canvas)
matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', (e) => { S.reduced = e.matches; kick() })
function readTheme() {
  S.light = document.documentElement.classList.contains('light')
  renderLegend()
  kick()
}
orca.on('theme', readTheme)
orca.plugin.on('graph.changed', async () => {
  try { apply(await orca.plugin.request('graph.get', {})) } catch (err) { status(`refresh failed: ${err && err.message}`) }
})
setInterval(() => status(), 60 * 1000)

;(async () => {
  S.light = document.documentElement.classList.contains('light')
  resize()
  status()
  $('status').textContent = 'reading the vault…'
  try {
    const hidden = await orca.storage.get('hidden')
    S.hidden = new Set(Array.isArray(hidden) ? hidden : [])
  } catch { /* first run */ }
  try {
    apply(await orca.plugin.request('graph.get', {}))
  } catch (err) {
    $('status').textContent = `could not read the vault: ${err && err.message}`
  }
})()
