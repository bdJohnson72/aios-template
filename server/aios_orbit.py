"""The Orbit plugin's worker, read-only, for the AIOS shell's Orbit tab (GET /api/panel/orbit-panel/orbit.snapshot).

A Python port of the Orbit plugin's src/worker.ts build() and the pure files it leans on (center.ts, mapping.ts, filter.ts, the
state half of bots.ts), so the panel's own code (panel/*.js, served in place) gets the OrbitSnapshot shape the Orca worker posts:
{ at, sun, sunAgent, answerTo, inner, planets, bots, needs, notes, projects, decide, sources, settings, decisions }.

Where the worker calls the Orca plugin API, this reads the orca CLI, read-only, through aios_sources.RUN (so tests fake it):
  project.list    -> orca project list + orca repo list (a project's path is its first source repo's path; hidden = the repo's hiddenAt)
  workspace.list  -> orca worktree list (archived ones dropped) + the folder workspaces `orca agent list` names (a bot's chat folder)
  agents.list     -> orca agent list (state working | blocked | waiting | done; updatedAt stands in for stateStartedAt)
  bots            -> orca bot list + orca bot chats --bot <name> (the newest activity and the chat a click would open)
                     + orca bot item list --bot <name> and orca orchestration worker-list --terminal-state active (its workers and
                     each live one's workspace, for its astronauts: subagents.ts workersFromItems, bots.ts astronautsOf)
The settings are the plugin's own, read from Orca's plugins-data storage (never written): center, sunRoots, hiddenProjects, bots, tilt.

Rule: planets are projects only. A bot is a station (2+ chats) or a satellite (1 chat) on its own ring, never a planet, and its
chat folder workspace is never a planet either (mapping.ts isBotWorkspace, here also any `folder:` workspace that is a bot's).

A bot's "asked in prose and stopped" is bots.ts parseAsked on `orca agent read <chat>` (read-only: "reading never starts it"); Orca's
workspace unread flag is not in the CLI, so an asked bot stays red until the chat shows an answer (the plugin's "unknown stays red").
A bot's workers are ported (2026-12-16, with their astronauts); the draw-once rule (a worker drawn as an astronaut is not also dots on its
planet nor a moon round its bot) is the panel's (bots.js withoutAstronauts, moonSubs), so the agents here stay as the worker posts them.
Since Orbit concept 3 (2026-12-18) the panel draws the astronauts in an "Out working" rail (panel/rail.js: one card per project, a row per
worker by label, state and since, a click focuses its terminalId) and one cable per bot in the sky; it adds no snapshot field, so nothing
new is built here, and test_panels pins each astronaut to the TS Astronaut fields the rail reads.
Not ported in v1: Claude Code subagents (a bot's subs are its workers only, an agent's are always []) and the tray's questions (the answer agent's transcript and the queue file;
decisions.items is always [], with a reach.why that says where to answer).
Orbit 1.3 (2026-12-18): `decide` is the decide-now drawer's list (decide.ts waitsFromItems, ported as waits_of), from the item lists the bot read
already holds; readOnly is always true here, so the panel shows no button that acts, no bot is set to send (decideSend []) and nothing is
marked sent. `sources.down` is always None: a bot read that fails here fails the whole snapshot (need()), so there is no stale sky to mark.
Orbit 1.3 (2026-12-19), stuck workers and the away card: each astronaut carries progressAt (its start, its worktree agents' updatedAt and
the newest Claude transcript in its worktree's project folder, folder_active_at: a stat, never a read), settings carry stuckAfter (the
plugin's own, else 20), a worker link that settled as failed carries outcome "failed", and orbit.seen answers the away card from what the
builds logged (away_rows, away_changes, away_lines; see there for what a read-on-request build can miss).
Every action (focus, bot open, answer, settings, motion, reload) is Orca's:
the shim tells the panel to open it in Orca.
"""
import json, math, os, re, time

import aios_sources
from aios_sources import Source, orca_json

HOME = os.path.expanduser("~")
PLUGIN_STORAGE = os.path.join(HOME, "Library", "Application Support", "orca", "plugins-data", "local.orbit-panel", "storage.json")
DONE_FADE_MS = 10 * 60 * 1000
STATION_MIN_CHATS = 2
PURPOSE_MAX = 200
READ_ONLY = "Read-only in AIOS: open this in Orca's Orbit panel."
TRAY_WHY = "Read-only in AIOS: answer in Orca › Tracker or in Orbit inside Orca."


def storage():
    try:
        with open(PLUGIN_STORAGE, encoding="utf-8") as f:
            d = json.load(f)
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def config():
    c = storage().get("config")
    return c if isinstance(c, dict) else {}


def motion():
    m = storage().get("motion")
    return m if m in ("auto", "reduced", "full") else "auto"


# ── center.ts ──
def parse_center(v):
    if not isinstance(v, str):
        return {"kind": "none"}
    s = v.strip()
    if s == "" or s.lower() == "none":
        return {"kind": "none"}
    if s.lower().startswith("project:"):
        ref = s[len("project:"):].strip()
        return {"kind": "project", "ref": ref} if ref else {"kind": "none"}
    at = s.rfind("@")
    if 0 < at < len(s) - 1:
        return {"kind": "agent", "title": s[:at].strip(), "project": s[at + 1:].strip()}
    return {"kind": "agent", "title": s, "project": None}


def folder_of(p):
    return p["path"].rstrip("/").split("/")[-1]


def find_project(projects, ref):
    r = ref.strip().lower()
    for test in (lambda p: p["id"] == ref.strip(), lambda p: p["name"].lower() == r, lambda p: folder_of(p).lower() == r):
        for p in projects:
            if test(p):
                return p
    return None


