// The `orca` object an Orca plugin panel expects, for a panel run outside Orca in the AIOS shell (aios_panels.py serves the panel's own
// files in place and puts this script before them). One shim for both panels: data-plugin on this <script> says which.
//
//   orca.plugin.request(name, input)  GET /api/panel/<plugin>/<name>?input=<json>, read-only. A read-only refusal becomes what that panel
//                                     shows: a reply with its message where the panel prints r.message, else a rejected promise (the
//                                     panel prints "Could not save: ..." or "Could not focus the pane: ..."), never a silent success.
//                                     graph.open: the server names an obsidian:// URI for a note in the graph; this opens it from the click.
//   orca.plugin.on(event, fn)         polling, at the mod's own cadence: graph.changed every 2 min (the worker's RESCAN_MS, fired only when
//                                     the graph's signature changes), orbit.snapshot every 15 s (its BOT_STATE_MS, fired only on a change).
//                                     Every other event (tray, settings, clock, motion, decisions) is driven from inside Orca: never fired.
//   orca.storage.get/set(key)         localStorage under aios:<plugin>:<key>, so each panel keeps its own (Vault Graph's hidden types)
//   orca.on('theme', fn)              the shell is dark, always: <html class="dark">, Vault Graph gets the shell's night-sky tokens, and
//                                     both panels' DOM words get the shell's 16/20 px floor (a CSS override here; no panel file changes)
//
// While its tab is not shown the panel's requestAnimationFrame callbacks wait (the shell says so); Orbit stops drawing unseen.
// Keys 1-9 and the arrows switch the shell's tabs; inside the panel's frame they would never reach the shell, so a key not typed into a
// field goes to the parent (same origin only).
;(function () {
  'use strict'
  const me = document.currentScript
  const PLUGIN = (me && me.dataset.plugin) || ''
  const POLL = { 'graph.changed': 120 * 1000, 'orbit.snapshot': 15 * 1000 }
  // the requests whose read-only answer the panel prints from r.message (orbit.js pinCard, answerClick); the rest must reject
  const SHOWS_MESSAGE = new Set(['orbit.bot.open', 'orbit.answer'])

  document.documentElement.classList.add('dark')
  document.documentElement.classList.remove('light')
  // The shell's density floor (aios/index.html --f: 16 px at 1920 wide, 20 px at 2560) for the panel's own words: a side pane's 13 px is
  // too small across a desk. Only DOM text: what the panel draws on its canvas (planet and note labels) stays the panel's.
  const F = 'max(16px,calc(4px + .625vw))'
  const LOOK = {
    'orbit-panel': `header,.title,.status,.back,.tray-btn,footer{font-size:${F}!important}header{min-height:calc(${F}*2)}` +
      `.card{font-size:${F}!important;max-width:calc(${F}*24)!important}.card h3{font-size:calc(${F}*1.1)!important}.card dd,.card .note,.card ul.subs li{font-size:calc(${F}*.95)!important}`,
    'vault-graph': 'html.dark,:root{--bg:#05070d;--bg-2:#0f1424;--fg-1:#e9eef8;--fg-2:#98a4bd;--fg-3:#7a86a0;--line:rgba(150,180,255,.2);--accent:#7fdcff}' +
      `#search,header button,.legend button,.status,.card .m{font-size:${F}!important}.card .t{font-size:calc(${F}*1.1)!important}.card{max-width:calc(${F}*24)!important}` +
      `.legend i{width:calc(${F}*.6);height:calc(${F}*.6)}header{padding:calc(${F}*.5)}footer{padding:calc(${F}*.3) calc(${F}*.5) calc(${F}*.6)}`
  }
  if (LOOK[PLUGIN]) {
    const st = document.createElement('style')
    st.textContent = LOOK[PLUGIN]
    document.head.appendChild(st)
  }

  async function call(name, input) {
    const q = input === undefined || input === null ? '' : '?input=' + encodeURIComponent(JSON.stringify(input))
    const r = await fetch('/api/panel/' + encodeURIComponent(PLUGIN) + '/' + encodeURIComponent(name) + q, { cache: 'no-store' })
    let d = null
    try { d = await r.json() } catch (e) { /* not JSON */ }
    if (!r.ok || !d) {
      const err = new Error((d && d.error) || 'HTTP ' + r.status)
      err.code = 'aios_' + r.status
      throw err
    }
    return d
  }

  function openUri(uri) {   // obsidian:// only: the browser hands it to Obsidian, which opens the note
    if (!/^obsidian:\/\/open\?/.test(uri)) return false
    const a = document.createElement('a')
    a.href = uri
    a.rel = 'noopener'
    document.body.appendChild(a)
    a.click()
    a.remove()
    return true
  }

  async function request(name, input) {
    const d = await call(name, input)
    if (d.ok) {
      const res = d.result
      if (name === 'graph.open' && res && res.uri) {
        return openUri(res.uri) ? { opened: true } : { opened: false, reason: 'not an Obsidian link' }
      }
      return res
    }
    if (d.read_only) {
      if (SHOWS_MESSAGE.has(name)) return { ok: false, message: d.message }
      throw new Error(d.message)
    }
    throw new Error(d.message || d.error || 'no answer')
  }

  const pollers = {}
  function on(event, fn) {
    const ms = POLL[event]
    if (!ms || pollers[event]) { if (pollers[event]) pollers[event].fns.push(fn); return () => {} }
    const p = (pollers[event] = { fns: [fn], last: null })
    const tick = async () => {
      if (document.hidden) return
      try {
        if (event === 'graph.changed') {
          const s = await request('graph.sig', {})
          if (p.last !== null && s.sig !== p.last) p.fns.forEach((f) => f({ at: s.at }))
          p.last = s.sig
        } else {
          const snap = await request('orbit.snapshot', {})
          const sig = JSON.stringify(Object.assign({}, snap, { at: 0 }))
          if (p.last !== null && sig !== p.last) p.fns.forEach((f) => f(snap))
          p.last = sig
        }
      } catch (e) { /* the panel's own reads report trouble; a failed poll waits for the next */ }
    }
    tick()
    setInterval(tick, ms)
    return () => {}
  }

  const key = (k) => 'aios:' + PLUGIN + ':' + k
  const storage = {
    async get(k) { try { const v = localStorage.getItem(key(k)); return v === null ? null : JSON.parse(v) } catch (e) { return null } },
    async set(k, v) { localStorage.setItem(key(k), JSON.stringify(v === undefined ? null : v)) }
  }

  window.orca = Object.freeze({
    plugin: Object.freeze({ request, on }),
    storage: Object.freeze(storage),
    on(event, fn) { if (event === 'theme') setTimeout(() => fn({ theme: 'dark' }), 0); return () => {} }
  })

  // A tab the shell is not showing: hold the panel's animation frames until it shows again (the shell posts {aiosShown}). Chromium keeps
  // running requestAnimationFrame in a hidden same-origin frame, even display:none, so Orbit would draw its sky all day unseen.
  let shown = true
  const held = []
  const raf0 = window.requestAnimationFrame.bind(window)
  window.requestAnimationFrame = (cb) => (shown ? raf0(cb) : (held.push(cb), 1e9 + held.length))   // a truthy id, as the panel expects
  addEventListener('message', (e) => {
    if (e.origin !== location.origin || e.source !== window.parent || !e.data || typeof e.data.aiosShown !== 'boolean') return
    shown = e.data.aiosShown
    if (shown) held.splice(0).forEach((cb) => raf0(cb))
  })

  addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || window.parent === window) return
    const t = e.target
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return
    if (!/^[1-9]$/.test(e.key) && e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    window.parent.postMessage({ aiosKey: e.key }, location.origin)
    e.preventDefault()
  })
})()
