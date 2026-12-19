"""Demo mode: made-up Orca, launchd and notes, so the shell runs on a machine with nothing set up.

aios.py calls install() when the mode is demo (aios.ini [aios] mode, or auto with no orca CLI). It points the shell's sources at this
folder and swaps aios_sources.RUN for answer(), which replies to the read-only commands the shell runs (orca ... --json, launchctl list,
plutil) from the tables below. Every name, project, bot and number here is invented. Times are relative to now, so the demo never ages.
"""
import json, os, time

HERE = os.path.dirname(os.path.abspath(__file__))
T0 = time.time()


def ms(ago_s):
    return int((T0 - ago_s) * 1000)


PROJECTS = [  # id, display name, repo path
    ("garden", "Garden Planner", "/demo/projects/garden-planner"),
    ("recipes", "Recipe Box", "/demo/projects/recipe-box"),
    ("homelab", "Homelab", "/demo/projects/homelab"),
    ("blog", "Field Notes Blog", "/demo/projects/field-notes"),
]
WORKTREES = [  # id, project, path, name, branch
    ("garden::/demo/projects/garden-planner", "repo:garden", "/demo/projects/garden-planner", "garden-planner", "main"),
    ("garden::/demo/trees/frost-dates", "repo:garden", "/demo/trees/frost-dates", "frost-dates", "frost-dates"),
    ("garden::/demo/trees/seed-import", "repo:garden", "/demo/trees/seed-import", "seed-import", "seed-import"),
    ("recipes::/demo/projects/recipe-box", "repo:recipes", "/demo/projects/recipe-box", "recipe-box", "main"),
    ("recipes::/demo/trees/pantry-search", "repo:recipes", "/demo/trees/pantry-search", "pantry-search", "pantry-search"),
    ("homelab::/demo/projects/homelab", "repo:homelab", "/demo/projects/homelab", "homelab", "main"),
    ("blog::/demo/projects/field-notes", "repo:blog", "/demo/projects/field-notes", "field-notes", "main"),
]
AGENTS = [  # session, kind, state, worktree id, title, seconds since update
    ("a1", "terminal", "working", "garden::/demo/trees/frost-dates", "Frost dates by zip code", 40),
    ("a2", "terminal", "working", "garden::/demo/trees/seed-import", "Import the seed catalog CSV", 90),
    ("a3", "chat", "waiting", "garden::/demo/projects/garden-planner", "Planner chat", 300),
    ("a4", "terminal", "working", "recipes::/demo/trees/pantry-search", "Search recipes by what is in the pantry", 25),
    ("a5", "chat", "blocked", "recipes::/demo/projects/recipe-box", "Unit conversions", 1500),
    ("a6", "terminal", "working", "homelab::/demo/projects/homelab", "Rotate the backup disks", 200),
    ("a7", "chat", "done", "blog::/demo/projects/field-notes", "Draft: spring planting post", 5400),
    ("b1c", "chat", "working", "folder:night-owl", "Night Owl", 60),
    ("b2c", "chat", "done", "folder:inbox-sorter", "Inbox Sorter", 2400),
]
BOTS = [  # name, chats, specialty
    ("Night Owl", 4, "runs the overnight builds and reports at 7"),
    ("Inbox Sorter", 1, "files newsletters and receipts"),
    ("Librarian", 2, "keeps the notes folder tidy"),
]
DISPATCHES = [  # dispatch, run, title, worktree id, activity, started seconds ago
    ("ctx_frost", "run_garden", "Frost dates by zip code", "garden::/demo/trees/frost-dates", "working", 1500),
    ("ctx_seed", "run_garden", "Import the seed catalog CSV", "garden::/demo/trees/seed-import", "working", 900),
    ("ctx_pantry", "run_recipes", "Search recipes by what is in the pantry", "recipes::/demo/trees/pantry-search", "working", 2700),
    ("ctx_units", "run_recipes", "Unit conversions table", "recipes::/demo/projects/recipe-box", "idle", 3600),
    ("ctx_disks", "run_homelab", "Rotate the backup disks", "homelab::/demo/projects/homelab", "working", 600),
]
RUNS = {"run_garden": "Garden Planner v2: frost dates and the seed catalog",
        "run_recipes": "Recipe Box: cook from what you have",
        "run_homelab": "Homelab: monthly maintenance"}