def sun_spec(c, projects, agent_project_id, roots):
    if c["kind"] == "project":
        p = find_project(projects, c["ref"])
        return {"projectId": p["id"] if p else None, "title": None, "roots": roots}
    if c["kind"] == "agent":
        if c["project"]:
            p = find_project(projects, c["project"])
            pid = p["id"] if p else None
        else:
            pid = agent_project_id
        return {"projectId": pid, "title": c["title"], "roots": roots}
    return {"projectId": None, "title": None, "roots": []}


def sun_label(c, project_name, running, override):
    if c["kind"] == "none":
        return ""
    if override:
        return override
    if c["kind"] == "project":
        return project_name or c["ref"]
    b = "%s · %s" % (project_name, c["title"]) if project_name else c["title"]
    return b if running else b + " offline"


def parse_answer(v):
    if not isinstance(v, str) or v.strip() == "":
        return None
    s = v.strip()
    at = s.rfind("@")
    if 0 < at < len(s) - 1:
        return {"title": s[:at].strip(), "project": s[at + 1:].strip()}
    return {"title": s, "project": None}


def same_title(a, b):
    return bool(a) and bool(b) and a.strip().lower() == b.strip().lower()


# ── mapping.ts ──
def sun_root_of(path, roots):
    p = path.rstrip("/")
    for r in roots:
        x = r["prefix"]
        if (p.startswith(x) if re.search(r"[-/]$", x) else (p == x.rstrip("/") or p.startswith(x.rstrip("/") + "/"))):
            return r
    return None


def is_bot_workspace(w):
    if w.get("projectId") or (w.get("kind") and w["kind"] != "folder"):
        return False
    return bool(re.search(r"(^|/)\.orca/bots/[^/]+/?$", (w.get("path") or "").replace("\\", "/"))) or bool(w.get("bot"))


def place_workspace(w, proj, roots, sun_project_id=None):
    if not proj and is_bot_workspace(w):
        return {"kind": "none", "why": "bot"}
    if sun_project_id and proj and proj["id"] == sun_project_id:
        return {"kind": "sun", "moonName": None}
    root = sun_root_of(proj["path"], roots) if proj else sun_root_of(w.get("path") or "", roots)
    if root:
        b = (proj["path"] if proj else w.get("path") or "").rstrip("/").split("/")[-1]
        return {"kind": "sun", "moonName": "%s run %s" % (root["label"], b[4:]) if b.startswith("run-") else "%s %s" % (root["label"], b)}
    if proj:
        return {"kind": "planet", "id": proj["id"], "name": proj["name"]}
    return {"kind": "none", "why": "no project"}


def planet_for_project(proj, roots, sun_project_id=None):
    if (sun_project_id and proj["id"] == sun_project_id) or sun_root_of(proj["path"], roots):
        return None
    return {"id": proj["id"], "name": proj["name"]}


# ── filter.ts ──
def apply_visibility(projects, workspaces, hidden, sun_project_id, roots):
    gone = set(hidden)
    center_hidden = bool(sun_project_id) and any(p["id"] == sun_project_id for p in projects) and sun_project_id in gone
    if center_hidden:
        gone |= {p["id"] for p in projects if sun_root_of(p["path"], roots)}
    return ([p for p in projects if p["id"] not in gone], [w for w in workspaces if not (w.get("projectId") and w["projectId"] in gone)], center_hidden)


def project_choices(projects, hidden, run_roots):
    gone = set(hidden)
    out = [{"id": p["id"], "name": p["name"], "shown": p["id"] not in gone, "run": bool(sun_root_of(p["path"], run_roots))} for p in projects]
    return sorted(out, key=lambda c: (c["name"].lower(), c["name"], c["id"]))


# ── bots.ts, the state half ──
def live_of(agents):
    def pick(want):
        at = None
        for a in agents:
            if want(a["state"]) and isinstance(a.get("since"), (int, float)) and (at is None or a["since"] < at):
                at = a["since"]
        return at
    need = pick(lambda s: s in ("blocked", "waiting"))
    if need is not None:
        return {"state": "needs-you", "since": need}
    work = pick(lambda s: s == "working")
    if work is not None:
        return {"state": "working", "since": work}
    return {"state": "idle", "since": None}


RED, YELLOW = "\U0001F534", "\U0001F7E1"


def _bare(line):
    t = re.sub(r"^(?:[-*\u2022>|]\s*|\d+[.)]\s*)+", "", line.strip())
    return re.sub(r"^\*\*", "", t).strip()


def asks_person(text):
    """bots.ts asksPerson: a red-marker line holding a question, a yellow "waiting on you" line, or a question at the message's end."""
    lines = [x for x in (_bare(l) for l in text.split("\n")) if x]
    if any((l.startswith(RED) and "?" in l) or (l.startswith(YELLOW) and re.search(r"waiting on you", l, re.I)) for l in lines):
        return True
    return bool(re.search(r"\?[*_)`\"'\u201d\s]*$", lines[-1] if lines else ""))


def parse_asked(result):
    """bots.ts parseAsked on `orca agent read <chat> --json`'s result: the bot's newest message asks, and no person's message is newer.
    Only this yes or no leaves here; the chat's words do not."""
    if result.get("state") == "working":
        return False
    entries = result.get("entries")
    if not isinstance(entries, list):
        raise aios_sources.NotChecked("agent read: unexpected shape")
    for m in reversed(entries):
        if not isinstance(m, dict) or m.get("kind") != "message" or m.get("role") not in ("assistant", "user"):
            continue
        return m.get("role") == "assistant" and isinstance(m.get("text"), str) and asks_person(m["text"])
    return False


