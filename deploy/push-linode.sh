#!/bin/bash
set -euo pipefail

project=$(cd "$(dirname "$0")/.." && pwd)
config_dir="${XDG_CONFIG_HOME:-$HOME/.config}/cloudhand"
ssh_config="${CLOUDHAND_SSH_CONFIG:-$config_dir/ssh.conf}"
host=${1:-cloudhand-deploy}
[[ $host =~ ^[[:alnum:]][[:alnum:].@_-]+$ ]]
ssh_run=(ssh -F "$ssh_config" -o BatchMode=yes -o StrictHostKeyChecking=yes "$host")
copy=(scp -q -F "$ssh_config" -o BatchMode=yes -o StrictHostKeyChecking=yes)
umask 077
bundle=$(mktemp -d)
stage=
cleanup() {
  rm -rf "$bundle"
  if [[ $stage =~ ^/var/tmp/cloudhand\.[a-zA-Z0-9]+$ ]]; then
    "${ssh_run[@]}" "rm -rf -- $stage" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT
COPYFILE_DISABLE=1 tar --no-xattrs -czf "$bundle/workspace.tar.gz" --exclude=.DS_Store --exclude=__pycache__ -C "$project" \
  package.json package-lock.json index.html vite.config.js public server src connector scripts/dev.mjs scripts/package-connector.py

# Keep the owner’s imported skill documents in a private data file, outside the release.
node "$project/scripts/snapshot-extensions.mjs" "$bundle/extensions.json"
stage=$("${ssh_run[@]}" 'umask 077; mktemp -d /var/tmp/cloudhand.XXXXXXXX')
[[ $stage =~ ^/var/tmp/cloudhand\.[a-zA-Z0-9]+$ ]]
"${copy[@]}" "$bundle/workspace.tar.gz" "$bundle/extensions.json" "$project/deploy/"{install-on-linode.sh,cloudhand.service,cloudhand-terminal-guard.service,cloudhand-terminal-guard,desktop-chat.py,desktop-chat.socket,desktop-chat.service,desktop-chat-install.sh,open-computer-use-install.sh,open_computer_use.py,ocu_scratchpad.py} "$host:$stage/"
if [[ -f "$config_dir/inference.env" ]]; then
  "${copy[@]}" "$config_dir/inference.env" "$host:$stage/inference.env"
fi
"${ssh_run[@]}" "bash $stage/install-on-linode.sh $stage"