def bot_items(name):
    if name == "Night Owl":
        return [{"uid": "u-owl-3", "number": 3, "title": "Overnight build of Garden Planner", "status": "in_progress", "lastActivityAt": ms(120),
                 "links": [{"kind": "dispatch", "ref": d, "title": t, "startedAt": ms(s), "settledAt": None, "state": "running"}
                           for d, _, t, w, a, s in DISPATCHES if d in ("ctx_frost", "ctx_seed")]},
                {"uid": "u-owl-4", "number": 4, "title": "Pantry search preview", "status": "needs_you", "lastActivityAt": ms(700),
                 "question": {"eventId": "e-owl-4", "decisions": [{"question": "Publish the pantry search preview?",
                                                                   "replies": [{"label": "Publish", "recommended": True}, {"label": "Wait a day"}]}]},
                 "links": [{"kind": "dispatch", "ref": "ctx_pantry", "title": "Search recipes by what is in the pantry", "startedAt": ms(2700),
                            "settledAt": None, "state": "running"}]},
                {"uid": "u-owl-5", "number": 5, "title": "Homelab disk rotation", "status": "needs_you", "lastActivityAt": ms(1800),
                 "question": {"eventId": "e-owl-5", "decisions": [{"question": "Disk 3 reports 41 reallocated sectors. Retire it tonight?",
                                                                   "replies": [{"label": "Retire it", "recommended": True}, {"label": "Watch one more week"}]}]},
                 "links": [{"kind": "dispatch", "ref": "ctx_disks", "title": "Rotate the backup disks", "startedAt": ms(600), "settledAt": None, "state": "running"}]}]
    if name == "Librarian":
        return [{"uid": "u-lib-2", "number": 2, "title": "Merge duplicate notes", "status": "needs_you", "lastActivityAt": ms(3000),
                 "question": {"eventId": "e-lib-2", "decisions": [{"question": "Merge the two 'Compost' notes?",
                                                                   "replies": [{"label": "Merge", "recommended": True}, {"label": "Keep both"}]}]}}]
    if name == "Inbox Sorter":
        return [{"uid": "u-inbox-7", "number": 7, "title": "Unsubscribe sweep", "status": "needs_you", "lastActivityAt": ms(3 * 86400),
                 "question": {"eventId": "e-inbox-7", "decisions": [{"question": "Unsubscribe from the 12 newsletters nobody opened this quarter?",
                                                                     "replies": [{"label": "Unsubscribe all", "recommended": True}, {"label": "Show me the list"}, {"label": "Not now"}]}]}},
                {"uid": "u-inbox-8", "number": 8, "title": "Receipts folder", "status": "needs_you", "lastActivityAt": ms(5400),
                 "question": {"eventId": "e-inbox-8", "decisions": [{"question": "File receipts by month or by store?",
                                                                     "replies": [{"label": "By month", "recommended": True}, {"label": "By store"}]}]}},
                {"uid": "u-inbox-9", "number": 9, "title": "Sort this week's mail", "status": "in_progress", "lastActivityAt": ms(300)}]
    return []