def bot_key(name):
    return (name or "").strip().lower()


def bot_bodies(raw, live):
    out = []
    for b in raw:
        n = b["chats"]
        lv = live.get(bot_key(b["name"]))
        if b["paused"]:   # stateOf + settle; Orca's workspace unread flag is not in the CLI, so "seen" is unknown and a question stays red
            state, since = "paused", None
        elif lv and lv["state"] != "idle":
            state, since = lv["state"], lv["since"]
        elif b.get("asked"):
            state, since = "needs-you", b["lastActivityAt"]
        else:
            state, since = "idle", None
        workers = b.get("workers") or []
        out.append({"id": b["id"], "name": b["name"], "kind": "station" if n >= STATION_MIN_CHATS else "satellite", "agent": b["agent"],
                    "purpose": b["purpose"], "chats": n, "lastActivityAt": b["lastActivityAt"], "state": state, "asked": bool(b.get("asked")), "since": since,
                    "chat": b["chat"], "workers": [bare(x) for x in workers], "subs": sort_subs([bare(x) for x in workers]),
                    "astronauts": b.get("astronauts") or [], "projects": b.get("projects") or []})
    return sorted(out, key=lambda x: (x["name"].lower(), x["name"], x["id"]))


# ── subagents.ts, the worker half: the Orca workers a bot started for its items ──
FINISHED_SHOW_MS = 90 * 1000
WORKER_MAX_MS = 6 * 60 * 60 * 1000
LABEL_MAX = 80
HOMES_MAX = 400
HOMES = {}   # dispatch id -> workspace, kept across reads (newest last), so a worker that just ended keeps its project for its 90 s as done


def _str(v):
    return re.sub(r"\s+", " ", v).strip() if isinstance(v, str) else ""


def _num(v):
    """JS Number(): null and "" are 0, a numeric string is its number, anything else not a number is NaN."""
    if v is None:
        return 0.0
    if isinstance(v, bool):
        return float(v)
    if isinstance(v, (int, float)):
        return float(v)
    if isinstance(v, str):
        try:
            return float(v.strip()) if v.strip() else 0.0
        except ValueError:
            return float("nan")
    return float("nan")


def _finite(x):
    return x == x and x not in (float("inf"), float("-inf"))


def sort_subs(subs):
    """subagents.ts sortSubs: working first, then by start, then by id."""
    return sorted(subs, key=lambda x: (0 if x["state"] == "working" else 1, x["since"], x["id"]))


def bare(x):
    """A sub as posted: the workspace stays in the worker (worker.ts bare)."""
    return {k: v for k, v in x.items() if k != "workspace"}


def live_workers(result):
    """subagents.ts liveWorkers on worker-list's result: dispatch id -> workspace ("" when the row names none); None when not that list."""
    ws = result.get("workers") if isinstance(result, dict) else None
    if not isinstance(ws, list):
        return None
    out = {}
    for w in ws:
        if isinstance(w, dict) and w.get("liveness") == "live" and _str(w.get("dispatchId")):
            out[_str(w["dispatchId"])] = w["workspace"].strip() if isinstance(w.get("workspace"), str) else ""   # a path as is
    return out


def workers_from_items(items, now, live, homes=None):
    """subagents.ts workersFromItems on `orca bot item list --bot <name>`'s items: its running workers, and ones that ended in the last
    FINISHED_SHOW_MS. live is live_workers' dict, or None (unknown: an unsettled link counts for WORKER_MAX_MS after it started)."""
    out = []
    for it in items if isinstance(items, list) else []:
        links = it.get("links") if isinstance(it, dict) else None
        if not isinstance(links, list):
            continue
        for k in links:
            if not isinstance(k, dict) or k.get("kind") != "dispatch":
                continue
            ref = _str(k.get("ref"))
            started = _num(k.get("startedAt"))
            if not ref or not _finite(started):
                continue
            label = _str(k.get("title")) or "worker"
            label = label[:LABEL_MAX - 1] + "\u2026" if len(label) > LABEL_MAX else label
            settled = None if k.get("settledAt") is None else _num(k.get("settledAt"))
            ws = (live.get(ref) if live is not None else "") or (homes or {}).get(ref) or ""
            at = {"workspace": ws} if ws else {}
            if settled is None:
                if (ref in live) if live is not None else now - started <= WORKER_MAX_MS:
                    out.append(dict({"id": ref, "label": label, "state": "working", "since": started, "kind": "worker"}, **at))
            elif _finite(settled) and now - settled <= FINISHED_SHOW_MS:
                failed = {"outcome": "failed"} if re.match(r"fail", _str(k.get("state")), re.I) else {}   # the away card's failed line
                out.append(dict({"id": ref, "label": label, "state": "finished", "since": settled, "kind": "worker"}, **at, **failed))
    for x in out:   # JS numbers: an integral time posts as an int, as JSON.stringify writes it
        x["since"] = int(x["since"]) if float(x["since"]).is_integer() else x["since"]
    return sort_subs(out)


# ── decide.ts: what waits on the person (Orbit 1.3's decide-now drawer), read-only here ──
MAX_QUESTIONS, MAX_OPTIONS = 5, 8


def _s(v):
    return v if isinstance(v, str) else ""


