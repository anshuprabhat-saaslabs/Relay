#!/bin/bash
#
# One-click installer for Relay.
#
# Works around Gatekeeper by clearing the quarantine flag macOS attaches to
# downloaded files — the same thing "right-click → Open" does by hand. This is
# needed only because the build is not yet notarised with a Developer ID.
#
# Do NOT run this on a work Mac managed by corporate security software (e.g.
# Cortex XDR) — a script that strips security attributes and side-loads an app
# is exactly what such tools are built to flag.

set -euo pipefail

APP_NAME="Relay.app"
DEST="/Applications/${APP_NAME}"

# The DMG mounts read-only; this script and the .app sit side by side on it.
HERE="$(cd "$(dirname "$0")" && pwd)"
SRC="${HERE}/${APP_NAME}"

say() { printf '\n\033[1m%s\033[0m\n' "$1"; }

if [[ ! -d "$SRC" ]]; then
  osascript -e 'display alert "Relay installer" message "Could not find Relay.app next to this installer. Open the .dmg first, then run this from inside it." as critical'
  exit 1
fi

say "Installing Relay…"

# Best-effort on the read-only source; the copy in /Applications is what counts.
xattr -dr com.apple.quarantine "$SRC" 2>/dev/null || true

if [[ -d "$DEST" ]]; then
  say "Removing the previous version…"
  rm -rf "$DEST"
fi

say "Copying to Applications…"
ditto "$SRC" "$DEST"

# The step that actually clears the "damaged"/blocked state: remove ONLY the
# quarantine attribute (surgical, unlike `xattr -cr` which wipes everything).
say "Clearing the download flag…"
xattr -dr com.apple.quarantine "$DEST" 2>/dev/null || true

say "Launching Relay…"
open "$DEST"

osascript -e 'display alert "Relay installed" message "Relay is in your Applications folder and now open. You can eject the disk image and finish setup in the app." as informational' >/dev/null 2>&1 || true

say "Done. Relay is in /Applications."
