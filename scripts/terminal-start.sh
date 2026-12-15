#!/bin/bash
set -euo pipefail
umask 077

if [[ "$(uname -s)" == Darwin ]]; then
  export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
fi

if [[ "$(id -u)" == 0 ]]; then
  echo 'Start the terminal as its unprivileged operator account.' >&2
  exit 1
fi

login_dir="$HOME/.config/cloudhand"
login_file="$login_dir/terminal-login"
mkdir -p "$login_dir"
if [[ ! -e "$login_file" && ! -L "$login_file" ]]; then
  password="$(openssl rand -hex 32)"
  (set -o noclobber; printf 'operator:%s\n' "$password" > "$login_file")
  unset password
fi
if [[ ! -f "$login_file" || -L "$login_file" || ! -O "$login_file" ]]; then
  echo 'The terminal login must be a regular file owned by the terminal operator.' >&2
  exit 1
fi
chmod 600 "$login_file"
IFS= read -r login < "$login_file"
if [[ ! "$login" =~ ^operator:[a-f0-9]{64}$ ]]; then
  echo 'The terminal login file is invalid.' >&2
  exit 1
fi
if [[ "${1:-}" == --init-login ]]; then
  echo "Terminal login is ready in $login_file."
  exit 0
fi
if (( $# )); then
  echo 'Usage: terminal-start.sh [--init-login]' >&2
  exit 1
fi

terminal_sites="http://127.0.0.1:4318"
terminal_origins="http://127[.]0[.]0[.]1:(4318|4328)"
public_host="${CLOUDHAND_TERMINAL_PUBLIC_HOST:-}"
if [[ -n "$public_host" ]]; then
  if [[ ! "$public_host" =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?[.])+[a-z]{2,}$ ]]; then
    echo 'The terminal public hostname is invalid.' >&2
    exit 1
  fi
  terminal_sites+=", http://$public_host:4318"
  terminal_origins+="|https://${public_host//./[.]}"
fi

codex_routes='    respond /codex 404
    respond /codex/* 404'
codex_websocket=
codex_bin=
if [[ "$(uname -s)" == Darwin && -z "$public_host" ]]; then
  for candidate in "$HOME/.local/bin/codex" /opt/homebrew/bin/codex /usr/local/bin/codex; do
    if [[ -x "$candidate" ]]; then codex_bin="$candidate"; break; fi
  done
fi

desktop_routes=
desktop_websocket=
if [[ "${CLOUDHAND_DESKTOP_ENABLED:-}" == 1 ]]; then
  test -r /usr/share/novnc/vnc.html
  desktop_websocket="/desktop/websockify"
  desktop_routes="$(cat <<'CADDY'
    handle /desktop {
      redir * /desktop/
    }
    handle /desktop/* {
      route {
        redir /desktop/ "/desktop/vnc.html?autoconnect=1&path=desktop/websockify&resize=scale"
        reverse_proxy /desktop/websockify 127.0.0.1:6080 {
          header_up -Authorization
        }
        uri strip_prefix /desktop
        root * /usr/share/novnc
        file_server
      }
    }
CADDY
  )"
fi

for dependency in caddy ttyd tmux; do
  if ! command -v "$dependency" >/dev/null; then
    echo "Install $dependency before starting the terminal." >&2
    exit 1
  fi
done

# Keep the Unix socket path short even on macOS, where TMPDIR can be long.
runtime="$(mktemp -d /tmp/cloudhand-terminal.XXXXXXXX)"
cleanup() {
  if [[ -n "${gateway_pid:-}" ]]; then kill "$gateway_pid" 2>/dev/null || true; fi
  if [[ -n "${codex_pid:-}" ]]; then kill "$codex_pid" 2>/dev/null || true; fi
  if [[ -n "${terminal_pid:-}" ]]; then kill "$terminal_pid" 2>/dev/null || true; fi
  wait 2>/dev/null || true
  rm -rf -- "$runtime"
}
trap cleanup EXIT
trap 'exit 0' TERM INT

if [[ -n "$codex_bin" ]]; then
  codex_websocket="/codex/ws"
  codex_routes="$(cat <<ROUTES
    redir /codex /codex/
    reverse_proxy /codex/* unix/$runtime/codex.sock {
      header_up Host {hostport}
      header_up -Authorization
    }
ROUTES
  )"
fi

# The password reaches Caddy on stdin and ttyd never receives it.
password_hash="$(printf '%s\n' "${login#*:}" | caddy hash-password)"
unset login
cat > "$runtime/Caddyfile" <<CONFIG
{
  admin off
}

$terminal_sites {
  bind 127.0.0.1
  @invalidWebSocket {
    path /ws $codex_websocket $desktop_websocket
    not header_regexp terminal_origin Origin ^($terminal_origins)$
  }
  route {
    header {
      Cache-Control "no-store"
      X-Frame-Options "DENY"
    }
    basicauth {
      operator $password_hash
    }
    respond @invalidWebSocket 403
$codex_routes
$desktop_routes
    reverse_proxy unix/$runtime/terminal.sock {
      header_up Host {hostport}
      header_up -Authorization
    }
  }
}
CONFIG
unset password_hash

operator="$(id -un)"
env -i HOME="$HOME" USER="$operator" LOGNAME="$operator" PATH="$PATH" \
  ttyd --interface "$runtime/terminal.sock" --check-origin --writable --cwd "$HOME" \
  "$(command -v tmux)" -f /dev/null -L cloudhand-terminal new-session -A -s cloudhand -c "$HOME" &
terminal_pid=$!
if [[ -n "$codex_bin" ]]; then
  codex_workspace="$HOME/.local/share/cloudhand/codex-workspace"
  mkdir -p "$codex_workspace"
  env -i HOME="$HOME" USER="$operator" LOGNAME="$operator" PATH="$PATH" \
    ttyd --interface "$runtime/codex.sock" --base-path /codex --check-origin --writable --cwd "$codex_workspace" \
    "$(command -v tmux)" -f /dev/null -L cloudhand-codex new-session -A -s codex -c "$codex_workspace" \
    "$codex_bin" --ask-for-approval on-request --sandbox workspace-write &
  codex_pid=$!
fi
XDG_CONFIG_HOME="$runtime" XDG_DATA_HOME="$runtime" \
  caddy run --config "$runtime/Caddyfile" --adapter caddyfile &
gateway_pid=$!

while kill -0 "$terminal_pid" 2>/dev/null && kill -0 "$gateway_pid" 2>/dev/null; do
  if [[ -n "${codex_pid:-}" ]] && ! kill -0 "$codex_pid" 2>/dev/null; then break; fi
  sleep 1
done
echo 'The terminal or its local gateway stopped.' >&2
exit 1
