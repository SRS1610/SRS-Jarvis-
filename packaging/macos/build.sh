#!/bin/bash
# Builds Jarvis.app and a disk image for the Mac it runs on (Apple silicon or Intel):
#   dist/macos/Jarvis.app
#   dist/macos/Jarvis-<version>-<apple-silicon|intel>.dmg
# The app carries its own Python (with the API) and Node.js (with the web app), so the Mac it is
# opened on needs nothing installed. It is signed ad hoc, not with an Apple developer certificate.
#
# Needs: macOS 12 or later, Xcode or its command-line tools (swiftc, codesign, hdiutil), Node.js 22
# (node and npm) and uv (https://docs.astral.sh/uv/). usage: packaging/macos/build.sh [version]
set -euo pipefail

[ "$(uname)" = Darwin ] || { echo "Build Jarvis for Mac on a Mac." >&2; exit 1; }
for tool in swiftc codesign hdiutil iconutil sips node npm uv; do
  command -v "$tool" >/dev/null || { echo "Missing: $tool" >&2; exit 1; }
done

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
VERSION=${1:-0.1.0}
ARCH=$(uname -m)                       # arm64 or x86_64
case "$ARCH" in arm64) KIND=apple-silicon ;; x86_64) KIND=intel ;; *) echo "Unknown architecture $ARCH" >&2; exit 1 ;; esac
case "$ARCH" in arm64) PLATFORM=aarch64-apple-darwin ;; *) PLATFORM=x86_64-apple-darwin ;; esac
PYTHON_VERSION=3.12
OLDEST_MACOS=12.0
# Packages are chosen, and anything compiled is built, for the oldest macOS the app supports, not for the
# build machine's (a package made for macOS 14 does not load on 12).
export MACOSX_DEPLOYMENT_TARGET=$OLDEST_MACOS

OUT="$ROOT/dist/macos"
APP="$OUT/Jarvis.app"
RES="$APP/Contents/Resources"
rm -rf "$OUT"
mkdir -p "$APP/Contents/MacOS" "$RES"

echo "== Python $PYTHON_VERSION with the Jarvis API"
# uv installs a relocatable CPython build (python-build-standalone); a copy of it goes into the app.
export UV_PYTHON_PREFERENCE=only-managed
uv python install "$PYTHON_VERSION"
PY=$(uv python find "$PYTHON_VERSION")
PYHOME=$(cd "$(dirname "$PY")/.." && pwd -P)
cp -R "$PYHOME" "$RES/python"
STDLIB="$RES/python/lib/python$PYTHON_VERSION"
rm -f "$STDLIB/EXTERNALLY-MANAGED"  # this copy belongs to the app, which installs into it
rm -rf "$STDLIB/test" "$STDLIB/idlelib" "$STDLIB/tkinter" "$STDLIB/turtledemo" "$RES/python/share"
uv pip install --python "$RES/python/bin/python3" --python-platform "$PLATFORM" --no-cache "$ROOT/backend"
# Byte-code for the standard library and every installed package is written now, valid whatever the
# files' dates, because nothing may write inside a signed app later.
"$RES/python/bin/python3" -m compileall -q -j 0 --invalidation-mode unchecked-hash "$STDLIB" >/dev/null || true
PYTHONDONTWRITEBYTECODE=1 JARVIS_NO_ENV_FILE=1 "$RES/python/bin/python3" -c "import app.main, uvicorn; print('The API imports')"

echo "== Web app"
cd "$ROOT/frontend"
npm ci --no-audit --no-fund
NEXT_OUTPUT=standalone NEXT_TELEMETRY_DISABLED=1 npm run build
mkdir -p "$RES/web/.next"
cp -R .next/standalone/. "$RES/web/"
cp -R .next/static "$RES/web/.next/static"
cp -R public "$RES/web/public"
cp "$(command -v node)" "$RES/node"   # one self-contained executable
chmod 755 "$RES/node"
cd "$ROOT"

