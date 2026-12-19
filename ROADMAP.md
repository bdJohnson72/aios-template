# Roadmap

Where the AIOS is going. The design goal behind every item: **a workday that is fun, effortless, creative and awesome while delivering maximum value.**

## Done

- **One shell, one command.** `python3 aios.py` serves a full-screen tab bar on 127.0.0.1, configured from one file (`aios.ini`), with no dependencies outside the Python that ships with macOS.
- **Demo mode.** Made-up projects, bots, notes and jobs, so the shell runs anywhere, and the tests and screenshots never touch real data.
- **Needs you on Orca bot items.** Every bot item waiting on you, oldest first, with the recommended option first, read-only.
- **Orbit and Vault Graph in the browser.** The Orca plugins' own panels run unchanged through a small `orca` shim, with Python ports of their workers.
- **Jobs.** launchd jobs with schedule, last exit, next run, and failures sorted to the top.
- **Read-only and local.** No write routes, a Host-header check against DNS rebinding, and no third-party requests.

## Next

1. **Event log.** An append-only log of events, one JSON line each, every one tagged with a shared work-item id (the same id whether the event came from a bot, a worker, a job or you). Every view becomes a fold over the log that can be rebuilt. It feeds:
   - the **away card**: "since you left", built from the events since your last look instead of from snapshots;
   - **time travel**: scrub the Orbit sky and the Needs-you list back to any moment of the day;
   - the **missed-run ledger** below.

   *Credit:* the shape (one append, an envelope of id, time, writer, stream, subject, op and data, with the subject as the shared work-item id) is the one [LifeOS](https://github.com/danielmiessler/LifeOS) by Daniel Miessler (its Replay system) and [Paperclip](https://github.com/paperclipai/paperclip) (its activity log) both arrived at.
2. **Missed-run ledger and auto-disable.** The Jobs tab counts consecutive failures from each job's exit history, shows "missed ×N" when a scheduled slot passed with no run, and pauses a job after N failures in a row instead of letting it fail every night. A quiet "nothing to report" run stays quiet.
   *Credit:* [Hermes Agent](https://github.com/NousResearch/hermes-agent) by Nous Research (its cron catch-up and missed-runs ledger) and [OpenFang](https://github.com/RightNow-AI/openfang) (its cron scheduler).
3. **Phone push through ntfy.** A self-hosted [ntfy](https://ntfy.sh) topic, or the ntfy app, gets a push when a decision is waiting. Each push carries a link that names an item and never approves it; answers stay a fixed set (yes, no, snooze), never free text, and quiet hours drop alerts instead of queueing them.
   *Credit:* [OpenFang](https://github.com/RightNow-AI/openfang) (phone pairing plus ntfy push) and [OpenClaw](https://github.com/openclaw/openclaw) (its notification and approval-link security model).
4. **Observer mode for screen shares.** One switch, on the server, that swaps anything personal for placeholders while your second monitor is visible in a video call. The data never reaches the browser, so it cannot leak from it.
   *Credit:* the "a full-screen shell on a monitor that gets shared" risk, and the server-side fix, come from reading [LifeOS](https://github.com/danielmiessler/LifeOS)'s API layer.
5. **One store per account mode.** If you run separate work and personal setups, each mode gets its own data folder rather than one store filtered at display time.
   *Credit:* [Hermes Agent](https://github.com/NousResearch/hermes-agent)'s per-profile isolation.

## Later

- **Shooting stars for finished work.** A worker that lands its result streaks across the Orbit sky; a long day's work leaves a faint trail you can replay at night.
- **Weather for the fleet.** A one-line forecast at the top of Home: "clear skies" when nothing waits on you, "squalls over Recipe Box" when one project piles up questions.
- **Constellations.** Work items that touch each other (same branch, same ticket, same person) join into a constellation you can name.
- **Focus mode.** Dim everything except the one project you are in, and hold every push until the focus block ends.
- **A "Your call" tray** with snooze-until and dismiss, the agent's own pick on each decision, and expiry for questions nobody needs any more (from [Paperclip](https://github.com/paperclipai/paperclip)'s attention lanes).
- **Sprint adapter.** An optional tab that draws a sprint burn-up from Jira or Linear, reading a URL and token from your own config.
- **Nightly memory commit.** A job that commits your agents' state folder each night, so you can diff yesterday against today.

## Not planned

- A sprawling nav with dozens of pages: the shell stays at six or seven tabs.
- Write actions in the browser. Answering, approving and focusing stay in Orca, where the agents are.