def questions_of(q):
    """decide.ts questionsOf: ask.questions (prompt, options, recommended index), else decisions (question, replies with recommended)."""
    if not isinstance(q, dict):
        return []
    lst = lambda v: v if isinstance(v, list) else []   # noqa: E731
    ask = q.get("ask") if isinstance(q.get("ask"), dict) else {}
    if lst(ask.get("questions")):
        raw = [{"prompt": (d or {}).get("prompt"), "options": [(o or {}).get("label") for o in lst((d or {}).get("options"))],
                "rec": d.get("recommended") if isinstance((d or {}).get("recommended"), int) and not isinstance(d.get("recommended"), bool) else -1}
               for d in lst(ask.get("questions"))]
    else:
        raw = []
        for d in lst(q.get("decisions")):
            replies = lst((d or {}).get("replies"))
            raw.append({"prompt": (d or {}).get("question"), "options": [(r or {}).get("label") for r in replies],
                        "rec": next((i for i, r in enumerate(replies) if (r or {}).get("recommended") is True), -1)})
    out = []
    for d in [d for d in raw if _s(d["prompt"]).strip()][:MAX_QUESTIONS]:
        opts = [(_s(l), i) for i, l in enumerate(d["options"][:MAX_OPTIONS]) if _s(l).strip()]
        rec = next((k for k, (_, i) in enumerate(opts) if i == d["rec"]), None)
        out.append({"prompt": _s(d["prompt"]), "options": [l for l, _ in opts], "rec": rec})
    return out


def waits_of(raw_bots):
    """decide.ts waitsFromItems over every bot, oldest first (sortWaits), as the worker's DecideItem with nothing to send."""
    out = []
    for b in raw_bots:
        for it in b.get("items") or []:
            if not isinstance(it, dict) or it.get("status") != "needs_you":
                continue
            uid, event, number = _s(it.get("uid")), _s((it.get("question") or {}).get("eventId")), it.get("number")
            if not uid or not event or not isinstance(number, int) or isinstance(number, bool) or number <= 0:
                continue
            since = next((v for v in (it.get("lastActivityAt"), it.get("updatedAt"), it.get("createdAt")) if v is not None), 0)
            out.append({"key": "%s:%s:%s" % (b["id"], uid, event), "botId": b["id"], "bot": b["name"], "number": number, "title": _s(it.get("title")),
                        "since": since if isinstance(since, (int, float)) else 0, "questions": questions_of(it.get("question")),
                        "send": False, "sent": {}, "note": None})
    return sorted(out, key=lambda w: (w["since"], w["key"]))


# ── bots.ts astronautsOf ──
def _path_of(ws):
    i = ws.find("::")
    return ws[i + 2:] if i >= 0 else ws


def astronauts_of(subs, homes):
    """A bot's workers as astronauts, in the order of its subs: each joined, by its workspace's id or path, to where the build drew that
    workspace (a planet 'p:<id>' or 'sun'). needs-you when an agent in the worktree is blocked or waiting; a worker with no workspace, or one
    in a workspace the sky does not draw, is no astronaut (it stays a moon)."""
    out = []
    for x in subs:
        if x.get("kind") != "worker" or not x.get("workspace"):
            continue
        path = _path_of(x["workspace"])
        h = next((w for w in homes if w["id"] == x["workspace"]), None) or next((w for w in homes if path and w["path"] == path), None)
        if not h or not h["planet"]:
            continue
        need = next((a for a in h["agents"] if a["state"] in ("blocked", "waiting")), None)
        state = "done" if x["state"] == "finished" else "needs-you" if need else "working"
        term = need or next((a for a in h["agents"] if a["terminalId"]), None)
        # progressAt (the slack cable): the newest sign it moved: its start, its worktree's project-folder transcript write, an agent's
        # status change or own transcript write (bots.ts astronautsOf)
        progress = max([x["since"], h.get("activeAt") or 0] + [t for a in h["agents"] for t in (a.get("since") or 0, a.get("activeAt") or 0)])
        out.append({"id": x["id"], "label": x["label"], "state": state, "since": x["since"], "progressAt": progress, "workspaceId": h["id"], "planet": h["planet"],
                    "project": h["project"], "terminalId": term["terminalId"] if term else None})
    return out


# ── sources.ts folderActiveAt: when a worker last wrote (the slack cable, 2026-12-19) ──
# A Claude Code transcript lives in <root>/<the working directory with each non-alphanumeric as ->/<session>.jsonl. The roots are
# aios.ini [orca] transcript_roots (default ~/.claude/projects; add each Orca profile's home/projects folder if you run several accounts).
# A dispatched worker takes the newest .jsonl mtime in its worktree's folder (a listing and a stat, never a read).
PROJECT_ROOTS = None


def project_roots():
    if PROJECT_ROOTS is not None:
        return PROJECT_ROOTS
    import config
    return config.paths("orca", "transcript_roots", "~/.claude/projects")


def folder_active_at(path):
    if not path:
        return None
    best = None
    for root in project_roots():
        d = os.path.join(root, re.sub(r"[^A-Za-z0-9]", "-", path))
        try:
            names = os.listdir(d)
        except OSError:
            continue
        for n in names:
            if not n.endswith(".jsonl"):
                continue
            try:
                ms = os.stat(os.path.join(d, n)).st_mtime * 1000
            except OSError:
                continue
            ms = int(ms) if float(ms).is_integer() else ms
            if best is None or ms > best:
                best = ms
    return best


# ── bots.ts parseBotJson + sources.ts readBindings: where a bot belongs (Orbit 1.2, concept 2 "Docked at home", 2026-12-18) ──
# Orca's bot settings write a bot's bound projects to its bot.json as skillProjects (project ids). No CLI command reports it (`orca bot
# list --json` does not, Orca 1.4.313), so this reads ~/.orca/bots/<folder>/bot.json as the plugin worker does: the id and skillProjects only.
BOTS_DIR = os.path.expanduser("~/.orca/bots")


