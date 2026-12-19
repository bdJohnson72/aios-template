// The quiet scoreboard (Orbit 1.3): who is working, who waits on the person, who failed, from the snapshot alone. Pure, so the panel
// tests run it under node. orbit.js draws it right-aligned in the header and filters the sky with `only`.
;(function (root) {
  const label = (a) => a.title || a.task || a.agent || 'agent'
  const agentsOf = (snap) => [
    ...(snap.sunAgent ? [snap.sunAgent] : []),
    ...(snap.inner || []).flatMap((m) => m.agents),
    ...(snap.planets || []).flatMap((p) => p.moons.flatMap((m) => m.agents.map((a) => ({ a, where: p.name }))).map((x) => Object.assign({}, x.a, { _where: x.where })))
  ]
  // { working, waiting, failing }: each a list of { key, label } (agents by their key, bots as 'bot:<id>').
  function who(snap) {
    const out = { working: [], waiting: [], failing: [] }
    for (const a of agentsOf(snap)) {
      const row = { key: a.key, label: label(a) + (a._where ? ' · ' + a._where : '') }
      if (a.state === 'working') out.working.push(row)
      else if (a.state === 'blocked' || a.state === 'waiting') out.waiting.push(row)
      else if (a.state === 'done' && a.outcome === 'failure') out.failing.push(row)
    }
    for (const b of snap.bots || []) {
      const row = { key: 'bot:' + b.id, label: b.name + ' (bot)' }
      if (b.state === 'working') out.working.push(row)
      else if (b.state === 'needs-you') out.waiting.push(row)
    }
    return out
  }
  // The snapshot with only the agents and bots in `keys`; planets stay, so the sky keeps its shape.
  function only(snap, keys) {
    const keep = (ms) => ms.map((m) => Object.assign({}, m, { agents: m.agents.filter((a) => keys.has(a.key)) }))
    return Object.assign({}, snap, {
      inner: keep(snap.inner || []),
      planets: (snap.planets || []).map((p) => Object.assign({}, p, { moons: keep(p.moons) })),
      // a bot's workers ('w:<id>', the away card): when any of its own are named, only those stay in the rail
      bots: (snap.bots || []).filter((b) => keys.has('bot:' + b.id)).map((b) => {
        const named = (b.astronauts || []).filter((a) => keys.has('w:' + a.id))
        return named.length ? Object.assign({}, b, { astronauts: named }) : b
      })
    })
  }
  const api = { who, only }
  if (typeof module === 'object' && module.exports) module.exports = api
  else root.OrbitScore = api
})(typeof window !== 'undefined' ? window : globalThis)
