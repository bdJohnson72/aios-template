"""The AIOS shell's data: one read-only collector per tile, behind GET /api/aios (server.py).

Each tile comes back as {"status": "ok" | "not checked", "read_at": iso, "error": str|None, "data": {...}}. A source that fails is that
tile's "not checked" with the error; it never fails the call. Nothing here writes anywhere: no Orca message, no card answer, no job start.

Sources that shell out (orca, launchctl) sit behind a Source cache: a request reads the last value; when it is older than the source's
ttl a single background thread refreshes it. So `orca` runs at most once per ttl (>= 30 s) whatever the poll rate, never on a request
thread. Every command goes through RUN, which demo mode (demo/fake.py) and the tests replace, so neither touches a real orca or launchctl.

  needs   Orca bot items waiting on you: orca bot list + orca bot item list --bot <name> per bot; an item with status needs_you and a
          question is one row (the same list as the Orbit plugin's decide drawer, aios_orbit.waits_of), the bots' in-progress items count
          as "being worked"
  jobs    launchd plists whose label starts with one of [jobs] label_prefixes (aios.ini), in [jobs] plist_dirs, + `launchctl list`
"""
import concurrent.futures, datetime, glob, json, os, plistlib, subprocess, threading, time

import config

HOME = os.path.expanduser("~")
ORCA = config.ORCA
PLIST_DIRS = config.PLIST_DIRS
JOB_PREFIXES = config.JOB_PREFIXES
SYNC = False   # tests: refresh on the calling thread


def now_local():
    return datetime.datetime.now().astimezone()


def iso(dt):
    return dt.astimezone().isoformat(timespec="seconds") if dt else None


def clean_env():
    """HOME and PATH only. Inside an Orca worker the ORCA_* vars bind orca to that worker's Run; launchd has none of them, so scrub them
    here and every caller sees what launchd sees."""
    return {"HOME": HOME, "PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "LANG": "en_US.UTF-8"}


def run(argv, timeout=10):
    """Run a read-only command; (exit code, stdout). Replaced in tests."""
    p = subprocess.run(argv, capture_output=True, text=True, timeout=timeout, env=clean_env())
    return p.returncode, p.stdout



RUN = run


class NotChecked(Exception):
    pass


class Source:
    """The last value of one tile's collector and when it was read. read() never blocks on a stale value: it starts one refresh thread
    and returns what it has (on a first read with nothing cached, "not checked" with "first read in progress")."""

    def __init__(self, name, fn, ttl):
        self.name, self.fn, self.ttl = name, fn, ttl
        self.value, self.lock, self.busy = None, threading.Lock(), False

    def refresh(self):
        try:
            v = {"status": "ok", "read_at": iso(now_local()), "error": None, "data": self.fn()}
        except BaseException as e:  # noqa: BLE001  (a tile never takes the call down)
            v = {"status": "not checked", "read_at": iso(now_local()), "error": short_error(e), "data": None}
        with self.lock:
            self.value, self.at, self.busy = v, time.time(), False
        return v

    def read(self):
        background = not (SYNC or self.ttl == 0)
        with self.lock:
            if self.value is not None and time.time() - self.at < self.ttl:
                return self.value
            if background:
                if not self.busy:
                    self.busy = True
                    threading.Thread(target=self.refresh, name="aios-" + self.name, daemon=True).start()
                return self.value or {"status": "not checked", "read_at": None, "error": "first read in progress", "data": None}
        return self.refresh()

    def reset(self):
        with self.lock:
            self.value, self.busy = None, False


def short_error(e):
    if isinstance(e, SystemExit):
        return "board store stopped: %s" % (e.code,)
    msg = " ".join(str(e).split())[:240]
    return msg if isinstance(e, NotChecked) else "%s: %s" % (type(e).__name__, msg)


# ── needs you: Orca bot items that wait on you ──
STALE_S = 2 * 86400   # an item waiting on you this long shows red
WHERE = "Answer in Orca"


def orca_json(*args, timeout=10):
    code, out = RUN([ORCA] + list(args) + ["--json"], timeout)
    try:
        d = json.loads(out)
    except ValueError:
        raise NotChecked("orca %s exit %s, no JSON" % (" ".join(args), code))
    if not d.get("ok"):
        raise NotChecked("orca %s: %s" % (" ".join(args), ((d.get("error") or {}).get("message") or "not ok")[:200]))
    return d["result"]


def needs():
    """Every bot's items with status needs_you and a question, oldest first: the Orbit decide list (aios_orbit.waits_of), one row each,
    with the first question's prompt and options. The shell only shows them; you answer in Orca, in the bot's chat or item."""
    import aios_orbit   # imported here: aios_orbit imports this module
    bots = [b for b in orca_json("bot", "list").get("bots", []) if b.get("name") and not b.get("paused")]

    def items(b):
        try:
            return orca_json("bot", "item", "list", "--bot", b["name"]).get("items") or []
        except Exception:  # noqa: BLE001  (one bot that fails to read costs that bot its items, never the tile)
            return []
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        raw = [{"id": b.get("id") or b["name"], "name": b["name"], "items": its} for b, its in zip(bots, pool.map(items, bots))]
    waits = aios_orbit.waits_of(raw)
    now_ms = time.time() * 1000
    top = []
    for w in waits:
        q = (w["questions"] or [{}])[0]
        opts = q.get("options") or []
        rec = q.get("rec")
        top.append({"id": w["key"], "bot": w["bot"], "number": w["number"], "title": w["title"], "verb": q.get("prompt") or w["title"],
                    "options": ([opts[rec]] + [o for i, o in enumerate(opts) if i != rec]) if rec is not None else opts, "kind": "decision",
                    "red": bool(w["since"]) and now_ms - w["since"] >= STALE_S * 1000,
                    "updated_iso": iso(datetime.datetime.fromtimestamp(w["since"] / 1000, datetime.timezone.utc)) if w["since"] else None})
    working = [(b["name"], it) for b in raw for it in b["items"] if isinstance(it, dict) and it.get("status") == "in_progress"]
    return {"open": len(top), "top": top[:10], "fixing": len(working), "fixing_top": [it.get("title") or b for b, it in working[:3]],
            "sent": 0, "bots": len(bots), "where": WHERE}


# ── jobs: launchd agents ──
DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]


