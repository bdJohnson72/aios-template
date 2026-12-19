// The decide-now drawer (Orbit 1.3, concept 5 with one change picked 2026-12-18). Closed, it is a slim amber edge tab on the left of
// the sky (orbit.js). Open, the oldest wait is a full card and every other wait is a one-line row. A row's only button expands it into a
// full card: a choice is only ever made from a full card, never from a row. A card shows the bot, the item's title and its age, each
// question with its options as buttons (the recommended one starred), and a last line that says what a click does. A click on an option
// hands the choice to the bot (src/worker.ts choose: read again first, sent once) and never moves the person's focus (2026-12-19).
// Undo over ask: a click first shows "Handing «option» to <bot>… undo" for the grace window (orbit.js DECIDE_GRACE_MS), and only then
// sends; undo in the window sends nothing.
// The card's "Open chat ↗" is the only control in the drawer that navigates (orbit.bot.open).
// Plain DOM, no innerHTML: every text from a bot goes in as textContent.
;(function () {
  const AGE = (ms) => {
    const m = Math.max(0, Math.round(ms / 60000))
    if (m < 60) return m + 'm'
    const h = Math.round(m / 60)
    return h < 48 ? h + 'h' : Math.round(h / 24) + 'd'
  }
  const hhmm = (ms) => {
    const d = new Date(ms)
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')
  }
  function el(tag, cls, text, parent) {
    const n = document.createElement(tag)
    if (cls) n.className = cls
    if (text !== undefined && text !== null) n.textContent = text
    if (parent) parent.appendChild(n)
    return n
  }
  const oldestFirst = (items) => items.slice().sort((a, b) => (a.since || 0) - (b.since || 0) || String(a.key).localeCompare(String(b.key)))

  // One full card. busy: the key of a click in flight (its buttons are off until the worker answers); msg: what the last click said.
  function card(it, ui, act, readOnly, now) {
    const focus = !readOnly && ui.focus === it.key
    const c = el('article', 'dcard' + (focus ? ' focus' : ''))
    c.dataset.card = 'full'
    c.dataset.key = it.key
    if (focus) c.dataset.focus = '1'
    // in a round, the keys 1, 2, 3… pick on the focused card's first open question
    const isOpen = (qi) => !(it.sent && it.sent[String(qi)]) && !(ui.pending && ui.pending.has(it.key + '|' + qi)) && !(ui.handed && ui.handed.has(it.key + '|' + qi)) && !(ui.flying && ui.flying.has(it.key + '|' + qi))
    const keyQi = focus ? it.questions.findIndex((_, qi) => isOpen(qi)) : -1
    const head = el('div', 'dhead', null, c)
    el('i', 'ddot', null, head)
    el('b', 'dbot', it.bot, head)
    el('span', 'dtitle', '· ' + it.title, head)
    el('span', 'dage', AGE(now - (it.since || now)), head)
    if (!readOnly) {
      const go = el('button', 'dgo', 'Open chat ↗', head)
      go.type = 'button'
      go.title = "Open " + it.bot + "'s chat"
      go.dataset.act = 'open'
      go.dataset.key = it.key
      go.addEventListener('click', () => act.open(it))
    }
    const n = it.questions.length
    it.questions.forEach((q, qi) => {
      if (n > 1) el('div', 'dof', qi + 1 + ' of ' + n, c)
      el('p', 'dq', q.prompt, c)
      const sent = (it.sent && it.sent[String(qi)]) || (ui.handed && ui.handed.get(it.key + '|' + qi))
      const pend = !readOnly && ui.pending && ui.pending.get(it.key + '|' + qi)
      if (!readOnly) {
        const opts = el('div', 'dopts', null, c)
        q.options.forEach((o, oi) => {
          const b = el('button', 'dopt' + (oi === q.rec ? ' rec' : ''), (oi === q.rec ? '★ ' : '') + o, opts)
          b.type = 'button'
          b.dataset.act = 'choose'
          b.dataset.key = it.key
          b.dataset.qi = String(qi)
          b.disabled = !!sent || !!pend || ui.busy === it.key
          if (qi === keyQi && oi < 9) {
            b.dataset.n = String(oi + 1)
            b.title = 'Key ' + (oi + 1)
          }
          b.addEventListener('click', () => act.choose(it, qi, o))
        })
      } else {
        el('p', 'dro', q.options.map((o, oi) => (oi === q.rec ? '★ ' : '') + o).join('  ·  '), c)
      }
      if (sent) el('p', 'dsent', '✓ Handed «' + sent.label + '» to ' + it.bot + ' at ' + hhmm(sent.at), c)
      else if (pend) {
        // undo over ask: the grace window before the pick goes out
        const line = el('p', 'dpend', null, c)
        el('span', null, 'Handing «' + pend.label + '» to ' + it.bot + '… ', line)
        const u = el('button', 'dundo', 'undo', line)
        u.type = 'button'
        u.title = 'Take this choice back; nothing has been sent'
        u.dataset.act = 'undo'
        u.dataset.key = it.key
        u.dataset.qi = String(qi)
        u.addEventListener('click', () => act.undo(it, qi))
      }
    })
    const msg = (ui.msg && ui.msg[it.key]) || it.note
    if (msg) el('p', 'dnote', msg, c)
    const foot = readOnly ? 'Answer in Orca: this view only shows what waits' : '→ a click hands your choice to ' + it.bot + ' after 6 s (undo till then); you stay where you are'
    el('p', 'dfoot' + (readOnly ? '' : ' sends'), foot, c)
    return c
  }

  // One row: the bot, the question (or "2 questions · title"), and one button that expands the row into a card.
  function row(it, act, now) {
    const r = el('div', 'drow')
    r.dataset.card = 'row'
    r.dataset.key = it.key
    el('i', 'ddot', null, r)
    const t = el('div', 'drow-text', null, r)
    el('b', 'dbot', it.bot, t)
    el('span', 'drow-q', it.questions.length > 1 ? it.questions.length + ' questions · ' + it.title : (it.questions[0] && it.questions[0].prompt) || it.title, t)
    const b = el('button', 'dexpand', 'Open · ' + AGE(now - (it.since || now)), r)
    b.type = 'button'
    b.dataset.act = 'expand'
    b.dataset.key = it.key
    b.dataset.row = '1'
    b.addEventListener('click', () => act.expand(it))
    return r
  }

  // root: the drawer element. payload: snapshot.decide. ui: { expanded: Set of keys, busy, msg, pending: Map 'key|qi' -> { label },
  // handed: Map 'key|qi' -> { label, at } (sent, the snapshot not yet caught up), focus: the round's key, win: the small win line or null,
  // still: the sky is still (the win line does not rise) }. act: { close(), expand(it), choose(it, qi, label), undo(it, qi), open(it) }.
  function render(root, payload, ui, act, now) {
    const items = oldestFirst((payload && payload.items) || [])
    const readOnly = !!(payload && payload.readOnly)
    const kids = []
    const head = el('div', 'dtop')
    el('span', 'dtop-title', 'Decide now', head)
    el('span', 'dtop-n', items.length + ' waiting on you', head)
    const x = el('button', 'dclose', '◂', head)
    x.type = 'button'
    x.title = 'Close (D)'
    x.setAttribute('aria-label', 'Close the decide drawer')
    x.addEventListener('click', () => act.close())
    kids.push(head)
    // the small win at the end of a round: one quiet line, folded by orbit.js after a few seconds; it rises once unless the sky is still
    if (ui.win) kids.push(el('p', 'dwin' + (ui.still ? '' : ' rise'), ui.win))
    items.forEach((it, i) => kids.push(i === 0 || ui.expanded.has(it.key) || (!readOnly && ui.focus === it.key) ? card(it, ui, act, readOnly, now) : row(it, act, now)))
    if (!readOnly) kids.push(el('p', 'dkeys', '1 2 3 pick · → next · ← back · Esc close · 6 s to undo'))
    if (root.replaceChildren) root.replaceChildren(...kids)
    else {
      root.textContent = ''
      kids.forEach((k) => root.appendChild(k))
    }
  }

  window.OrbitDecide = { render, oldestFirst, AGE }
})()
