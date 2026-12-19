"""Two Orca plugin panels, Orbit and Vault Graph, run unchanged in the AIOS shell (its Orbit and Vault tabs).

Each panel is plain HTML + JS that talks to its Orca worker only through a global `orca` object. Outside Orca, aios/orca-shim.js defines
that object, and this module answers it:

  GET /aios/panel/<plugin>/            the plugin's panel/index.html, read in place from <plugins dir>/<plugin>/panel/, with the shim's
                                       <script> put before the panel's first script (so `orca` exists when the panel runs)
  GET /aios/panel/<plugin>/<file>      any other file in that panel/ folder, read in place. Nothing outside the two panel/ folders is served
                                       (resolve() takes realpath, so ../, %2e%2e and a symlink out are all refused)
  GET /api/panel/<plugin>/<method>?input=<json>
                                       one plugin.request, answered by aios_vault (graph.get, graph.open) or aios_orbit (orbit.snapshot ...)

Point [plugins] dir at your own plugin checkouts and a fix to either mod shows up here on the next load. No plugin file is ever written.

Read-only (v1): a request the worker can only honour by changing state or driving Orca (focus a pane, open a bot's chat, type an answer,
save a setting, reload) comes back {"ok": false, "read_only": true, "message": "... open this in Orca ..."}; the shim turns it into the
reply that panel shows (a card note, a settings message), never a silent success. graph.open names an obsidian:// URI for a note in the
graph and the shim opens it from the click; orbit.perf is a no-op.
"""
import hashlib, json, os

import aios_orbit, aios_vault, config

HOME = os.path.expanduser("~")
PLUGINS_DIR = config.PLUGINS_DIR   # aios.ini [plugins] dir: the repo's plugins/ copy, or your own Orca plugin checkouts
PANELS = ("orbit-panel", "vault-graph")
SHIM_TAG = '<script src="/aios/orca-shim.js" data-plugin="%s"></script>'
READ_ONLY_ORBIT = "Read-only in AIOS: do this in Orca's Orbit panel."
CSP = ("default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data: blob:; "
       "font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'")   # the panel's own files only; framed by the shell only
TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
         ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json; charset=utf-8", ".woff2": "font/woff2"}


class Refused(Exception):
    def __init__(self, code, msg):
        super().__init__(msg)
        self.code = code


def panel_dir(plugin):
    if plugin not in PANELS:
        raise Refused(404, "no such panel")
    return os.path.realpath(os.path.join(PLUGINS_DIR, plugin, "panel"))


def resolve(plugin, rel):
    """The real path of <plugin>/panel/<rel>, or Refused. rel is already URL-decoded by the caller."""
    root = panel_dir(plugin)
    if "\x00" in rel or rel.startswith("/") or "\\" in rel:
        raise Refused(403, "outside the panel folder")
    real = os.path.realpath(os.path.join(root, rel or "index.html"))
    if os.path.commonpath([real, root]) != root:
        raise Refused(403, "outside the panel folder")
    if not os.path.isfile(real):
        raise Refused(404, "not found")
    return real


def read_file(plugin, rel):
    """(bytes, content type) for one panel file; index.html gets the shim."""
    real = resolve(plugin, rel)
    ctype = TYPES.get(os.path.splitext(real)[1].lower())
    if not ctype:
        raise Refused(403, "not a panel file type")
    with open(real, "rb") as f:
        data = f.read()
    if real.endswith(".html"):
        data = inject_shim(data.decode("utf-8"), plugin).encode("utf-8")
    return data, ctype


def inject_shim(html, plugin):
    tag = SHIM_TAG % plugin
    i = html.find("<script")
    if i < 0:
        i = html.rfind("</body>")
    return html[:i] + tag + "\n    " + html[i:] if i >= 0 else html + tag


def read_only(message=READ_ONLY_ORBIT):
    return {"ok": False, "read_only": True, "message": message}


def graph_sig():
    """The worker's change signature (ids, kinds, edges), hashed: the shim's graph.changed poll compares it, then asks for the graph."""
    s = aios_vault.CACHE.get()
    sig = "%s\0%s\0%s" % ("\n".join(s["ids"]), ",".join(map(str, s["kind"])), ",".join(map(str, s["edges"])))
    return {"sig": hashlib.sha1(sig.encode("utf-8")).hexdigest(), "at": s["at"]}


def request(plugin, method, inp):
    """One plugin.request. Returns {"ok": True, "result": ...} or a read_only() refusal; raises Refused for an unknown plugin or method."""
    if plugin == "vault-graph":
        if method == "graph.get":
            return {"ok": True, "result": aios_vault.CACHE.get(force=(inp or {}).get("force") is True)}
        if method == "graph.sig":   # the shim's, not the worker's: a cheap "did it change" for the 2-minute graph.changed poll
            return {"ok": True, "result": graph_sig()}
        if method == "graph.open":
            return {"ok": True, "result": aios_vault.graph_open(inp)}
        if method == "graph.config.set":
            return read_only("Read-only in AIOS: change Vault Graph's settings in Orca.")
    elif plugin == "orbit-panel":
        if method == "orbit.snapshot":
            return {"ok": True, "result": aios_orbit.build()}
        if method == "orbit.motion.get":
            return {"ok": True, "result": {"motion": aios_orbit.motion()}}
        if method == "orbit.config.get":
            return {"ok": True, "result": {"config": aios_orbit.config()}}
        if method == "orbit.bots.get":
            s = aios_orbit.build()
            return {"ok": True, "result": {"on": s["settings"]["bots"], "items": s["bots"], "note": s["settings"]["botsNote"]}}
        if method == "orbit.seen":   # the away card, from what the builds logged (read-only: runs no orca command)
            return {"ok": True, "result": aios_orbit.seen(inp)}
        if method == "orbit.hover.get":   # the worker's screenshot hold for a hover card; never set outside Orca
            return {"ok": True, "result": {"hold": None}}
        if method == "orbit.perf":
            return {"ok": True, "result": {"ok": True}}
        if method == "orbit.focus":
            return read_only("Read-only in AIOS: focus this pane from Orbit in Orca.")
        if method == "orbit.bot.open":
            return read_only("Read-only in AIOS: open this bot's chat in Orca.")
        if method == "orbit.answer":
            return read_only("Read-only in AIOS: answer in Orca.")
        if method in ("orbit.config.set", "orbit.motion.set", "orbit.reload", "orbit.tray.set", "orbit.settings.set", "orbit.clock.set"):
            return read_only("Read-only in AIOS: change Orbit's settings in Orca.")
    else:
        raise Refused(404, "no such panel")
    raise Refused(404, "no such request: %s" % method)


def parse_input(raw):
    if raw in (None, ""):
        return None
    try:
        v = json.loads(raw)
    except ValueError:
        raise Refused(400, "input is not JSON")
    return v


def warm():
    """Build the vault graph once at server start, off the request thread (about 7 s on the real vault)."""
    import threading
    threading.Thread(target=lambda: _quiet(aios_vault.CACHE.get), name="aios-vault-warm", daemon=True).start()


def _quiet(fn):
    try:
        fn()
    except Exception:  # noqa: BLE001
        pass
