#!/usr/bin/env bash
# Builds dist/Nexus.app and dist/Nexus.dmg. Run on macOS with the Xcode command line tools.
set -euo pipefail
cd "$(dirname "$0")/.."

NODE_VERSION=24.24.0 # Node 24 LTS; change the hashes with it
SHA_arm64=a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14
SHA_x64=584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272

work=dist/work
app=dist/Nexus.app
res=$app/Contents/Resources
rm -rf "$work" "$app" dist/Nexus.dmg
mkdir -p "$work" "$app/Contents/MacOS" "$res/app"

for arch in arm64 x64; do
  tarball=node-v$NODE_VERSION-darwin-$arch.tar.gz
  curl -fsSL --retry 3 -o "$work/$tarball" "https://nodejs.org/dist/v$NODE_VERSION/$tarball"
  sha=SHA_$arch
  echo "${!sha}  $work/$tarball" | shasum -a 256 -c -
  mkdir "$work/node-$arch"
  tar -xzf "$work/$tarball" -C "$work/node-$arch" --strip-components=1
done
lipo -create "$work/node-arm64/bin/node" "$work/node-x64/bin/node" -output "$res/node"
cp "$work/node-arm64/LICENSE" "$res/NODE-LICENSE"

# The downloaded Node also runs npm, so the build needs no Node of its own.
host=arm64
[ "$(uname -m)" = arm64 ] || host=x64
node=$PWD/$work/node-$host/bin/node

for arch in arm64 x86_64; do
  swiftc -swift-version 5 -O -target "$arch-apple-macos13.0" -framework Cocoa -framework WebKit \
    mac/main.swift -o "$work/Nexus-$arch"
done
lipo -create "$work/Nexus-arm64" "$work/Nexus-x86_64" -output "$app/Contents/MacOS/Nexus"

cp -R server shared web examples package.json LICENSE "$res/app/"
mkdir "$work/deps"
cp package.json package-lock.json "$work/deps/"
(cd "$work/deps" && PATH="$(dirname "$node"):$PATH" "$node" ../node-$host/lib/node_modules/npm/bin/npm-cli.js \
  ci --omit=dev --ignore-scripts --no-audit --no-fund)
cp -R "$work/deps/node_modules" "$res/app/"

version=$("$node" -p 'require("./package.json").version')
sed "s/__VERSION__/$version/g" mac/Info.plist > "$app/Contents/Info.plist"

mkdir "$work/Nexus.iconset"
for size in 16 32 128 256 512; do
  sips -z $size $size mac/icon.png --out "$work/Nexus.iconset/icon_${size}x$size.png" >/dev/null
  sips -z $((size * 2)) $((size * 2)) mac/icon.png --out "$work/Nexus.iconset/icon_${size}x$size@2x.png" >/dev/null
done
iconutil -c icns "$work/Nexus.iconset" -o "$res/Nexus.icns"

# Sign inside out. Ad hoc unless SIGN_ID names a Developer ID certificate.
sign=(codesign --force --sign "${SIGN_ID:--}")
if [ -n "${SIGN_ID:-}" ]; then
  cat > "$work/node.entitlements" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>com.apple.security.cs.allow-jit</key><true/>
<key>com.apple.security.cs.allow-unsigned-executable-memory</key><true/>
<key>com.apple.security.automation.apple-events</key><true/>
</dict></plist>
PLIST
  # The activity log asks browsers for the address of the page in front, on the app's behalf.
  cat > "$work/app.entitlements" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>com.apple.security.automation.apple-events</key><true/>
</dict></plist>
PLIST
  sign+=(--options runtime --timestamp)
  "${sign[@]}" --entitlements "$work/node.entitlements" "$res/node"
else
  "${sign[@]}" "$res/node"
fi
while IFS= read -r -d '' addon; do "${sign[@]}" "$addon"; done < <(find "$res/app" -name '*.node' -print0)
if [ -n "${SIGN_ID:-}" ]; then "${sign[@]}" --entitlements "$work/app.entitlements" "$app"; else "${sign[@]}" "$app"; fi
codesign --verify --deep --strict "$app"

mkdir "$work/dmg"
ditto "$app" "$work/dmg/Nexus.app"
ln -s /Applications "$work/dmg/Applications"
hdiutil create -volname Nexus -srcfolder "$work/dmg" -format UDZO -ov dist/Nexus.dmg

if [ -n "${SIGN_ID:-}" ] && [ -n "${NOTARY_APPLE_ID:-}" ] && [ -n "${NOTARY_TEAM_ID:-}" ] && [ -n "${NOTARY_PASSWORD:-}" ]; then
  xcrun notarytool submit dist/Nexus.dmg --wait \
    --apple-id "$NOTARY_APPLE_ID" --team-id "$NOTARY_TEAM_ID" --password "$NOTARY_PASSWORD"
  xcrun stapler staple dist/Nexus.dmg
fi
rm -rf "$work"
echo "Built dist/Nexus.dmg ($version)"
