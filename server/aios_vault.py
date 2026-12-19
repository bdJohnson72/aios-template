"""The Vault Graph plugin's worker, read-only, for the AIOS shell's Vault tab (GET /api/panel/vault-graph/graph.get).

A Python port of the Vault Graph plugin's src/vault.ts (parsing and graph building) and the scan in src/worker.ts, so the panel's own
code (panel/graph.js, served in place) gets the very Snapshot the Orca worker posts: { ids, kinds, kind, edges, notes, ghosts, at, root,
filter, truncated, ms }.

Nothing here writes: the vault is read, and graph.open only hands back an obsidian:// URI for a note that is in the graph (the browser opens
it; the worker runs `open`). The colours are the panel's (graph.js color()), from each node's kind, so they match by construction.
"""
import json, os, re, stat as _st, threading, time
from urllib.parse import quote, unquote

import config

HOME = os.path.expanduser("~")
DEFAULT_ROOT = os.path.join(HOME, "ObsidianVault")
OBSIDIAN_REGISTRY = os.path.join(HOME, "Library", "Application Support", "obsidian", "obsidian.json")
PLUGIN_STORAGE = os.path.join(HOME, "Library", "Application Support", "orca", "plugins-data", "local.vault-graph", "storage.json")
SKIP_DIRS = {"node_modules", "__pycache__"}   # and every dot folder (.obsidian, .trash, .git)
MAX_FILES = 20000
MAX_BYTES = 2 * 1024 * 1024
RESCAN_S = 120   # the worker's RESCAN_MS: a graph older than this is rebuilt on the next request

ATTACHMENT = re.compile(r"\.(png|jpe?g|gif|svg|webp|pdf|mp4|mov|mp3|wav|canvas|base|excalidraw)$", re.I)


# ── vault.ts ──
def parse_graph_search(search):
    """Obsidian's graph search string, the parts the plugin honours: -path:"x" and -tag:x."""
    paths = [m.group(1) if m.group(1) is not None else m.group(2) for m in re.finditer(r'-path:(?:"([^"]*)"|(\S+))', search)]
    tags = [m.group(1).lower() for m in re.finditer(r"-tag:#?(\S+)", search)]
    return {"excludePaths": paths, "excludeTags": tags}


def _unquote(v):
    return re.sub(r"""^["']|["']$""", "", v)


def frontmatter(text):
    if not text.startswith("---"):
        return {"type": None, "tags": []}
    end = text.find("\n---", 3)
    if end < 0:
        return {"type": None, "tags": []}
    lines = text[3:end].split("\n")
    typ, tags, i = None, [], 0
    while i < len(lines):
        line = lines[i]
        t = re.match(r"^type:\s*(.*)$", line)
        if t:
            v = _unquote(t.group(1).strip())
            typ = v.lower() if v and "|" not in v else None
        g = re.match(r"^tags:\s*(.*)$", line)
        if g:
            v = g.group(1).strip()
            if v.startswith("["):
                tags += v[1:-1].split(",")
            elif v:
                tags.append(v)
            else:
                while i + 1 < len(lines) and re.match(r"^\s*-\s", lines[i + 1]):
                    i += 1
                    tags.append(re.sub(r"^\s*-\s*", "", lines[i]))
        i += 1
    tags = [re.sub(r"^#", "", _unquote(s.strip())).lower() for s in tags]
    return {"type": typ, "tags": [s for s in tags if s]}


def _decode_uri_component(s):   # JS decodeURIComponent throws on a bad escape; the worker would then fail the scan, so keep it as is
    try:
        return unquote(s, errors="strict")
    except UnicodeDecodeError:
        return s


def link_targets(text):
    out = []
    for m in re.finditer(r"!?\[\[([^\]|#^\n]*)[^\]\n]*\]\]", text):
        t = m.group(1).strip()
        if t:
            out.append(t)
    for m in re.finditer(r"\]\(([^)\s]+\.md)\)", text):
        if not re.match(r"^[a-z]+:", m.group(1), re.I):
            out.append(_decode_uri_component(m.group(1)))
    return out


def strip_md(p):
    return re.sub(r"\.md$", "", p, flags=re.I)


def base(p):
    return p[p.rfind("/") + 1:]


def dir_of(p):
    return p[:p.rfind("/")] if "/" in p else ""


