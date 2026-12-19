#!/bin/bash
# Run the AIOS at login with launchd: fill __HOME__ and __AIOS__ in each plist beside this file, copy it to ~/Library/LaunchAgents and
# (re)load it. Add your own jobs here as com.aios.<name>.plist and the Jobs tab shows them.
#   launchd/install.sh            every plist in this folder
#   launchd/install.sh <label>    one, e.g. com.aios.shell
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
AIOS="$(dirname "$HERE")"
DOMAIN="gui/$(id -u)"
mkdir -p "$AIOS/state/log" "$HOME/Library/LaunchAgents"
for src in "$HERE"/*.plist; do
  label="$(basename "$src" .plist)"
  [ $# -gt 0 ] && [ "$1" != "$label" ] && continue
  dst="$HOME/Library/LaunchAgents/$label.plist"
  sed -e "s|__HOME__|$HOME|g" -e "s|__AIOS__|$AIOS|g" "$src" > "$dst"
  plutil -lint "$dst" >/dev/null
  launchctl bootout "$DOMAIN/$label" 2>/dev/null || true
  launchctl bootstrap "$DOMAIN" "$dst"
  echo "loaded $label from $dst"
done
