#!/bin/bash
set -euo pipefail
umask 077
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
root="$(cd "$(dirname "$0")/.." && pwd)"
config="$HOME/.config/cloudhand"
label=com.cloudhand.mac-workspace
refresh=false
start_only=false
for option in "$@"; do
  case "$option" in
    --refresh) refresh=true ;;
    --start-only) start_only=true ;;
    *) printf 'Usage: %s [--refresh] [--start-only]\n' "$0" >&2; exit 2 ;;
  esac
done
mkdir -p "$config" "$config/mac-runs"
if $refresh || ! curl -fsS --max-time 2 http://127.0.0.1:4317/api/runtime >/dev/null 2>&1; then
  if $refresh || [[ ! -f "$root/dist/index.html" ]]; then (cd "$root" && npm run build); fi
  peer=""
  if [[ -f "$config/workspace-url" ]]; then IFS= read -r peer < "$config/workspace-url"; fi
  touch "$config/mac-runtime.log"
  chmod 600 "$config/mac-runtime.log"
  # The login session's background service can read Application Support while Documents may require a user prompt.
  installed="$HOME/Library/Application Support/CloudHand/Runtime"
  mkdir -p "$installed"
  if launchctl list "$label" >/dev/null 2>&1; then
    # Only a runtime that answers can report active runs. One that is down or hung is refreshed.
    if $refresh && runs="$(curl -fsS --max-time 2 http://127.0.0.1:4317/api/runs)" && ! node -e '
      const { runs } = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
      process.exitCode = runs.some(run => ["queued", "working"].includes(run.status)) ? 1 : 0;
    ' <<<"$runs"; then
      printf 'Finish the active CloudHand runs and try refreshing again.\n' >&2
      exit 1
    fi
    launchctl remove "$label"
  fi
  rsync -a --delete "$root"/{server,src,public,dist,node_modules} "$installed/"
  mkdir -p "$installed/scripts"
  mkdir -p "$installed/connector"
  install -m 600 "$root/connector/notes_cursor.py" "$installed/connector/notes_cursor.py"
  install -m 600 "$root/connector/ocu_notes.py" "$installed/connector/ocu_notes.py"
  install -m 700 "$root/scripts/CloudHand-Login.command" "$installed/scripts/CloudHand-Login.command"
  cp "$root"/{package.json,package-lock.json,index.html,vite.config.js} "$installed/"
  launchctl submit -l "$label" -o "$config/mac-runtime.log" -e "$config/mac-runtime.log" -- \
    /usr/bin/env "PATH=$PATH" "CLOUDHAND_PEER_URL=$peer" "CLOUDHAND_DATA_DIR=$config/mac-runs" \
    CLOUDHAND_TERMINAL_URL=http://127.0.0.1:4318/ "$(command -v node)" "$installed/server/index.mjs"
  for ((attempt=0;attempt<30;attempt++)); do
    if curl -fsS --max-time 1 http://127.0.0.1:4317/api/runtime >/dev/null 2>&1; then break; fi
    sleep 1
  done
fi
curl -fsS --max-time 2 http://127.0.0.1:4317/api/runtime >/dev/null
if ! $start_only; then open http://127.0.0.1:4317/; fi
