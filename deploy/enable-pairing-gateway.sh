#!/bin/bash
# Add the device route to an existing deployment while preserving all other sites.
set -euo pipefail
config_dir=${XDG_CONFIG_HOME:-"$HOME/.config"}/cloudhand
host=${1:-cloudhand-deploy}
[[ $host =~ ^[[:alnum:]][[:alnum:].@_-]+$ ]]
ssh_cmd=(ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -F "${CLOUDHAND_SSH_CONFIG:-$config_dir/ssh.conf}" "$host")
stage=$("${ssh_cmd[@]}" 'umask 077; mktemp -d /var/tmp/cloudhand-gateway.XXXXXXXX')
[[ $stage =~ ^/var/tmp/cloudhand-gateway\.[a-zA-Z0-9]+$ ]]
trap '"${ssh_cmd[@]}" "rm -rf -- $stage" >/dev/null 2>&1 || true' EXIT
"${ssh_cmd[@]}" "umask 077; cat > $stage/gateway.py" < "$(dirname "$0")/device-gateway.py"
"${ssh_cmd[@]}" "bash -s -- $stage" <<'REMOTE'
set -euo pipefail
umask 077
stage=$1
current=/etc/caddy/Caddyfile
python3 "$stage/gateway.py" < "$current" > "$stage/Caddyfile"
if cmp -s "$stage/Caddyfile" "$current"; then exit 0; fi
caddy validate --config "$stage/Caddyfile" --adapter caddyfile >/dev/null 2>&1
cp -p "$current" "$stage/previous"
install -m 0640 -o root -g caddy "$stage/Caddyfile" "$current"
if ! systemctl restart caddy || ! systemctl is-active --quiet caddy; then
  cp -p "$stage/previous" "$current"
  systemctl restart caddy
  exit 1
fi
REMOTE