def read_bindings(root=None):
    """Bot id -> its bound project ids (bot.json order, blanks and repeats dropped); a folder with no readable bot.json is skipped."""
    root = BOTS_DIR if root is None else root
    out = {}
    try:
        names = sorted(os.listdir(root))
    except OSError:
        return out
    for n in names:
        try:
            with open(os.path.join(root, n, "bot.json"), encoding="utf-8") as f:
                j = json.load(f)
        except (OSError, ValueError):
            continue
        bid = str(j.get("id") or "").strip() if isinstance(j, dict) else ""
        if not bid:
            continue
        ids = []
        for p in j.get("skillProjects") if isinstance(j.get("skillProjects"), list) else []:
            v = p.strip() if isinstance(p, str) else ""
            if v and v not in ids:
                ids.append(v)
        out[bid] = ids
    return out


def bound_projects(ids, all_projects, planet_of):
    """bots.ts boundProjects: each bound id with its name ('' when no longer a project) and the body the sky draws it as, or None.
    skillProjects holds repo ids (a project's sourceRepoIds) while the CLI keys a project by its own id ('git:...'), so a bound id is
    the project with that id, else the one that holds that repo."""
    by_id = {p["id"]: p for p in all_projects}
    for p in all_projects:
        for r in p.get("repos") or []:
            by_id.setdefault(r, p)
    out = []
    for i in ids:
        p = by_id.get(i)
        out.append({"id": i, "name": p["name"] if p else "", "planet": planet_of(p["id"]) if p else None})
    return out


# ── the CLI reads ──
def read_projects():
    """project.list's rows: { id, name, path, hidden }."""
    repos = {r["id"]: r for r in orca_json("repo", "list").get("repos", [])}
    out = []
    for p in orca_json("project", "list").get("projects", []):
        src = [repos[i] for i in (p.get("sourceRepoIds") or []) if i in repos]
        out.append({"id": p["id"], "name": p.get("displayName") or p["id"], "path": src[0]["path"] if src else "",
                    "hidden": any(r.get("hiddenAt") for r in src) if src else False, "repos": [str(i) for i in (p.get("sourceRepoIds") or [])]})
    return out


def read_live():
    """workspace.list + agents.list, from `orca worktree list` and `orca agent list`, read together (one is no use without the other)."""
    wl = orca_json("worktree", "list")
    al = orca_json("agent", "list")
    try:   # a terminal agent's pane (paneKey = tabId:leafId) -> its terminal: the handle and tab title the plugin API reports as terminalId and title
        panes = {"%s:%s" % (t.get("tabId"), t.get("leafId")): t for t in orca_json("terminal", "list").get("terminals", [])}
    except aios_sources.NotChecked:
        panes = {}
    workspaces = []
    for w in wl.get("worktrees", []):
        if w.get("isArchived"):
            continue
        workspaces.append({"id": w["id"], "name": w.get("displayName") or (w.get("path") or "").rstrip("/").split("/")[-1], "path": w.get("path") or "",
                           "projectId": w.get("projectId"), "branch": re.sub(r"^refs/heads/", "", w.get("branch") or "") or None, "kind": "worktree"})
    known = {w["id"] for w in workspaces}
    agents = {}
    for a in al.get("agents", []):
        wid = a.get("worktreeId") or ""
        if wid.startswith("folder:") and wid not in known:   # a folder workspace (a bot's chats run in one named after the bot)
            known.add(wid)
            workspaces.append({"id": wid, "name": a.get("workspace") or wid, "path": "", "projectId": None, "branch": None, "kind": "folder"})
        term = panes.get(a.get("paneKey")) if a.get("kind") == "terminal" else None
        chat = a.get("kind") == "chat"   # agents.list gives a chat no title and its tab name as task.title; a terminal its tab title
        agents.setdefault(wid, []).append({
            "terminalId": (term or {}).get("handle") or (a.get("paneKey") if a.get("kind") == "terminal" else None),
            "title": None if chat else ((term or {}).get("title") or a.get("title")), "task": a.get("title") if chat else None, "agent": a.get("agent"),
            "state": a.get("state") if a.get("state") in ("working", "blocked", "waiting", "done") else "done",
            "since": a.get("updatedAt") if isinstance(a.get("updatedAt"), (int, float)) else 0, "sessionId": a.get("orcaSessionId")})
    return {"workspaces": workspaces, "agents": agents, "truncated": bool(wl.get("truncated") or al.get("truncated"))}