def orca(a):
    if a[:2] == ["project", "list"]:
        return {"projects": [{"id": "repo:" + i, "displayName": n, "sourceRepoIds": [i]} for i, n, _ in PROJECTS]}
    if a[:2] == ["repo", "list"]:
        return {"repos": [{"id": i, "path": p} for i, _, p in PROJECTS]}
    if a[:2] == ["worktree", "list"]:
        return {"worktrees": [{"id": i, "projectId": p, "path": path, "displayName": n, "branch": "refs/heads/" + b} for i, p, path, n, b in WORKTREES]}
    if a[:2] == ["agent", "list"]:
        names = {w[0]: w[3] for w in WORKTREES}
        return {"agents": [{"orcaSessionId": s, "kind": k, "agent": "claude", "state": st, "worktreeId": w,
                            "workspace": names.get(w, title), "paneKey": "tab-%s:leaf-%s" % (s, s), "title": title, "updatedAt": ms(ago)}
                           for s, k, st, w, title, ago in AGENTS]}
    if a[:2] == ["terminal", "list"]:
        return {"terminals": [{"handle": "term_" + s, "tabId": "tab-" + s, "leafId": "leaf-" + s, "title": title}
                              for s, k, _, _, title, _ in AGENTS if k == "terminal"]}
    if a[:2] == ["bot", "list"]:
        return {"bots": [{"id": "bot-%d" % i, "name": n, "agent": "claude", "chats": {"count": c}, "specialty": sp} for i, (n, c, sp) in enumerate(BOTS)]}
    if a[:2] == ["bot", "chats"]:
        name = a[a.index("--bot") + 1]
        return {"chats": [{"id": "chat-" + name.replace(" ", "-").lower(), "lastActivityAt": ms(60 if name == "Night Owl" else 2400), "home": True}]}
    if a[:3] == ["bot", "item", "list"]:
        return {"items": bot_items(a[a.index("--bot") + 1])}
    if a[:2] == ["agent", "read"]:
        said = "Shall I merge the two compost notes?" if "librarian" in a[2] else "Done, the build report is in."
        return {"state": "idle", "entries": [{"kind": "message", "role": "user", "text": "check it"}, {"kind": "message", "role": "assistant", "text": said}]}
    if a[:2] == ["orchestration", "worker-list"]:
        return {"workers": [{"dispatchId": d, "liveness": "live", "agent": "claude/claude-sonnet", "workspace": w} for d, _, _, w, _, _ in DISPATCHES]}
    if a[:2] == ["orchestration", "worker-show"]:
        d = next(x for x in DISPATCHES if x[0] == a[-1])
        return {"runId": d[1], "activity": d[4], "lastActivity": "just now" if d[4] == "working" else "12 min ago", "waitingOnHuman": "unknown"}
    if a[:2] == ["orchestration", "run-list"]:
        return {"runs": [{"id": k, "objective": v} for k, v in RUNS.items()]}
    if a[:2] == ["orchestration", "run-show"]:
        return {"run": {"id": a[-1], "objective": RUNS.get(a[-1])}}
    return None


LAUNCHCTL = ("PID\tStatus\tLabel\n"
             "-\t0\tcom.example.notes-backup\n"
             "-\t0\tcom.example.morning-digest\n"
             "-\t1\tcom.example.weather-sync\n"
             "412\t0\tcom.example.aios\n")


def answer(argv, timeout=10):
    import aios_sources
    if argv[0] == aios_sources.ORCA or os.path.basename(argv[0]) == "orca":
        r = orca(list(argv[1:-1]))
        if r is None:
            return 1, json.dumps({"ok": False, "error": {"message": "demo has no answer for " + " ".join(argv[1:])}})
        return 0, json.dumps({"ok": True, "result": r})
    if argv[0] == "/bin/launchctl":
        return 0, LAUNCHCTL
    return 1, ""


def install():
    """Point every source at demo/ and answer its commands from here."""
    import aios_sources, aios_orbit, aios_vault, config
    config.VAULT = os.path.join(HERE, "notes")
    aios_sources.PLIST_DIRS = [os.path.join(HERE, "launchd")]
    aios_sources.JOB_PREFIXES = ("com.example.",)
    aios_sources.RUN = answer
    aios_orbit.PLUGIN_STORAGE = os.path.join(HERE, "orbit-settings.json")
    aios_orbit.BOTS_DIR = os.path.join(HERE, "bots")
    aios_vault.PLUGIN_STORAGE = os.path.join(HERE, "no-such-file.json")
    aios_vault.OBSIDIAN_REGISTRY = os.path.join(HERE, "no-such-file.json")