class Resolver:
    """Obsidian's link resolution: a path-qualified link by path suffix, a bare name by file name (case-insensitive), the shortest path
    winning a tie; relative markdown links from the source's folder."""

    def __init__(self, rels):
        self.by_name, self.by_path = {}, {}
        for rel in rels:
            key = strip_md(rel).lower()
            self.by_path[key] = rel
            self.by_name.setdefault(base(key), []).append(rel)
        for lst in self.by_name.values():
            lst.sort(key=lambda r: (len(r), r.lower(), r))   # TS: length, then localeCompare (case-folded first, like this)

    def resolve(self, target, frm):
        t = strip_md(target.replace("\\", "/")).lower()
        if t.startswith("./") or t.startswith("../"):
            parts = [x for x in dir_of(frm).lower().split("/") if x]
            for seg in t.split("/"):
                if seg == "..":
                    if parts:
                        parts.pop()
                elif seg != ".":
                    parts.append(seg)
            t = "/".join(parts)
        t = re.sub(r"^/+", "", t)
        exact = self.by_path.get(t)
        if exact:
            return exact
        if "/" in t:
            for r in self.by_name.get(base(t), []):
                if strip_md(r).lower().endswith("/" + t):
                    return r
            return None
        lst = self.by_name.get(t)
        return lst[0] if lst else None


def excluded(rel, tags, flt):
    for p in flt["excludePaths"]:
        if p and (rel == p.rstrip("/") or rel.startswith(p if p.endswith("/") else p + "/")):
            return True
    return any(t == x or t.startswith(x + "/") for t in tags for x in flt["excludeTags"])


def build_graph(files, flt, show_unresolved=True):
    kept = []
    for f in files:
        fm = frontmatter(f["text"])
        if not excluded(f["rel"], fm["tags"], flt):
            kept.append({"rel": f["rel"], "text": f["text"], "type": fm["type"]})
    resolver = Resolver([f["rel"] for f in files])
    index, nodes = {}, []
    for i, k in enumerate(kept):
        index[k["rel"]] = i
        nodes.append({"id": k["rel"], "label": strip_md(base(k["rel"])), "kind": k["type"] or "note", "folder": dir_of(k["rel"]), "ghost": False, "degree": 0})
    seen, edges = set(), []

    def add(a, b):
        if a == b:
            return
        key = (a, b) if a < b else (b, a)
        if key in seen:
            return
        seen.add(key)
        edges.append([a, b])
        nodes[a]["degree"] += 1
        nodes[b]["degree"] += 1
    excluded_rels = {f["rel"] for f in files if f["rel"] not in index}
    for k in kept:
        frm = index[k["rel"]]
        for target in link_targets(k["text"]):
            if ATTACHMENT.search(target):
                continue
            rel = resolver.resolve(target, k["rel"])
            if rel:
                if rel not in excluded_rels:
                    add(frm, index[rel])
                continue
            if not show_unresolved:
                continue
            if excluded(strip_md(target), [], flt):
                continue
            ghost_key = "ghost:" + strip_md(target).lower()
            g = index.get(ghost_key)
            if g is None:
                g = len(nodes)
                index[ghost_key] = g
                nodes.append({"id": "ghost:" + strip_md(target), "label": strip_md(base(target)), "kind": "unresolved", "folder": "", "ghost": True, "degree": 0})
            add(frm, g)
    return {"nodes": nodes, "edges": edges, "notes": len(kept), "ghosts": len(nodes) - len(kept)}


def to_wire(g):
    kinds, kind_index, kind = [], {}, []
    for n in g["nodes"]:
        if n["kind"] not in kind_index:
            kind_index[n["kind"]] = len(kinds)
            kinds.append(n["kind"])
        kind.append(kind_index[n["kind"]])
    return {"ids": [n["id"] for n in g["nodes"]], "kinds": kinds, "kind": kind, "edges": [x for e in g["edges"] for x in e],
            "notes": g["notes"], "ghosts": g["ghosts"]}


# ── worker.ts: the scan ──
def _js_code_unit_key(name):   # Array.prototype.sort() with no comparator: UTF-16 code units, which for the BMP is code points
    return name.encode("utf-16-be")