def read_bots():
    raw = []
    bot_rows = orca_json("bot", "list").get("bots", [])
    live = None
    if bot_rows:   # asked once per read, as the worker's readLiveWorkers; unreadable is unknown (the age cap decides)
        try:
            live = live_workers(orca_json("orchestration", "worker-list", "--terminal-state", "active", "--limit", "100"))
        except Exception:  # noqa: BLE001
            live = None
    for i, w in (live or {}).items():
        if w:
            HOMES.pop(i, None)
            HOMES[i] = w
    while len(HOMES) > HOMES_MAX:
        HOMES.pop(next(iter(HOMES)))
    for b in bot_rows:
        bid, name = str(b.get("id") or "").strip(), str(b.get("name") or "").strip()
        if not bid or not name:
            continue
        n = (b.get("chats") or {}).get("count")
        n = int(n) if isinstance(n, (int, float)) and n > 0 else 0
        last, chat = None, None
        try:   # parseChats: the newest activity, and the chat a click opens (its home chat, else the newest open one)
            newest, home = None, None
            for c in orca_json("bot", "chats", "--bot", name).get("chats", []):
                cid = str(c.get("id") or "").strip()
                if not cid or c.get("closed") is True:
                    continue
                at = c.get("lastActivityAt") if isinstance(c.get("lastActivityAt"), (int, float)) else None
                if at is not None and (last is None or at > last):
                    last = at
                if c.get("home") is True and not home:
                    home = cid
                if newest is None or (at if at is not None else float("-inf")) > newest[1]:
                    newest = (cid, at if at is not None else float("-inf"))
            chat = home or (newest[0] if newest else None)
        except Exception:  # noqa: BLE001  (a bot whose chats cannot be read has no chat to open; it is still drawn)
            pass
        asked = False
        if chat:
            try:
                asked = parse_asked(orca_json("agent", "read", chat))
            except Exception:  # noqa: BLE001  (the plugin's readAsked: unreadable is "not asked")
                asked = False
        items = []
        if not name.startswith("-"):   # would read as a flag
            try:
                items = orca_json("bot", "item", "list", "--bot", name).get("items") or []
            except Exception:  # noqa: BLE001  (unreadable items: no workers, as workersFromItems on bad JSON)
                items = []
        raw.append({"id": bid, "name": name, "agent": str(b.get("agent") or "").strip() or "agent", "paused": b.get("paused") is True,
                    "purpose": str(b.get("specialty") or "").strip()[:PURPOSE_MAX], "chats": n, "lastActivityAt": last, "chat": chat, "asked": asked,
                    "items": items, "live": live})
    bindings = read_bindings()
    for b in raw:
        b["bound"] = bindings.get(b["id"], [])
    return raw


SOURCES = {
    "projects": Source("orbit-projects", read_projects, 60),
    "live": Source("orbit-live", read_live, 15),     # the worker's BOT_STATE_MS re-read (build() marks each folder workspace bot or not, per build)
    "bots": Source("orbit-bots", read_bots, 45),     # the worker's BOT_POLL_MS
}


def need(src):
    """A source's data on the calling thread: the first read blocks (the panel gives up on an error), later ones refresh in the background."""
    s = SOURCES[src]
    v = s.read()
    if v.get("status") != "ok" and v.get("error") == "first read in progress":
        v = s.refresh()
    if v.get("status") != "ok":
        raise aios_sources.NotChecked("%s: %s" % (src, v.get("error")))
    return v["data"]


def reset():
    for s in SOURCES.values():
        s.reset()
    HOMES.clear()
    AWAY.update(rows={}, log=[], seen=None, card=None)


def stuck_after(v):
    """config.ts: "Stuck after" in whole minutes, 5..240; anything else is the default 20."""
    try:
        n = float(v)
    except (TypeError, ValueError):
        return 20
    if n != n or n in (float("inf"), float("-inf")):
        return 20
    return int(math.floor(min(240, max(5, n)) + 0.5))   # Math.round


# ── away.ts: since you left, the away card (2026-12-19) ──
# Each build is compared with the one before (away_rows, away_changes) and what changed is logged; orbit.seen is the AIOS tab saying it
# is visible, and after AWAY_MS or more with no word from it the changes since are the card (away_lines). As the plugin worker, but a
# build here runs only when a tab asks for a snapshot, so changes between two builds are what this sees (a worker that finished and
# left the sky between two reads is missed). Read-only: the log, the last word and a fold live in memory only.
AWAY_MS = 15 * 60 * 1000
AWAY_LOG_MS = 24 * 60 * 60 * 1000
AWAY_KINDS = ["finished", "failed", "waits", "idle"]
AWAY = {"rows": {}, "log": [], "seen": None, "card": None}


def _needs(st):
    return st in ("blocked", "waiting", "needs-you")


def away_rows(snap):
    agents = ([snap["sunAgent"]] if snap.get("sunAgent") else []) + [a for m in snap.get("inner") or [] for a in m["agents"]] + \
        [a for p in snap.get("planets") or [] for m in p["moons"] for a in m["agents"]]
    bots = snap.get("bots") or []
    return ([{"key": a["key"], "filter": a["key"], "label": a.get("title") or a.get("task") or a.get("agent") or "agent", "state": a["state"],
              "outcome": a.get("outcome")} for a in agents]
            + [{"key": "bot:" + b["id"], "filter": "bot:" + b["id"], "label": b["name"], "state": b["state"], "outcome": None} for b in bots]
            + [{"key": "w:" + w["id"], "filter": "bot:" + b["id"], "label": w["label"], "state": w["state"], "outcome": w.get("outcome")}
               for b in bots for w in b.get("workers") or [] if w.get("kind") != "subagent"]
            + [{"key": "d:" + w["key"], "filter": "bot:" + w["botId"], "label": "%s: %s" % (w["bot"], w["title"]), "state": "waiting", "outcome": None}
               for w in (snap.get("decide") or {}).get("items") or []])


def away_changes(prev, rows, at):
    if not prev:
        return []
    out = []

    def ev(kind, r):
        out.append({"at": at, "kind": kind, "key": r["key"], "filter": r["filter"], "label": r["label"]})
    for r in rows:
        p = prev.get(r["key"])
        if r["key"].startswith("d:"):
            if not p:
                ev("waits", r)
            continue
        if not p or p["state"] == r["state"]:
            continue
        if r["key"].startswith("w:"):
            if p["state"] == "working" and r["state"] == "finished":
                ev("failed" if r["outcome"] == "failed" else "finished", r)
        elif r["key"].startswith("bot:"):
            if p["state"] == "working" and r["state"] == "idle":
                ev("idle", r)
            elif not _needs(p["state"]) and _needs(r["state"]):
                ev("waits", r)
        elif r["state"] == "done":
            ev("failed" if r["outcome"] == "failure" else "finished", r)
        elif not _needs(p["state"]) and _needs(r["state"]):
            ev("waits", r)
    return out


