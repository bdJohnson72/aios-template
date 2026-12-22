# AIOS

**A full-screen dashboard for a second monitor that shows what your AI agents are doing and what they need from you.**

![The Orbit tab: your projects as planets, your bots as stations, and the workers they sent out](docs/screenshots/orbit.png)

The design goal: **a workday that is fun, effortless, creative and awesome while delivering maximum value.**

You run a handful of AI agents (Claude Code sessions, Orca bots, scheduled jobs). They work on their own, and every so often one of them needs a decision from you. The AIOS sits on your second screen and answers three questions at a glance:

1. **What needs me?** Every question your bots are waiting on, oldest first, with the options they suggest.
2. **What is running?** Your projects, agents and bots drawn as a night sky, plus the scheduled jobs that keep things going.
3. **Is anything broken?** A failed or unloaded job turns amber, and a source that cannot be read says so instead of showing stale numbers.

It is a starter template. Clone it, run one command, and you get a working shell on made-up demo data in a minute. Point it at your own [Orca](https://github.com/stablyai/orca) and it shows your own agents.

**Who it is for:** people who run several AI agents at once on a Mac, especially with Orca, and want one calm screen that tells them where they are needed.

## Quick start

You need macOS and the built-in `python3` (3.9 or newer). Nothing to install.

```sh
git clone <this repo> aios && cd aios
python3 aios.py
```

That opens http://127.0.0.1:7787/aios/. Without Orca on the machine it runs on the demo data in `demo/` and shows a **Demo data** badge. With Orca installed it reads your own bots, agents and workspaces. Force either with `python3 aios.py --demo` or `--live`; use `--port 7790` to pick another port. Press 1 to 5 or the arrow keys to switch tabs.

## The tabs

| | |
|---|---|
| ![Home](docs/screenshots/home.png) | **Home.** At most three big numbers, each a link into its tab: decisions waiting on you, bots on watch, and jobs that need a look. |
| ![Needs you](docs/screenshots/needs.png) | **Needs you.** Every Orca bot item waiting on you, with the question, the bot, and the options (the recommended one first). Older than two days turns amber. You answer in Orca; the AIOS only shows. |
| ![Orbit](docs/screenshots/orbit.png) | **Orbit.** The [Orbit plugin](https://github.com/bdJohnson72/orbit-panel) full screen: projects are planets, agents are lights, bots are stations and satellites, and the workers a bot sent out are listed in the "Out working" rail. The drawer on the left holds the decisions. |
| ![Vault](docs/screenshots/vault.png) | **Vault.** The Vault Graph plugin over your notes folder (an Obsidian vault or any folder of Markdown files): one dot per note, one line per link, coloured by the note's `type`. |
| ![Jobs](docs/screenshots/jobs.png) | **Jobs.** Your launchd jobs: schedule, last run, last exit and next run. Failures and jobs that never loaded sort to the top. |

Every screenshot here comes from `python3 aios.py --demo`: the projects, bots, notes and jobs are invented.

## How it fits with Orca and Orbit

[Orca](https://github.com/stablyai/orca) runs the agents: worktrees, terminals, Claude Code sessions, bots and their work items. Orca plugins draw them inside Orca's sidebar. The AIOS is the screen that pulls it together beside Orca:

- **Needs you** reads Orca bot items (`orca bot list`, `orca bot item list`), the same list as the Orbit plugin's decide drawer.
- **Orbit** and **Vault** run the plugins' own panel code, unchanged, in a frame. `server/aios/orca-shim.js` stands in for the `orca` object a panel gets inside Orca, and `server/aios_orbit.py` and `server/aios_vault.py` answer its requests with Python ports of the plugins' workers. Copies of both panels ship in `plugins/`; point `[plugins] dir` at your own plugin checkouts to run the latest.
- Everything is **read-only**. The AIOS runs only `orca ... --json` reads and `launchctl list`. Clicking something that would change state in Orca (answer a question, focus a terminal) tells you to do it in Orca.

## Configure it

All settings live in one file, [`aios.ini`](aios.ini), and every key is optional:

| Section | Key | What it sets |
|---|---|---|
| `[aios]` | `port` | the port (default 7787) |
| | `mode` | `auto` (live when Orca is installed, otherwise demo), `demo` or `live` |
| | `tabs` | which tabs show, in order: `home, needs, orbit, vault, jobs` |
| `[orca]` | `bin` | where the `orca` command-line tool is |
| `[jobs]` | `label_prefixes` | which launchd jobs show, by label prefix (default `com.aios.`) |
| | `plist_dirs` | where their plists live |
| `[vault]` | `path` | your notes folder |
| `[plugins]` | `dir` | where the Orbit and Vault Graph panels are |

To keep the AIOS running after you log in: `launchd/install.sh` loads `launchd/com.aios.shell.plist`. Put your own scheduled jobs in that folder as `com.aios.<name>.plist` and the Jobs tab picks them up.

## Add a tab

A tab is three small pieces:

1. **A collector** in `server/aios_sources.py`: a function that returns a dict, and an entry in `SOURCES` (cached, refreshed in the background) or a cheap read on each request. A collector that raises becomes that tab's "Not checked" with the error. It never takes down the page.
2. **Its data in `aggregate()`**, under `tiles`.
3. **A panel** in `server/aios/index.html`: a `<section class="panel" id="p-<name>">`, a name in `NAMES`, and a `draw<Name>(tile)` function called from `render()`. Use `el()` and `textContent` for every string from the API, never `innerHTML`.

Then add the name to `ALL_TABS` in `server/config.py` and to `tabs` in `aios.ini`. To show an existing web page or an Orca plugin panel instead, add it to `FRAMES` or `PLUGS` in `index.html`.

Add a fake for your source to `demo/fake.py` so the demo and the tests keep working without your setup.

## Layout

```
aios.py              start here: reads aios.ini, picks live or demo, serves the shell
aios.ini             every setting, documented
server/              the server (server.py), one collector per tile (aios_sources.py), the plugin host (aios_panels.py) and its
                     Python ports of the Orbit and Vault Graph workers, the shell page (aios/index.html) and the plugin shim
plugins/             copies of the Orbit and Vault Graph panel folders
demo/                the made-up Orca, launchd jobs and notes the demo runs on
launchd/             run the AIOS at login, and a home for your own jobs
tests/               python3 -m unittest discover tests
tools/screenshots.mjs  retake docs/screenshots/ against a demo server (needs Playwright)
tools/ci.sh          every check CI runs, in one command
```

## Checks

CI runs `tools/ci.sh` on every push and pull request, on macOS and Linux: the tests on demo data, the launchd files, and `tools/privacy-sweep.py`, which looks for ticket keys, money, home paths, private IPs and tokens in the whole history. It does not open the page in a browser, load a launchd job, read a real Orca, or look inside screenshots.

`.github/email-guard.py` keeps private email addresses out of commits, tags, messages and files. CI runs it on every push, pull request and tag, and it is also a pre-push hook, because CI sees a leak only once it is public. Git does not clone hooks, so if you will push from a fresh clone, run this once (and again when the script changes):

```sh
python3 .github/email-guard.py --install
git config user.email '<id>+<login>@users.noreply.github.com'   # yours is at github.com/settings/emails
```

## Privacy and safety

The server binds `127.0.0.1` only and refuses any request whose `Host` header is not `127.0.0.1:<port>` or `localhost:<port>`, so a web page cannot reach it through DNS rebinding. It has no write routes. The page loads nothing from other sites: no CDN, no web fonts, no analytics.

## Roadmap

See [ROADMAP.md](ROADMAP.md): an event log first, then a missed-run ledger, phone push and an observer mode for screen shares.

## License

MIT. See [LICENSE](LICENSE).
