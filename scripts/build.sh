#!/usr/bin/env bash
# Build LumenFrame: web app -> app/dist, then package with service/ into release/*.ipk
# Usage: ./scripts/build.sh            (from anywhere)
#        ./scripts/build.sh --install  (also installs to the TV; needs ares device set up)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

INSTALL=0
[[ "${1:-}" == "--install" ]] && INSTALL=1

need() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Missing '$1'. $2" >&2
    exit 1
  fi
}
need node "Install Node.js 20 from https://nodejs.org or: brew install node"
need npm  "Comes with Node.js."
need ares-package "Install the webOS CLI: npm install -g @webos-tools/cli"

echo "==> Installing app dependencies"
if [[ -f app/package-lock.json ]]; then
  npm --prefix app ci
else
  npm --prefix app install
fi

echo "==> Building web app"
npm --prefix app run build

echo "==> Copying icons"
cp app/public/icon.png app/public/largeIcon.png app/dist/

echo "==> Checking service"
node --check service/service.js

echo "==> Packaging .ipk"
mkdir -p release
rm -f release/*.ipk
ares-package app/dist service --no-minify -o release/

IPK="$(ls release/*.ipk | head -n 1)"
echo "==> Built: $ROOT/$IPK"

if [[ $INSTALL -eq 1 ]]; then
  need ares-install "Install the webOS CLI, then run ares-setup-device."
  need ares-launch "Install the webOS CLI, then run ares-setup-device."
  DEVICE="${LUMEN_DEVICE:-lgtv}"
  APP_ID="com.lumenframe.slideshow"
  echo "==> Installing to device '$DEVICE'"
  ares-install -d "$DEVICE" -r "$APP_ID" 2>/dev/null || true
  ares-install -d "$DEVICE" "$IPK"
  ares-launch -d "$DEVICE" "$APP_ID"
  echo "==> Launched on $DEVICE"
fi
