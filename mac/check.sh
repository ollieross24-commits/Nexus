#!/usr/bin/env bash
# Proves dist/Nexus.dmg installs and runs the way a person would use it. Run on macOS after mac/build.sh.
set -euo pipefail
cd "$(dirname "$0")/.."

id=io.github.ollieross24-commits.nexus
installed=/Applications/Nexus.app
server='Nexus\.app/Contents/Resources/app/server/index\.js'

fail() { echo "FAIL: $*" >&2; exit 1; }
ok() { echo "ok: $*"; }
wait_for() { # seconds, command...
  local end=$((SECONDS + $1))
  shift
  until "$@"; do
    [ $SECONDS -lt $end ] || return 1
    sleep 0.5
  done
}
app_pid() { pgrep -x Nexus | head -n 1; }
server_pid() { pgrep -f "$server" | head -n 1; }
server_gone() { ! pgrep -f "$server" >/dev/null; }
app_gone() { ! pgrep -x Nexus >/dev/null; }
server_port() {
  local pid
  pid=$(server_pid) || return 1
  lsof -nP -a -p "$pid" -iTCP -sTCP:LISTEN -Fn 2>/dev/null | sed -n 's/^n.*://p' | head -n 1
}
answers() {
  port=$(server_port) || return 1
  [ -n "$port" ] && curl -fs "http://localhost:$port/api/state" -o "$tmp/state.json"
}
connected() { lsof -nP -a -p "$(server_pid)" -iTCP -sTCP:ESTABLISHED >/dev/null 2>&1; }

[ -f dist/Nexus.dmg ] || fail "dist/Nexus.dmg is missing. Run mac/build.sh first."
[ ! -e "$installed" ] || fail "$installed already exists. Move it away first, so this check does not overwrite it."
app_gone || fail "Nexus is already running. Quit it first."
server_gone || fail "A Nexus app server is already running."

tmp=$(mktemp -d)
saved=$(defaults read $id folder 2>/dev/null || true)
cleanup() {
  pkill -9 -x Nexus 2>/dev/null || true
  pkill -9 -f "$server" 2>/dev/null || true
  hdiutil detach "$tmp/mount" -quiet 2>/dev/null || true
  hdiutil detach /tmp/nexus-disk -quiet 2>/dev/null || true
  rm -rf "$installed" "$tmp"
  if [ -n "$saved" ]; then defaults write $id folder "$saved"; else defaults delete $id folder 2>/dev/null || true; fi
}
trap cleanup EXIT

mkdir "$tmp/mount" "$tmp/check-vault"
printf '# Installer check\n\nOne note.\n' > "$tmp/check-vault/Installer check.md"

hdiutil attach dist/Nexus.dmg -nobrowse -readonly -mountpoint "$tmp/mount" -quiet || fail "the dmg did not mount"
[ -L "$tmp/mount/Applications" ] || fail "the dmg has no Applications link"
hdiutil detach "$tmp/mount" -quiet || fail "the dmg did not unmount"

# Install with the lines from the README, so they are known to work. Only the address is swapped for this build.
sed -n '/^curl .*Nexus\.dmg/,/^```/p' README.md | sed -e '/^```/d' -e "s|https://[^ ]*|file://$PWD/dist/Nexus.dmg|" > "$tmp/install.sh"
grep -q '^ditto' "$tmp/install.sh" || fail "the README has no install lines"
bash -e "$tmp/install.sh" || fail "the install lines in the README do not work"
[ -d "$installed" ] || fail "the install lines in the README did not install the app"
xattr -r "$installed" | grep -q com.apple.quarantine && fail "the installed app is marked as downloaded, so macOS would block it"
codesign --verify --deep --strict "$installed" || fail "the installed app has a broken signature"
ok "installed with the lines from the README"

for binary in "$installed/Contents/MacOS/Nexus" "$installed/Contents/Resources/node"; do
  archs=$(lipo -archs "$binary")
  [[ $archs == *arm64* && $archs == *x86_64* ]] || fail "$binary has only: $archs"
done
ok "app and node are universal"

defaults write $id folder "$tmp/check-vault"
open "$installed"
wait_for 30 answers || fail "the server did not answer within 30 seconds of opening the app"
grep -q '"vault":"check-vault"' "$tmp/state.json" || fail "the server is not showing the saved folder"
grep -q 'Installer check' "$tmp/state.json" || fail "the server does not list the note"
ok "server answers on port $port with the note"

# Keep-alive requests end after 5 seconds. What stays open is the page's event stream.
sleep 8
wait_for 15 connected || fail "no page is connected to the server, so the window did not load it"
ok "the page in the window is connected"
screencapture -x dist/screenshot.png || fail "could not take a screenshot"
swift mac/read-screen.swift dist/screenshot.png > "$tmp/screen.txt" || fail "could not read the screenshot"
sed 's/^/  on screen: /' "$tmp/screen.txt"
grep -q 'Installer check' "$tmp/screen.txt" || fail "the window does not show the note"
grep -Eq 'Brain,? +1' "$tmp/screen.txt" || fail "the window does not show the body"
ok "the window shows the note and the body"

osascript -e "tell application id \"$id\" to quit" || fail "could not ask the app to quit"
wait_for 15 app_gone || fail "the app did not quit"
wait_for 10 server_gone || fail "the server outlived a normal quit"
ok "quitting stops the server"

open "$installed"
wait_for 30 answers || fail "the server did not answer on the second launch"
kill -9 "$(app_pid)"
wait_for 10 server_gone || fail "the server outlived a killed app"
ok "killing the app stops the server"

if arch -x86_64 /usr/bin/true 2>/dev/null; then
  arch -x86_64 "$installed/Contents/Resources/node" --version || fail "the Intel slice of node does not run"
  ok "Intel node runs"
else
  echo "skipped: Rosetta is not installed, so the Intel slice was not run"
fi
echo "All checks passed."
