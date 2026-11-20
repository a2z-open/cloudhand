#!/bin/bash
set -euo pipefail

config_dir="${XDG_CONFIG_HOME:-$HOME/.config}/cloudhand"
ssh_config="${CLOUDHAND_SSH_CONFIG:-$config_dir/ssh.conf}"
host=${1:-cloudhand}
[[ $host =~ ^[[:alnum:]][[:alnum:].@_-]+$ ]]
url=http://127.0.0.1:4327/
umask 077
tunnel_dir=$(mktemp -d "${TMPDIR:-/tmp}/cloudhand.XXXXXXXX")
socket="$tunnel_dir/ssh"
ssh_run=(ssh -F "$ssh_config" -o BatchMode=yes -o StrictHostKeyChecking=yes -S "$socket")
cleanup() {
  "${ssh_run[@]}" -O exit "$host" >/dev/null 2>&1 || true
  rmdir "$tunnel_dir" 2>/dev/null || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP
if ! "${ssh_run[@]}" -fMN \
    -o ExitOnForwardFailure=yes -o ServerAliveInterval=20 -o ServerAliveCountMax=3 \
    -L 127.0.0.1:4327:127.0.0.1:4327 -L 127.0.0.1:4328:127.0.0.1:4318 "$host"; then
  printf 'Could not start the private CloudHand connection.\n' >&2
  exit 1
fi
curl --noproxy '*' --silent --show-error --fail --max-time 10 "${url}api/runtime" >/dev/null
printf 'CloudHand is available at %s\nKeep this window open. Press Ctrl+C to close the connection.\n' "$url"
if command -v open >/dev/null 2>&1; then open "$url"; fi
while "${ssh_run[@]}" -O check "$host" >/dev/null 2>&1; do sleep 2; done
printf 'The private CloudHand connection ended.\n' >&2
