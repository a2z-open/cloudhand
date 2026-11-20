#!/bin/bash
set -euo pipefail
umask 077

if [[ "$EUID" != 0 ]]; then
  echo 'Run the Linux terminal installer as root.' >&2
  exit 1
fi

workspace="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
public_host="${CLOUDHAND_TERMINAL_PUBLIC_HOST:-}"
if [[ -n "$public_host" && ! "$public_host" =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?[.])+[a-z]{2,}$ ]]; then
  echo 'The terminal public hostname is invalid.' >&2
  exit 1
fi

if ! id cloudhand-terminal >/dev/null 2>&1; then
  useradd --system --create-home --user-group \
    --home-dir /home/cloudhand-terminal --shell /bin/bash cloudhand-terminal
fi
chmod 700 /home/cloudhand-terminal

install -d -m 755 /opt/cloudhand-terminal
install -m 755 "$workspace/scripts/terminal-start.sh" /opt/cloudhand-terminal/terminal-start.sh
install -m 644 "$workspace/deploy/terminal.service" /etc/systemd/system/cloudhand-terminal.service
install -m 755 "$workspace/deploy/cloudhand-terminal-guard" /usr/local/sbin/cloudhand-terminal-guard
install -m 644 "$workspace/deploy/cloudhand-terminal-guard.service" /etc/systemd/system/cloudhand-terminal-guard.service

if [[ -n "$public_host" ]]; then
  dropin=/etc/systemd/system/cloudhand-terminal.service.d
  install -d -m 755 "$dropin"
  printf '[Service]\nEnvironment=CLOUDHAND_TERMINAL_PUBLIC_HOST=%s\n' "$public_host" > "$dropin/public-host.conf"
  chmod 644 "$dropin/public-host.conf"
fi

systemctl daemon-reload
systemctl enable cloudhand-terminal
systemctl restart cloudhand-terminal
