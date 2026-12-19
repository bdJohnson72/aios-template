// Since you left, the away card (Designer's since-1, picked 2026-12-19), the panel's pure half: no DOM, so test/away-panel.test.ts runs it
// under node through the real panel. The worker sends the card (src/away.ts: the absence and one line per kind of change); this adds the
// "N stuck" line from the stuck workers the panel already knows (rail.js stuckBots) and takes a stuck worker out of every other line, so it
// is listed once, then words each line and the folded one.
;(function (root) {
  'use strict'

  // stuck: [{ id, bot, label }] (rail.js stuckBots). Lines that lose every key are left out; the stuck line comes last.
  function withStuck(card, ws) {
    const list = ws || []
    const stuck = new Set(list.map((w) => 'w:' + w.id))
    const out = []
    for (const l of (card && card.lines) || []) {
      const keys = l.keys.filter((k) => !stuck.has(k))
      const labels = l.labels.filter((_, i) => keys.includes(l.keys[i]))
      if (keys.length) out.push({ kind: l.kind, n: keys.length, keys, filters: l.filters, labels })
    }
    if (list.length) out.push({ kind: 'stuck', n: list.length, keys: [...stuck], filters: [...new Set(list.map((w) => 'bot:' + w.bot))], labels: list.map((w) => w.label) })
    return out
  }

  const WHAT = { finished: ['finished', 'finished'], failed: ['failed', 'failed'], waits: ['new wait', 'new waits'], idle: ['went idle', 'went idle'], stuck: ['stuck', 'stuck'] }
  const SHORT = { finished: 'done', failed: 'failed', waits: null, idle: 'idle', stuck: 'stuck' }
  // " finished", " new waits": the words after a line's count
  const what = (l) => ' ' + (WHAT[l.kind] || [l.kind, l.kind])[l.n === 1 ? 0 : 1]
  const hm = (ms) => {
    const d = new Date(ms)
    return d.getHours() + ':' + String(d.getMinutes()).padStart(2, '0')
  }
  // "2h 14m", "45m"
  function span(ms) {
    const m = Math.max(0, Math.round(ms / 60000))
    return m < 60 ? m + 'm' : Math.floor(m / 60) + 'h ' + (m % 60) + 'm'
  }
  // the folded line's parts: "Since 9:41", "3 done", "1 failed", "2 new waits", "2 idle", "1 stuck"
  function foldParts(lines, from) {
    return ['Since ' + hm(from), ...lines.map((l) => ({ kind: l.kind, text: l.n + (SHORT[l.kind] ? ' ' + SHORT[l.kind] : what(l)) }))]
  }

  const api = { withStuck, what, span, foldParts }
  if (typeof module === 'object' && module.exports) module.exports = api
  else root.OrbitAway = api
})(typeof window !== 'undefined' ? window : globalThis)
