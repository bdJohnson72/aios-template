#!/usr/bin/env python3
"""Nothing shaped like someone's work data in this public template, in any commit: ticket keys, money, home paths, private IPs, tokens.

  python3 tools/privacy-sweep.py                 every version of every text file in the history
  python3 tools/privacy-sweep.py --bad-control   show that it catches one of each

It prints where a hit is and what kind, not the text, because CI logs are public. Shapes only: a person's name, or words inside a
screenshot, need a private word list and a reader, so the maintainer checks those before a release. Email addresses are
.github/email-guard.py's job.
"""
import re, subprocess, sys

SHAPES = [
    ("ticket key", r"\b[A-Z][A-Z0-9]{1,9}-\d{2,6}\b"),
    ("dollar figure", r"\$\s?\d[\d,.]*\s*[kKmM]?\b|\b\d[\d,]*\s?(?:USD|usd)\b"),
    ("home path", r"/Users/[A-Za-z]|/home/[a-z]|~/(?:memory|orca|code|learning|ObsidianVault)\b"),
    ("private ip", r"\b(?:10|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d+\.\d+(?:\.\d+)?\b"),
    ("token", r"\b(?:sk-[A-Za-z0-9]{10,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[abp]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b"),
]
SHAPES = [(kind, re.compile(shape)) for kind, shape in SHAPES]
FINE = [   # (path, text): read by a person and not work data
    (r"\.(py|mjs|js|html|css)$", r"UTF-8|UTF-16|ISO-8601|SHA-1|ABC-\d+"),
    (r"\.sh$", r"\$\d"),   # a shell script's arguments are not money
]


def git(*args):
    return subprocess.run(["git", *args], stdout=subprocess.PIPE, check=True).stdout


def hits(path, text):
    for n, line in enumerate(text.splitlines(), 1):
        for kind, shape in SHAPES:
            for m in shape.finditer(line):
                if not any(re.search(p, path) and re.fullmatch(t, m.group()) for p, t in FINE):
                    yield n, kind


def bad_control():
    planted = {   # in pieces, so the sweep does not find them in this file
        "ticket key": "PROJ" + "-1234", "dollar figure": "$" + "500,000", "home path": "/Use" + "rs/someone/notes",
        "private ip": "192." + "168.1.20", "token": "gh" + "p_" + "a" * 36}
    for kind, _ in SHAPES:
        if (1, kind) not in list(hits("README.md", "see " + planted[kind])):
            sys.exit("privacy sweep: BAD CONTROL FAILED, a planted %s passed" % kind)
    print("privacy sweep: bad control ok, it catches one of each: " + ", ".join(planted))


def main():
    if sys.argv[1:] == ["--bad-control"]:
        return bad_control()
    if git("rev-parse", "--is-shallow-repository").strip() != b"false":
        sys.exit("privacy sweep: this clone is shallow, so its history cannot be read. Run: git fetch --unshallow")
    files, found = {}, 0
    for commit in git("rev-list", "HEAD", "--branches", "--tags", "--remotes").decode().split():
        for entry in git("ls-tree", "-r", "-z", commit).decode().split("\0")[:-1]:
            meta, path = entry.split("\t", 1)
            files.setdefault((path, meta.split()[2]), commit)
    for (path, blob), commit in files.items():
        body = git("cat-file", "blob", blob)
        if b"\0" in body:
            continue   # an image
        for n, kind in hits(path, body.decode("utf-8", "replace")):
            print("%s:%d (commit %s): %s" % (path, n, commit[:7], kind), file=sys.stderr)
            found += 1
    if found or not files:
        sys.exit("privacy sweep: FAILED, %d hits in %d file versions" % (found, len(files)))
    print("privacy sweep: ok (%d file versions)" % len(files))


if __name__ == "__main__":
    main()
