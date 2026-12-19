"""The AIOS settings: one file, aios.ini at the repo root (AIOS_CONFIG points elsewhere). Every module reads its knobs from here.

Each value has a default, so a missing aios.ini runs the demo. Paths may start with ~ and relative paths are relative to the repo root.
"""
import configparser, os, shutil

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PATH = os.environ.get("AIOS_CONFIG") or os.path.join(ROOT, "aios.ini")
ALL_TABS = ("home", "needs", "orbit", "vault", "jobs")

_cp = configparser.ConfigParser(inline_comment_prefixes=(";", "#"))
_cp.read(PATH, encoding="utf-8")


def get(section, key, default=""):
    return _cp.get(section, key, fallback=default).strip()


def path(section, key, default=""):
    v = get(section, key, default)
    if not v:
        return ""
    v = os.path.expanduser(v)
    return v if os.path.isabs(v) else os.path.join(ROOT, v)


def paths(section, key, default=""):
    out = []
    for v in get(section, key, default).split(","):
        v = os.path.expanduser(v.strip())
        if v:
            out.append(v if os.path.isabs(v) else os.path.join(ROOT, v))
    return out


PORT = int(os.environ.get("AIOS_PORT") or get("aios", "port", "7787"))
TABS = [t for t in (x.strip() for x in get("aios", "tabs", ",".join(ALL_TABS)).split(",")) if t in ALL_TABS] or list(ALL_TABS)
ORCA = path("orca", "bin", "/Applications/Orca.app/Contents/Resources/bin/orca")
JOB_PREFIXES = tuple(p.strip() for p in get("jobs", "label_prefixes", "com.aios.").split(",") if p.strip())
PLIST_DIRS = paths("jobs", "plist_dirs", "~/Library/LaunchAgents, launchd")
VAULT = path("vault", "path", "")        # empty: the vault Obsidian has open, else none
PLUGINS_DIR = path("plugins", "dir", "plugins")


def mode():
    """demo | live. auto (the default) is live when the orca CLI exists on this machine, else demo. AIOS_MODE overrides the file."""
    m = (os.environ.get("AIOS_MODE") or get("aios", "mode", "auto")).lower()
    if m in ("demo", "live"):
        return m
    return "live" if os.path.isfile(ORCA) or shutil.which("orca") else "demo"