def away_lines(events, since):
    mine = [e for e in events if e["at"] > since]
    wait_bots = {e["filter"] for e in mine if e["kind"] == "waits" and e["key"].startswith("d:")}
    lines = []
    for kind in AWAY_KINDS:
        line = {"kind": kind, "n": 0, "keys": [], "filters": [], "labels": []}
        for e in mine:
            if e["kind"] != kind or e["key"] in line["keys"]:
                continue
            if kind == "waits" and e["key"].startswith("bot:") and e["key"] in wait_bots:
                continue
            line["keys"].append(e["key"])
            line["labels"].append(e["label"])
            if e["filter"] not in line["filters"]:
                line["filters"].append(e["filter"])
        line["n"] = len(line["keys"])
        if line["n"]:
            lines.append(line)
    return lines


def note_changes(snap, at):
    rows = away_rows(snap)
    AWAY["log"] = [e for e in AWAY["log"] if at - e["at"] < AWAY_LOG_MS] + away_changes(AWAY["rows"], rows, at)
    AWAY["rows"] = {r["key"]: r for r in rows}


def seen(inp=None, now=None):
    """worker.ts orbit.seen: the card (or None), from the log; runs no orca command."""
    now = int(time.time() * 1000) if now is None else now
    if isinstance(inp, dict) and inp.get("fold") is True and AWAY["card"]:
        AWAY["card"] = dict(AWAY["card"], folded=True)
    if AWAY["seen"] is not None and now - AWAY["seen"] >= AWAY_MS:
        lines = away_lines(AWAY["log"], AWAY["seen"])
        AWAY["card"] = {"from": AWAY["seen"], "to": now, "lines": lines, "folded": False} if lines else None
    AWAY["seen"] = now
    return {"away": AWAY["card"]}


# ── worker.ts build() ──
def phase_of(title):
    if not title:
        return None
    i = title.find(" · ")
    if i < 1:
        return None
    left = title[:i].strip()
    return left if 0 < len(left) <= 24 else None


