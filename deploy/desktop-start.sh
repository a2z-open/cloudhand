#!/bin/bash
set -euo pipefail
umask 077
export DISPLAY=:11
export XAUTHORITY="$RUNTIME_DIRECTORY/Xauthority"

touch "$XAUTHORITY"
printf 'add %s MIT-MAGIC-COOKIE-1 %s\n' "$DISPLAY" "$(openssl rand -hex 16)" |
  xauth -q -f "$XAUTHORITY"
Xtigervnc "$DISPLAY" -geometry 1280x800 -depth 24 -desktop 'CloudHand Linux' \
  -auth "$XAUTHORITY" -nolisten tcp -rfbport -1 \
  -rfbunixpath "$RUNTIME_DIRECTORY/rfb.sock" -rfbunixmode 0600 \
  -SecurityTypes None -AlwaysShared &
display_pid=$!

for ((attempt = 0; attempt < 50; attempt++)); do
  if [[ -S "$RUNTIME_DIRECTORY/rfb.sock" ]] && xdpyinfo >/dev/null 2>&1; then break; fi
  kill -0 "$display_pid"
  sleep 0.2
done
xdpyinfo >/dev/null
test -S "$RUNTIME_DIRECTORY/rfb.sock"

openbox &
window_manager_pid=$!
xterm -T 'CloudHand Linux' -fa Monospace -fs 13 -geometry 88x26+80+70 &
websockify --unix-target "$RUNTIME_DIRECTORY/rfb.sock" 127.0.0.1:6080 &
websockify_pid=$!

# A closed xterm window is normal. Restart the display only if its infrastructure exits.
wait -n "$display_pid" "$window_manager_pid" "$websockify_pid"
exit 1