echo "== Launcher"
swiftc -O -parse-as-library -target "$ARCH-apple-macos$OLDEST_MACOS" -o "$APP/Contents/MacOS/Jarvis" "$HERE/Jarvis.swift"
sed "s/__VERSION__/$VERSION/g" "$HERE/Info.plist" > "$APP/Contents/Info.plist"
plutil -lint "$APP/Contents/Info.plist"
printf 'APPL????' > "$APP/Contents/PkgInfo"
cp "$HERE/jarvis.env" "$RES/jarvis.env"

echo "== Icon"
ICONSET="$OUT/Jarvis.iconset"
mkdir -p "$ICONSET"
swift "$HERE/make-icon.swift" "$ROOT/frontend/public/avatar/jarvis-portrait.webp" "$OUT/icon-1024.png"
for s in 16 32 128 256 512; do
  sips -z "$s" "$s" "$OUT/icon-1024.png" --out "$ICONSET/icon_${s}x${s}.png" >/dev/null
  sips -z $((s * 2)) $((s * 2)) "$OUT/icon-1024.png" --out "$ICONSET/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$RES/Jarvis.icns"
rm -rf "$ICONSET"

echo "== Every program and library runs on macOS $OLDEST_MACOS"
# The lowest macOS each Mach-O file was built for (LC_BUILD_VERSION minos, or the older
# LC_VERSION_MIN_MACOSX version). One file newer than the app's minimum would fail on an older Mac.
minimums=$(find "$APP" -type f \( -perm -u+x -o -name '*.so' -o -name '*.dylib' -o -name '*.node' \) -print0 |
  while IFS= read -r -d '' f; do
    file -b "$f" | grep -q 'Mach-O' || continue
    v=$(otool -l "$f" | awk '/LC_BUILD_VERSION/ { want = "minos" } /LC_VERSION_MIN_MACOSX/ { want = "version" }
      want != "" && $1 == want && !seen { print $2; seen = 1 }')
    printf '%s\t%s\n' "${v:-unknown}" "${f#"$APP"/}"
  done)
checked=$(printf '%s\n' "$minimums" | grep -c . || true)
if [ "$checked" -lt 20 ]; then
  echo "Only $checked programs and libraries were found to check; the app looks incomplete." >&2
  exit 1
fi
too_new=$(printf '%s\n' "$minimums" | awk -F'\t' -v oldest="$OLDEST_MACOS" '
  function newer(a, b,  x, y) { split(a, x, "."); split(b, y, "."); return x[1] + 0 > y[1] + 0 || (x[1] + 0 == y[1] + 0 && x[2] + 0 > y[2] + 0) }
  $1 == "unknown" || newer($1, oldest)' | sort -u)
if [ -n "$too_new" ]; then
  echo "These need a newer macOS than $OLDEST_MACOS, or do not say which they need:" >&2
  echo "$too_new" >&2
  exit 1
fi
newest=$(printf '%s\n' "$minimums" | cut -f1 | sort -t. -k1,1n -k2,2n | tail -1)
echo "$checked programs and libraries checked; the most recent macOS any of them needs is $newest."

echo "== Signing (ad hoc)"
# Code inside the app that carries no signature gets an ad hoc one (Apple silicon runs nothing unsigned),
# then the app is sealed as a whole.
find "$RES" -type f \( -perm -u+x -o -name '*.so' -o -name '*.dylib' -o -name '*.node' \) -print0 |
  while IFS= read -r -d '' f; do
    if file -b "$f" | grep -q 'Mach-O' && ! codesign --verify "$f" 2>/dev/null; then
      codesign --force --sign - --timestamp=none "$f"
    fi
  done
codesign --force --sign - --timestamp=none "$APP"
codesign --verify --strict --verbose=2 "$APP"

echo "== Disk image"
STAGE="$OUT/dmg"
mkdir -p "$STAGE"
ditto "$APP" "$STAGE/Jarvis.app"
ln -s /Applications "$STAGE/Applications"
cp "$HERE/Read me first.txt" "$STAGE/"
DMG="$OUT/Jarvis-$VERSION-$KIND.dmg"
hdiutil create -volname "Jarvis" -srcfolder "$STAGE" -fs HFS+ -format UDZO -ov "$DMG"
rm -rf "$STAGE"
hdiutil verify "$DMG"

du -sh "$APP" "$DMG"
echo "Built $DMG"