def scan_vault(root):
    """Every .md under root, following symlinked folders once each, in the worker's order (readdir sorted, depth first)."""
    files, seen_dirs, state = [], set(), {"truncated": False}

    def walk(abs_path, rel):
        if not os.path.exists(abs_path):   # the worker's realpath() rejects a missing or dangling path
            return
        real = os.path.realpath(abs_path)
        if real in seen_dirs:
            return
        seen_dirs.add(real)
        try:
            entries = os.listdir(abs_path)
        except OSError:
            return
        for name in sorted(entries, key=_js_code_unit_key):
            if len(files) >= MAX_FILES:
                state["truncated"] = True
                return
            if name.startswith(".") or name in SKIP_DIRS:
                continue
            child_abs = os.path.join(abs_path, name)
            child_rel = rel + "/" + name if rel else name
            try:
                st = os.stat(child_abs)   # follows symlinks
            except OSError:
                continue
            if _st.S_ISDIR(st.st_mode):
                walk(child_abs, child_rel)
            elif _st.S_ISREG(st.st_mode) and name.lower().endswith(".md"):
                try:
                    with open(child_abs, encoding="utf-8", errors="replace") as f:
                        text = f.read()
                except OSError:
                    continue
                files.append({"rel": child_rel, "text": text[:MAX_BYTES] if len(text) > MAX_BYTES else text})
    walk(root, "")
    return files, state["truncated"]


def read_json(path):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def plugin_config():
    """The plugin's own saved config (Orca's plugins-data storage), read only: { root?, showUnresolved? }."""
    d = read_json(PLUGIN_STORAGE) or {}
    c = d.get("config") if isinstance(d, dict) else None
    return c if isinstance(c, dict) else {}


def build(root=None, show_unresolved=None):
    t0 = time.time()
    cfg = plugin_config()
    root = root or config.VAULT or cfg.get("root") or DEFAULT_ROOT   # aios.ini [vault] path, then the plugin's own setting
    settings = read_json(os.path.join(root, ".obsidian", "graph.json")) or {}
    search = settings.get("search") if isinstance(settings.get("search"), str) else ""
    if show_unresolved is None:
        show_unresolved = cfg["showUnresolved"] if isinstance(cfg.get("showUnresolved"), bool) else settings.get("hideUnresolved") is not True
    try:   # the worker's scan swallows a folder it cannot read; the root itself must read, or the panel says why instead of an empty sky
        os.listdir(root)
    except OSError as e:
        raise OSError("the vault at %s is not readable: %s" % (root, e.strerror or e))
    files, truncated = scan_vault(root)
    g = build_graph(files, parse_graph_search(search), show_unresolved)
    snap = to_wire(g)
    snap.update({"at": int(time.time() * 1000), "root": root, "filter": search, "truncated": truncated, "ms": int((time.time() - t0) * 1000)})
    return snap


class Cache:
    """The worker's `last`: one build at a time; a request blocks on the first build (the panel shows "could not read the vault" on an
    error and does not ask again for two minutes), and a graph older than RESCAN_S is rebuilt on the next request."""

    def __init__(self):
        self.lock, self.last, self.built = threading.Lock(), None, 0.0

    def get(self, force=False):
        with self.lock:
            if self.last is None or force or time.time() - self.built > RESCAN_S:
                self.last, self.built = build(), time.time()
            return self.last

    def peek(self):
        """The worker's `last ?? refresh(false)`: the graph already built, even if older than RESCAN_S (graph.open must not wait on a rebuild:
        the browser only opens obsidian:// inside the click's user activation)."""
        return self.last if self.last is not None else self.get()

    def reset(self):
        with self.lock:
            self.last, self.built = None, 0.0


CACHE = Cache()


def obsidian_vault_path(root):
    reg = read_json(OBSIDIAN_REGISTRY) or {}
    real_root = os.path.realpath(root)
    for v in (reg.get("vaults") or {}).values():
        p = (v or {}).get("path")
        if isinstance(p, str) and os.path.realpath(p) == real_root:
            return p
    return root


def obsidian_uri(vault_path, rel):
    return "obsidian://open?path=" + quote("%s/%s" % (vault_path.rstrip("/"), rel), safe="-_.!~*'()")   # encodeURIComponent's safe set


def graph_open(inp):
    """graph.open, read-only: the worker runs `open <uri>`; here the server only names the URI, for a note in the current graph, and the
    shim opens it from the click (the browser hands obsidian:// to Obsidian; nothing on this Mac is changed)."""
    nid = str((inp or {}).get("id") or "")
    snap = CACHE.peek()
    if nid.startswith("ghost:") or nid not in snap["ids"]:
        return {"opened": False, "reason": "not a note in the graph"}
    return {"opened": False, "reason": "open it from the browser", "uri": obsidian_uri(obsidian_vault_path(snap["root"]), nid)}