def calendar_dicts(p):
    sci = p.get("StartCalendarInterval")
    return [sci] if isinstance(sci, dict) else [d for d in (sci or []) if isinstance(d, dict)]


def next_calendar(dicts, now):
    """Earliest local time after now that one of launchd's StartCalendarInterval dicts matches (Weekday 0 and 7 are Sunday)."""
    base = now.replace(second=0, microsecond=0)
    for day in range(0, 370):
        d0 = base + datetime.timedelta(days=day)
        hits = []
        for d in dicts:
            if ("Month" in d and d["Month"] != d0.month) or ("Day" in d and d["Day"] != d0.day) \
                    or ("Weekday" in d and d["Weekday"] % 7 != d0.isoweekday() % 7):
                continue
            hits += [t for h in ([d["Hour"]] if "Hour" in d else range(24)) for m in ([d["Minute"]] if "Minute" in d else range(60))
                     for t in [d0.replace(hour=h, minute=m)] if t > now]
        if hits:
            return min(hits)
    return None


def fmt_time(h, m):
    return "%d:%02d" % (h, m)


def schedule_text(p):
    if p.get("KeepAlive"):
        return "always on"
    if p.get("StartInterval"):
        s = int(p["StartInterval"])
        return "every %d min" % (s // 60) if s < 3600 else "every %d h" % (s // 3600) if s % 3600 == 0 else "every %d min" % (s // 60)
    dicts = calendar_dicts(p)
    if dicts:
        days = sorted({d["Weekday"] % 7 for d in dicts if "Weekday" in d})
        times = sorted({(d.get("Hour", 0), d.get("Minute", 0)) for d in dicts})
        if not days or len(days) == 7:
            dayw = "daily"
        elif days == [1, 2, 3, 4, 5]:
            dayw = "Mon to Fri"
        else:
            dayw = ", ".join(DAYS[x] for x in days)
        if len(times) <= 2:
            return "%s %s" % (dayw, " and ".join(fmt_time(*t) for t in times))
        return "%s, %d times %s to %s" % (dayw, len(times), fmt_time(*times[0]), fmt_time(*times[-1]))
    if p.get("WatchPaths"):
        return "on file change"
    if p.get("RunAtLoad"):
        return "at login"
    return "on demand"


def launchctl_list():
    code, out = RUN(["/bin/launchctl", "list"], 10)
    if code != 0:
        raise NotChecked("launchctl list exit %s" % code)
    rows = {}
    for line in out.splitlines()[1:]:
        parts = line.split("\t")
        if len(parts) == 3:
            pid, status, label = parts
            rows[label] = {"pid": None if pid == "-" else int(pid), "status": None if status == "-" else int(status)}
    return rows


def read_plist(f):
    """A launchd plist as a dict. plistlib's XML parser is strict; launchd's (and plutil's) is not: a plist with a bare
    "&" that launchd loads and plistlib refuses. So fall back to plutil's re-encode, and if that fails too, keep the job with the error
    rather than drop it from the table."""
    try:
        with open(f, "rb") as fh:
            return plistlib.load(fh)
    except Exception as e:  # noqa: BLE001
        first = e
    try:
        code, out = RUN(["/usr/bin/plutil", "-convert", "xml1", "-o", "-", f], 10)
        if code == 0 and out:
            return plistlib.loads(out.encode("utf-8"))
    except Exception:  # noqa: BLE001
        pass
    return {"_error": "plist unreadable: %s" % type(first).__name__}


def jobs():
    now = now_local()
    plists = {}
    for d in PLIST_DIRS:
        for f in sorted(glob.glob(os.path.join(d, "*.plist"))):
            p = read_plist(f)
            label = p.get("Label") or os.path.basename(f)[:-6]
            if label.startswith(JOB_PREFIXES) and label not in plists:
                plists[label] = (p, f)
    loaded = launchctl_list()
    out = []
    for label, (p, f) in sorted(plists.items()):
        lc = loaded.get(label)
        logs = [x for x in (p.get("StandardOutPath"), p.get("StandardErrorPath")) if x]
        mt = [os.path.getmtime(x) for x in logs if os.path.exists(x)]
        last = datetime.datetime.fromtimestamp(max(mt)).astimezone() if mt else None
        nxt, approx = None, False
        if lc is not None and not p.get("KeepAlive"):
            if calendar_dicts(p):
                nxt = next_calendar(calendar_dicts(p), now)
            elif p.get("StartInterval") and last:
                nxt, approx = last + datetime.timedelta(seconds=int(p["StartInterval"])), True
                if nxt < now:
                    nxt = None
        status = None if lc is None else lc["status"]
        out.append({"label": label, "name": label.split(".", 2)[-1], "schedule": p.get("_error") or schedule_text(p),
                    "loaded": lc is not None, "running": bool(lc and lc["pid"]), "last_exit": status,
                    "signal": status is not None and status < 0, "last_log_iso": iso(last), "next_iso": iso(nxt), "next_approx": approx,
                    "installed": f.startswith(os.path.join(HOME, "Library", "LaunchAgents"))})
    return {"jobs": out}


SOURCES = {
    "needs": Source("needs", needs, 30),
    "jobs": Source("jobs", jobs, 30),
}


def warm():
    for s in SOURCES.values():
        s.read()


def reset():
    for s in SOURCES.values():
        s.reset()



def aggregate():
    """Every tile for GET /api/aios, plus the tab bar (aios.ini [aios] tabs) and whether this is the demo."""
    tiles = {"needs": SOURCES["needs"].read(), "jobs": SOURCES["jobs"].read()}
    return {"mode": config.mode(), "tabs": list(config.TABS), "tiles": tiles, "now_iso": iso(now_local())}
