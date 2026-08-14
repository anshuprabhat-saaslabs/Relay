#!/usr/bin/env bash
#
# Build dist/Relay-<version>-<arch>.dmg
#
#   npm run dist            # current arch
#   ARCH=x64 npm run dist   # cross-build for Intel
#
# Why this exists instead of electron-builder's `dmg` target:
# electron-builder shells out to `hdiutil create -srcfolder <app>`, which fails
# with "Resource busy" on this machine — macOS starts scanning a freshly
# written .app bundle and holds it open while hdiutil is trying to snapshot it.
# Creating a blank image, mounting it, copying in with ditto, and force-
# detaching sidesteps the race. electron-builder still produces the .app.

set -euo pipefail

cd "$(dirname "$0")/.."

VERSION=$(node -p "require('./package.json').version")
ARCH="${ARCH:-$(uname -m)}"
[[ "$ARCH" == "arm64" ]] || ARCH="x64"

APP_DIR="dist/mac-$([[ $ARCH == arm64 ]] && echo arm64 || echo x64)"
APP="$APP_DIR/Relay.app"
# Plain "Relay.dmg" — the file people are handed should carry the product name
# and nothing else. Version and arch still live in the app's Info.plist, and an
# x64 build overwrites this rather than sitting alongside it.
DMG="dist/Relay.dmg"
STAGE_DMG="$(mktemp -d)/rw.dmg"
MOUNT="$(mktemp -d)/mnt"

echo "==> Building app bundle ($ARCH)"
npx electron-builder --mac dir --"$ARCH"

[[ -d "$APP" ]] || { echo "error: $APP was not produced"; exit 1; }

echo "==> Creating disk image"
SIZE=$(( $(du -sm "$APP" | cut -f1) + 120 ))
rm -f "$DMG"
hdiutil create -size "${SIZE}m" -fs APFS -volname "Relay" "$STAGE_DMG" >/dev/null

mkdir -p "$MOUNT"
hdiutil attach "$STAGE_DMG" -mountpoint "$MOUNT" -nobrowse -noverify >/dev/null

# Keep Spotlight off the staging volume so it isn't indexing while we detach.
mdutil -i off "$MOUNT" >/dev/null 2>&1 || true

echo "==> Populating"
ditto "$APP" "$MOUNT/Relay.app"
ln -s /Applications "$MOUNT/Applications"

# One-click installer that clears the quarantine flag, so the app installs on
# other Macs without the "damaged" wall. Only needed until the build is
# notarised with a Developer ID.
if [[ -f "build/dmg/Install Relay.command" ]]; then
  cp "build/dmg/Install Relay.command" "$MOUNT/"
  chmod +x "$MOUNT/Install Relay.command"
  echo "    added one-click installer"
fi
[[ -f "build/dmg/How to install.txt" ]] && cp "build/dmg/How to install.txt" "$MOUNT/"

sync
sleep 2
# -force because macOS grabs the volume the moment an .app lands on it.
hdiutil detach "$MOUNT" -force >/dev/null

echo "==> Compressing"
hdiutil convert "$STAGE_DMG" -format UDZO -imagekey zlib-level=9 -o "$DMG" >/dev/null
rm -f "$STAGE_DMG"

echo
echo "Built $DMG ($(du -h "$DMG" | cut -f1))"
echo
echo "NOTE: this build is unsigned. On another Mac, Gatekeeper will refuse to"
echo "open it until the quarantine flag is cleared:"
echo "    xattr -dr com.apple.quarantine /Applications/Relay.app"
echo "Signing and notarising with a Developer ID removes that step entirely."