def build(cfg=None, now=None):
    cfg = config() if cfg is None else cfg
    now = int(time.time() * 1000) if now is None else now
    notes = []
    pl = need("projects")
    live = need("live")
    bots_on = cfg.get("bots") is True
    raw_bots = need("bots")   # read with the ring off too: a folder workspace named after a bot is that bot's chat folder, never a planet
    names = {bot_key(b["name"]) for b in raw_bots}
    for w in live["workspaces"]:
        if w.get("kind") == "folder" and not w.get("projectId"):
            w["bot"] = bot_key(w["name"]) in names
    if live["truncated"]:
        notes.append("workspace list truncated by Orca")
    sidebar_projects = [p for p in pl if not p["hidden"]]
    hidden_ids = {p["id"] for p in pl if p["hidden"]}
    sidebar_ws = [w for w in live["workspaces"] if not (w.get("projectId") and w["projectId"] in hidden_ids) and not is_bot_workspace(w)]
    bot_ws = [w for w in live["workspaces"] if is_bot_workspace(w)] if bots_on else []
    roots_cfg = [r for r in (cfg.get("sunRoots") or []) if isinstance(r, dict) and r.get("prefix")]
    roots_cfg = [{"prefix": r["prefix"], "label": r.get("label") or "Experiment"} for r in roots_cfg]
    hidden_cfg = [str(x) for x in (cfg.get("hiddenProjects") or [])]
    center = parse_center(cfg.get("center"))
    parsed_center = center
    first = sun_spec(center, sidebar_projects, None, roots_cfg)
    projects, workspaces, center_hidden = apply_visibility(sidebar_projects, sidebar_ws, hidden_cfg, first["projectId"], first["roots"])
    if center_hidden:
        center = {"kind": "none"}
    agents_of = live["agents"]
    project_by_id = {p["id"]: p for p in projects}
    agent_project_id = None
    if center["kind"] == "agent" and not center["project"]:
        for w in workspaces:
            if w.get("projectId") and any(same_title(a["title"], center["title"]) for a in agents_of.get(w["id"], [])):
                agent_project_id = w["projectId"]
                break
    spec = sun_spec(center, projects, agent_project_id, roots_cfg)
    roots = spec["roots"]
    sun_project = project_by_id.get(spec["projectId"]) if spec["projectId"] else None
    planets, inner = {}, []
    sun_agent = answer_to = None
    answer_want = parse_answer(cfg.get("answerTitle"))
    answer_pid = None
    if answer_want and answer_want["project"]:
        p = find_project(projects, answer_want["project"])
        answer_pid = p["id"] if p else "\u0000none"
    tray_on = cfg.get("tray") is True
    needs = outside = 0
    homes = []   # where each visible workspace is drawn, for the bots' astronauts (astronauts_of)
    # the worktrees a bot's live workers run in: their project folders say when each last wrote (folder_active_at)
    worker_paths = set()
    if bots_on:
        for b in raw_bots:
            for x in workers_from_items(b.get("items"), now, b.get("live"), HOMES):
                if x["state"] == "working" and x.get("workspace"):
                    worker_paths.add(_path_of(x["workspace"]))
    for w in workspaces:
        raw = agents_of.get(w["id"], [])
        proj = project_by_id.get(w["projectId"]) if w.get("projectId") else None
        place = place_workspace(w, proj, roots, spec["projectId"])
        homes.append({"id": w["id"], "path": w.get("path") or "", "activeAt": folder_active_at(w.get("path")) if w.get("path") in worker_paths else None, "planet": "sun" if place["kind"] == "sun" else None if place["kind"] == "none" else "p:%s" % place["id"],
                      "project": (sun_project["name"] if sun_project else "") if place["kind"] == "sun" else "" if place["kind"] == "none" else place["name"],
                      "agents": [{"state": a["state"], "terminalId": a["terminalId"], "since": a["since"]} for a in raw]})
        if place["kind"] == "none":
            if place["why"] == "no project":
                for a in raw:
                    if a["state"] == "done" and now - a["since"] > DONE_FADE_MS:
                        continue
                    outside += 1
                    if a["state"] in ("blocked", "waiting"):
                        needs += 1
            continue
        is_sun_project = place["kind"] == "sun" and place["moonName"] is None
        drawn = []
        for idx, a in enumerate(raw):
            lights = is_sun_project and bool(spec["title"]) and same_title(a["title"], spec["title"]) and sun_agent is None
            matches = tray_on and bool(answer_want) and same_title(a["title"], answer_want["title"]) and (not answer_pid or w.get("projectId") == answer_pid)
            answers = matches and (answer_to is None or lights)
            keep = lights or answers
            if not keep and a["state"] == "done" and now - a["since"] > DONE_FADE_MS:
                continue
            oa = {"key": a["sessionId"] or "%s:%s:%d" % (w["id"], a["terminalId"] or "x", idx), "workspaceId": w["id"], "terminalId": a["terminalId"],
                  "sessionId": a["sessionId"], "agent": a["agent"] or "agent", "state": a["state"], "since": a["since"], "title": a["title"],
                  "phase": phase_of(a["title"]), "task": a.get("task"), "outcome": None, "subs": []}
            if answers:
                answer_to = oa
            if lights:
                sun_agent = oa
                continue
            drawn.append(oa)
        if sun_agent and not drawn and spec["title"] and any(same_title(a["title"], spec["title"]) for a in raw):
            continue
        if not drawn:
            continue
        moon = {"id": w["id"], "name": place["moonName"] if place["kind"] == "sun" and place["moonName"] else w["name"], "branch": w.get("branch"), "agents": drawn}
        if place["kind"] == "sun":
            inner.append(moon)
        else:
            planets.setdefault(place["id"], {"id": place["id"], "name": place["name"], "moons": [], "live": True})["moons"].append(moon)
    for a in [sun_agent] + [x for m in inner for x in m["agents"]] + [x for p in planets.values() for m in p["moons"] for x in m["agents"]]:
        if a and a["state"] in ("blocked", "waiting"):
            needs += 1
    bot_live = {}
    for w in bot_ws:
        bot_live.setdefault(bot_key(w["name"]), []).extend(agents_of.get(w["id"], []))
    visible = {p["id"] for p in projects}

    def planet_of(pid):   # the worker's planetOf: the sun's project, a drawn planet, or None (hidden in Orca or unchecked in Orbit)
        if spec["projectId"] == pid:
            return "sun"
        p = project_by_id.get(pid) if pid in visible else None
        return "p:%s" % pid if p and planet_for_project(p, roots, spec["projectId"]) else None
    if bots_on:   # each bot's workers (as of now) and, joined through their workspaces, its astronauts; a copy: the read is cached and shared
        raw_bots = [dict(b, workers=ws, astronauts=astronauts_of(ws, homes), projects=bound_projects(b.get("bound") or [], pl, planet_of))
                    for b in raw_bots for ws in [workers_from_items(b.get("items"), now, b.get("live"), HOMES)]]
    bots = bot_bodies(raw_bots, {k: live_of(v) for k, v in bot_live.items()}) if bots_on else []
    needs += sum(1 for b in bots if b["state"] == "needs-you")
    for p in projects:
        if p["id"] in planets:
            continue
        pf = planet_for_project(p, roots, spec["projectId"])
        if pf:
            planets[p["id"]] = {"id": pf["id"], "name": pf["name"], "moons": [], "live": False}
    if outside:
        notes.append("%d %s outside any project" % (outside, "agent" if outside == 1 else "agents"))
    notes.append("read-only in AIOS")
    sun = {"mode": center["kind"], "label": sun_label(center, sun_project["name"] if sun_project else None, bool(sun_agent), cfg.get("centerLabel")),
           "project": sun_project["name"] if sun_project else ""}
    center_setting = ("project:%s" % first["projectId"]) if parsed_center["kind"] == "project" and first["projectId"] else (cfg.get("center") or "none")
    snap = {
        "at": now, "sun": sun, "sunAgent": sun_agent, "answerTo": answer_to, "inner": inner,
        "planets": sorted(planets.values(), key=lambda p: (p["name"].lower(), p["name"], p["id"])),
        "bots": bots, "needs": needs, "notes": notes,
        "projects": project_choices(sidebar_projects, hidden_cfg, roots_cfg),
        "decide": {"on": bots_on, "items": waits_of(raw_bots) if bots_on else [], "readOnly": True},
        "sources": {"down": None},
        "settings": {"center": center_setting, "centerLabel": cfg.get("centerLabel") or "", "tray": tray_on, "answerTitle": cfg.get("answerTitle") or "",
                     "queuePath": cfg.get("queuePath") or "", "centerHidden": center_hidden, "bots": bots_on, "decideSend": [],
                     "botsNote": ("%d shown." % len(bots)) if bots_on else "", "tilt": cfg.get("tilt") or 0, "scenery": cfg.get("scenery") is not False,
                     "stuckAfter": stuck_after(cfg.get("stuckAfter"))},
        "decisions": {"items": [], "reach": {"target": "none", "why": TRAY_WHY}, "replyAt": None, "dev": False, "errors": []},
    }
    note_changes(snap, now)
    return snap
