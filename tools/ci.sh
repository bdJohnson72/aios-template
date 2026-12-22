#!/usr/bin/env bash
# Every check a push must pass, in one command: CI runs this file on macOS and Linux (.github/workflows/ci.yml), and so can you.
#
#   tools/ci.sh        # PYTHON=/usr/bin/python3 picks the Python
#
# The tests run the shell on its demo data, so no Orca, bots or notes are needed. A test that skips, or no tests at all, fails the run.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
python=${PYTHON:-python3}

log=$(mktemp)
trap 'rm -f "$log"' EXIT

echo "== tests ($("$python" --version))"
"$python" -m unittest discover -v tests 2>&1 | tee "$log"
grep -qE '^Ran [1-9][0-9]* tests?' "$log" || { echo "FAILED: no tests ran" >&2; exit 1; }
if grep -E '\.\.\. (skipped|expected failure)' "$log"; then
  echo "FAILED: the tests above must run here, not skip" >&2
  exit 1
fi

echo "== launchd files"
bash -n launchd/install.sh
"$python" - launchd/*.plist demo/launchd/*.plist <<'PY'
import plistlib, sys
for path in sys.argv[1:]:
    with open(path, "rb") as f:
        assert plistlib.load(f)["Label"], path
print("%d plists parse" % len(sys.argv[1:]))
PY

echo "== privacy sweep"
"$python" tools/privacy-sweep.py --bad-control
"$python" tools/privacy-sweep.py

echo "== all checks passed"
